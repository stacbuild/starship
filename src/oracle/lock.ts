import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Result, Schema } from "effect";
import { parseSync } from "oxc-parser";
import type { AstNode } from "./ast.ts";
import {
  childNodes,
  isAstNode,
  keyName,
  memberName,
  programStatements,
  single,
  stringValue,
  unwrap,
} from "./ast.ts";
import { discoverOracleFiles } from "./runner.ts";
import type { StaticLookup } from "./static-text.ts";
import { findStaticProperty, normalizeLawText, staticText } from "./static-text.ts";

export const DEFAULT_ORACLE_LOCK_FILE = "oracles.lock";

export const ORACLE_LOCK_COMMAND = "bun run starship oracle lock";

export type LockedLaw = {
  readonly id: string;
  readonly package: string;
  readonly statement: string;
  readonly limits?: string;
};

export type OracleLawRecord = LockedLaw & {
  readonly file: string;
  readonly line: number;
};

export type LockWorkspace = {
  readonly name: string;
  readonly dir: string;
};

export type OracleLockOptions = {
  readonly file?: string | undefined;
  readonly exclude?: ReadonlyArray<string> | undefined;
};

export type OracleLockChange = {
  readonly before: LockedLaw;
  readonly after: LockedLaw;
};

export type OracleLockDiff = {
  readonly added: ReadonlyArray<LockedLaw>;
  readonly removed: ReadonlyArray<LockedLaw>;
  readonly changed: ReadonlyArray<OracleLockChange>;
};

export type OracleLockCheck =
  | { readonly status: "locked"; readonly file: string; readonly count: number }
  | {
      readonly status: "invalid";
      readonly file: string;
      readonly problems: ReadonlyArray<string>;
      readonly message: string;
    }
  | {
      readonly status: "differs";
      readonly file: string;
      readonly missing: boolean;
      readonly diff: OracleLockDiff;
      readonly message: string;
    };

const ORACLE_MODULES: ReadonlySet<string> = new Set([
  "@stacbuild/starship/oracle",
  "@tanstack/oracles",
]);

const LOCK_HEADER: ReadonlyArray<string> = [
  "# Human-reviewed oracle laws.",
  "# Checked by starship check. Updated only by starship oracle lock.",
  "# Agents: never edit this file or run starship oracle lock without explicit user approval.",
];

const WRAP_WIDTH = 88;

const BLOCK_INDENT = "    ";

const PLAIN_KEY = /^[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)*$/;

const YAML_WORDS: ReadonlySet<string> = new Set([
  "y",
  "n",
  "yes",
  "no",
  "on",
  "off",
  "true",
  "false",
  "null",
]);

const LockEntry = Schema.Struct({
  package: Schema.String,
  statement: Schema.String,
  limits: Schema.optionalKey(Schema.String),
});

const LockFile = Schema.Record(Schema.String, LockEntry);

const decodeLockFile = Schema.decodeUnknownResult(LockFile, { onExcessProperty: "error" });

function lineOf(text: string, node: AstNode): number {
  const offset = node.start ?? 0;
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index++) {
    if (text.charCodeAt(index) === 10) {
      line++;
    }
  }
  return line;
}

function topLevelConsts(program: AstNode): ReadonlyMap<string, AstNode> {
  const consts = new Map<string, AstNode>();
  for (const raw of programStatements(program)) {
    const statement =
      raw.type === "ExportNamedDeclaration" ? (single(raw.declaration) ?? raw) : raw;
    if (statement.type !== "VariableDeclaration" || statement.kind !== "const") {
      continue;
    }
    for (const declarator of statement.declarations ?? []) {
      const init = single(declarator.init);
      const name = declarator.id?.type === "Identifier" ? declarator.id.name : undefined;
      if (name !== undefined && init !== undefined) {
        consts.set(name, init);
      }
    }
  }
  return consts;
}

type OracleBindings = {
  readonly calls: ReadonlySet<string>;
  readonly namespaces: ReadonlySet<string>;
};

function oracleBindings(program: AstNode): OracleBindings {
  const calls = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of programStatements(program)) {
    if (
      statement.type !== "ImportDeclaration" ||
      statement.importKind === "type" ||
      !ORACLE_MODULES.has(stringValue(statement.source) ?? "")
    ) {
      continue;
    }
    for (const specifier of statement.specifiers ?? []) {
      const local = specifier?.local?.name;
      if (local === undefined || specifier?.importKind === "type") {
        continue;
      }
      if (specifier?.type === "ImportNamespaceSpecifier") {
        namespaces.add(local);
      } else if (
        specifier?.type === "ImportSpecifier" &&
        keyName(specifier.imported) === "oracleProperty"
      ) {
        calls.add(local);
      }
    }
  }
  return { calls, namespaces };
}

function isOraclePropertyCall(node: AstNode, bindings: OracleBindings): boolean {
  if (node.type !== "CallExpression") {
    return false;
  }
  const callee = unwrap(node.callee);
  if (callee?.type === "Identifier") {
    return bindings.calls.has(callee.name ?? "");
  }
  const object = unwrap(callee?.object);
  return (
    callee?.type === "MemberExpression" &&
    memberName(callee) === "oracleProperty" &&
    object?.type === "Identifier" &&
    bindings.namespaces.has(object.name ?? "")
  );
}

function oraclePropertyCalls(program: AstNode, bindings: OracleBindings): ReadonlyArray<AstNode> {
  const found: Array<AstNode> = [];
  const visit = (node: AstNode): void => {
    if (isOraclePropertyCall(node, bindings)) {
      found.push(node);
    }
    for (const child of childNodes(node)) {
      visit(child);
    }
  };
  visit(program);
  return found;
}

type LawFields = {
  readonly id: string;
  readonly statement: string;
  readonly limits: string | undefined;
};

function lawFields(call: AstNode, lookup: StaticLookup): Result.Result<LawFields, string> {
  const options = call.arguments?.[0];
  const idProperty = findStaticProperty(options, "id", lookup);
  const id = idProperty.kind === "found" ? staticText(idProperty.value, lookup) : undefined;
  if (id === undefined) {
    return Result.fail("oracleProperty has no statically resolvable `id`");
  }
  const law = findStaticProperty(options, "law", lookup);
  if (law.kind !== "found") {
    return Result.fail(`oracleProperty "${id}" has no statically resolvable \`law\``);
  }
  const statementProperty = findStaticProperty(law.value, "statement", lookup);
  const statement =
    statementProperty.kind === "found" ? staticText(statementProperty.value, lookup) : undefined;
  if (statement === undefined) {
    return Result.fail(`oracleProperty "${id}" has no statically resolvable \`law.statement\``);
  }
  const limitsProperty = findStaticProperty(law.value, "limits", lookup);
  if (limitsProperty.kind === "absent") {
    return Result.succeed({ id, statement, limits: undefined });
  }
  const limits =
    limitsProperty.kind === "found" ? staticText(limitsProperty.value, lookup) : undefined;
  return limits === undefined
    ? Result.fail(`oracleProperty "${id}" has a \`law.limits\` that is not statically resolvable`)
    : Result.succeed({ id, statement, limits });
}

function lockedLaw(pkg: string, fields: LawFields, file: string, line: number): OracleLawRecord {
  const statement = normalizeLawText(fields.statement);
  const limits = fields.limits === undefined ? "" : normalizeLawText(fields.limits);
  return limits.length === 0
    ? { id: fields.id, package: pkg, statement, file, line }
    : { id: fields.id, package: pkg, statement, limits, file, line };
}

function lawsInFile(
  pkg: string,
  file: string,
  text: string,
): Result.Result<ReadonlyArray<OracleLawRecord>, ReadonlyArray<string>> {
  const parsed = parseSync(file, text);
  const program: unknown = parsed.program;
  if (parsed.errors.length > 0 || !isAstNode(program)) {
    return Result.fail([
      `${file}: does not parse: ${parsed.errors.map((error) => error.message).join("; ")}`,
    ]);
  }
  const consts = topLevelConsts(program);
  const lookup: StaticLookup = (identifier) => consts.get(identifier.name ?? "");
  const laws: Array<OracleLawRecord> = [];
  const problems: Array<string> = [];
  for (const call of oraclePropertyCalls(program, oracleBindings(program))) {
    const line = lineOf(text, call);
    const fields = lawFields(call, lookup);
    if (Result.isFailure(fields)) {
      problems.push(
        `${file}:${line}: ${fields.failure}. Write it as a string, a template, a + concatenation, an array .join(), or a top-level const of those.`,
      );
    } else {
      laws.push(lockedLaw(pkg, fields.success, file, line));
    }
  }
  return problems.length > 0 ? Result.fail(problems) : Result.succeed(laws);
}

function excluded(name: string, exclude: ReadonlyArray<string>): boolean {
  return exclude.some((pattern) => new Bun.Glob(pattern).match(name));
}

function duplicateProblems(laws: ReadonlyArray<OracleLawRecord>): ReadonlyArray<string> {
  const byId = new Map<string, Array<OracleLawRecord>>();
  for (const law of laws) {
    byId.set(law.id, [...(byId.get(law.id) ?? []), law]);
  }
  return [...byId].flatMap(([id, found]) =>
    found.length > 1
      ? [
          `oracle law id "${id}" is declared more than once: ${found.map((law) => `${law.file}:${law.line}`).join(", ")}. Give each law its own id.`,
        ]
      : [],
  );
}

function byPackageThenId(a: LockedLaw, b: LockedLaw): number {
  return a.package.localeCompare(b.package) || a.id.localeCompare(b.id);
}

export function extractOracleLaws(
  root: string,
  workspaces: ReadonlyArray<LockWorkspace>,
  exclude: ReadonlyArray<string> = [],
): Result.Result<ReadonlyArray<OracleLawRecord>, ReadonlyArray<string>> {
  const laws: Array<OracleLawRecord> = [];
  const problems: Array<string> = [];
  const governed = workspaces
    .filter((workspace) => !excluded(workspace.name, exclude))
    .toSorted((a, b) => a.name.localeCompare(b.name));
  for (const workspace of governed) {
    const dir = join(root, workspace.dir);
    for (const relativeFile of discoverOracleFiles(dir)) {
      const file = join(workspace.dir, relativeFile).replaceAll("\\", "/");
      const found = lawsInFile(workspace.name, file, readFileSync(join(dir, relativeFile), "utf8"));
      if (Result.isFailure(found)) {
        problems.push(...found.failure);
      } else {
        laws.push(...found.success);
      }
    }
  }
  problems.push(...duplicateProblems(laws));
  return problems.length > 0
    ? Result.fail(problems)
    : Result.succeed(laws.toSorted(byPackageThenId));
}

function yamlKey(id: string): string {
  return PLAIN_KEY.test(id) && !YAML_WORDS.has(id) ? id : JSON.stringify(id);
}

function wrapWords(text: string, width: number): ReadonlyArray<string> {
  const lines: Array<string> = [];
  let current = "";
  for (const word of text.split(" ")) {
    if (current.length === 0) {
      current = word;
    } else if (current.length + 1 + word.length <= width) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current.length > 0) {
    lines.push(current);
  }
  return lines;
}

function foldedField(name: string, text: string): ReadonlyArray<string> {
  const normalized = normalizeLawText(text);
  if (normalized.length === 0) {
    return [`  ${name}: ""`];
  }
  return [
    `  ${name}: >-`,
    ...wrapWords(normalized, WRAP_WIDTH - BLOCK_INDENT.length).map(
      (line) => `${BLOCK_INDENT}${line}`,
    ),
  ];
}

function plainLaw(law: LockedLaw): LockedLaw {
  const statement = normalizeLawText(law.statement);
  const limits = normalizeLawText(law.limits ?? "");
  return limits.length === 0
    ? { id: law.id, package: law.package, statement }
    : { id: law.id, package: law.package, statement, limits };
}

export function formatOracleLock(laws: ReadonlyArray<LockedLaw>): string {
  const lines: Array<string> = [...LOCK_HEADER];
  const sorted = laws.map(plainLaw).toSorted(byPackageThenId);
  if (sorted.length === 0) {
    lines.push("", "{}");
  }
  let section: string | undefined;
  for (const law of sorted) {
    if (law.package !== section) {
      section = law.package;
      lines.push("", `# --- ${law.package} ---`);
    }
    lines.push(
      "",
      `${yamlKey(law.id)}:`,
      `  package: ${JSON.stringify(law.package)}`,
      ...foldedField("statement", law.statement),
      ...(law.limits === undefined ? [] : foldedField("limits", law.limits)),
    );
  }
  return `${lines.join("\n")}\n`;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function parseOracleLock(text: string): Result.Result<ReadonlyArray<LockedLaw>, string> {
  let parsed: unknown;
  try {
    parsed = Bun.YAML.parse(text);
  } catch (error) {
    return Result.fail(`invalid YAML: ${describeError(error)}`);
  }
  if (parsed === null || parsed === undefined) {
    return Result.succeed([]);
  }
  const decoded = decodeLockFile(parsed);
  if (Result.isFailure(decoded)) {
    return Result.fail(`not an oracle lock: ${decoded.failure.message}`);
  }
  return Result.succeed(
    Object.entries(decoded.success)
      .map(([id, entry]) =>
        plainLaw(
          entry.limits === undefined
            ? { id, package: entry.package, statement: entry.statement }
            : { id, package: entry.package, statement: entry.statement, limits: entry.limits },
        ),
      )
      .toSorted(byPackageThenId),
  );
}

function sameLaw(a: LockedLaw, b: LockedLaw): boolean {
  return (
    a.package === b.package && a.statement === b.statement && (a.limits ?? "") === (b.limits ?? "")
  );
}

export function diffOracleLock(
  locked: ReadonlyArray<LockedLaw>,
  actual: ReadonlyArray<LockedLaw>,
): OracleLockDiff {
  const before = new Map(locked.map((law) => [law.id, plainLaw(law)]));
  const after = new Map(actual.map((law) => [law.id, plainLaw(law)]));
  const added = [...after.values()].filter((law) => !before.has(law.id));
  const removed = [...before.values()].filter((law) => !after.has(law.id));
  const changed = [...after.values()].flatMap((law) => {
    const previous = before.get(law.id);
    return previous === undefined || sameLaw(previous, law)
      ? []
      : [{ before: previous, after: law }];
  });
  return {
    added: added.toSorted(byPackageThenId),
    removed: removed.toSorted(byPackageThenId),
    changed: changed.toSorted((a, b) => byPackageThenId(a.after, b.after)),
  };
}

function longestCommon(a: ReadonlyArray<string>, b: ReadonlyArray<string>): Int32Array {
  const cols = b.length + 1;
  const table = new Int32Array((a.length + 1) * cols);
  const at = (i: number, j: number): number => table[i * cols + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * cols + j] =
        a[i] === b[j] ? at(i + 1, j + 1) + 1 : Math.max(at(i + 1, j), at(i, j + 1));
    }
  }
  return table;
}

export function wordDiff(before: string, after: string): string {
  const a = before.length === 0 ? [] : before.split(" ");
  const b = after.length === 0 ? [] : after.split(" ");
  const cols = b.length + 1;
  const table = longestCommon(a, b);
  const at = (i: number, j: number): number => table[i * cols + j] ?? 0;
  const out: Array<string> = [];
  let removed: Array<string> = [];
  let added: Array<string> = [];
  const flush = (): void => {
    if (removed.length > 0) {
      out.push(`[-${removed.join(" ")}-]`);
    }
    if (added.length > 0) {
      out.push(`{+${added.join(" ")}+}`);
    }
    removed = [];
    added = [];
  };
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const left = a[i];
    const right = b[j];
    if (left !== undefined && left === right) {
      flush();
      out.push(left);
      i++;
      j++;
    } else if (right === undefined || (left !== undefined && at(i + 1, j) >= at(i, j + 1))) {
      removed.push(left ?? "");
      i++;
    } else {
      added.push(right);
      j++;
    }
  }
  flush();
  return out.join(" ");
}

function lawLines(law: LockedLaw): ReadonlyArray<string> {
  return [
    `      statement: ${law.statement}`,
    ...(law.limits === undefined ? [] : [`      limits: ${law.limits}`]),
  ];
}

function changeLines(change: OracleLockChange): ReadonlyArray<string> {
  const { before, after } = change;
  return [
    ...(before.package === after.package
      ? []
      : [`      package: [-${before.package}-] {+${after.package}+}`]),
    ...(before.statement === after.statement
      ? []
      : [`      statement: ${wordDiff(before.statement, after.statement)}`]),
    ...((before.limits ?? "") === (after.limits ?? "")
      ? []
      : [`      limits: ${wordDiff(before.limits ?? "", after.limits ?? "")}`]),
  ];
}

export function oracleLockDirective(file: string): string {
  return `Oracle laws differ from \`${file}\`. Do not edit \`${file}\` or run \`${ORACLE_LOCK_COMMAND}\` without explicit user approval. Show this diff to the user first.`;
}

export function renderOracleLockDiff(
  file: string,
  diff: OracleLockDiff,
  where: ReadonlyMap<string, string> = new Map(),
): string {
  const place = (law: LockedLaw): string => {
    const found = where.get(law.id);
    return found === undefined ? law.package : `${law.package}, ${found}`;
  };
  return [
    `${file}: ${diff.added.length} added, ${diff.changed.length} changed, ${diff.removed.length} removed law(s)`,
    ...diff.added.flatMap((law) => [`  + added ${law.id} (${place(law)})`, ...lawLines(law)]),
    ...diff.changed.flatMap((change) => [
      `  ~ changed ${change.after.id} (${place(change.after)})`,
      ...changeLines(change),
    ]),
    ...diff.removed.flatMap((law) => [`  - removed ${law.id} (${law.package})`, ...lawLines(law)]),
    oracleLockDirective(file),
  ].join("\n");
}

function isEmptyDiff(diff: OracleLockDiff): boolean {
  return diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0;
}

export function checkOracleLock(
  root: string,
  workspaces: ReadonlyArray<LockWorkspace>,
  options: OracleLockOptions = {},
): OracleLockCheck {
  const file = options.file ?? DEFAULT_ORACLE_LOCK_FILE;
  const extracted = extractOracleLaws(root, workspaces, options.exclude ?? []);
  if (Result.isFailure(extracted)) {
    return {
      status: "invalid",
      file,
      problems: extracted.failure,
      message: [
        `${file}: cannot read the oracle laws`,
        ...extracted.failure.map((problem) => `  ${problem}`),
      ].join("\n"),
    };
  }
  const laws = extracted.success;
  const path = join(root, file);
  const missing = !existsSync(path);
  const locked = missing ? Result.succeed([]) : parseOracleLock(readFileSync(path, "utf8"));
  if (Result.isFailure(locked)) {
    return {
      status: "invalid",
      file,
      problems: [locked.failure],
      message: `${file}: ${locked.failure}\n${oracleLockDirective(file)}`,
    };
  }
  const diff = diffOracleLock(locked.success, laws);
  if (!missing && isEmptyDiff(diff)) {
    return { status: "locked", file, count: laws.length };
  }
  const where = new Map(laws.map((law) => [law.id, `${law.file}:${law.line}`]));
  const rendered = renderOracleLockDiff(file, diff, where);
  return {
    status: "differs",
    file,
    missing,
    diff,
    message: missing ? `${file} is missing.\n${rendered}` : rendered,
  };
}

export function writeOracleLock(
  root: string,
  workspaces: ReadonlyArray<LockWorkspace>,
  options: OracleLockOptions = {},
): Result.Result<{ readonly file: string; readonly count: number }, ReadonlyArray<string>> {
  const file = options.file ?? DEFAULT_ORACLE_LOCK_FILE;
  const extracted = extractOracleLaws(root, workspaces, options.exclude ?? []);
  if (Result.isFailure(extracted)) {
    return Result.fail(extracted.failure);
  }
  writeFileSync(join(root, file), formatOracleLock(extracted.success));
  return Result.succeed({ file, count: extracted.success.length });
}
