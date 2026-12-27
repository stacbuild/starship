import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Result, Schema } from "effect";
import { parseSync } from "oxc-parser";
import { isAstNode } from "./ast.ts";
import type { LawBodies } from "./law-body.ts";
import { isBodyChanged, lawBodies } from "./law-body.ts";
import type { LawFields } from "./law-calls.ts";
import { constLookupOf, lawFields, lawOwnsOf, lineOf, oraclePropertyCalls } from "./law-calls.ts";
import type { TextChange } from "./law-diff.ts";
import { changeOf, countRules, isRowChanged, UNCHANGED_TEXT } from "./law-diff.ts";
import { rowLines } from "./law-rows.ts";
import { wrapWords } from "./law-wrap.ts";
import { programLoader } from "./module-links.ts";
import { discoverOracleFiles } from "./package-files.ts";
import { normalizeLawText } from "./static-text.ts";

export { wrapLawText, wrapWords } from "./law-wrap.ts";

export const DEFAULT_ORACLE_LOCK_FILE = "oracles.lock";

export const ORACLE_LOCK_COMMAND = "bunx starship oracle lock";

export const ORACLE_LAWS_DIFF_COMMAND = "bunx starship laws --diff";

export type LockedLaw = {
  readonly id: string;
  readonly package: string;
  readonly statement: string;
  readonly limits?: string;
  readonly bodyHash?: string;
};

export type OracleLawRecord = LockedLaw & {
  readonly bodyHash: string;
  readonly file: string;
  readonly line: number;
  readonly owns: ReadonlyArray<string>;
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
  | {
      readonly status: "locked";
      readonly file: string;
      readonly count: number;
      readonly bodyDrift: ReadonlyArray<OracleLawRecord>;
    }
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
      readonly bodyDrift: ReadonlyArray<OracleLawRecord>;
      readonly message: string;
    };

const LOCK_HEADER: ReadonlyArray<string> = [
  "# Human-reviewed oracle laws.",
  "# Checked by starship check. Updated only by starship oracle lock.",
  "# Agents: never edit this file or run starship oracle lock without explicit user approval.",
];

const WRAP_WIDTH = 88;

const BLOCK_INDENT = "    ";

const LINE_BREAK_MARK = "\u23ce";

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
  bodyHash: Schema.optionalKey(Schema.String),
});

const LockFile = Schema.Record(Schema.String, LockEntry);

const decodeLockFile = Schema.decodeUnknownResult(LockFile, { onExcessProperty: "error" });

function lockedLaw(
  pkg: string,
  fields: LawFields,
  where: Pick<OracleLawRecord, "file" | "line" | "owns" | "bodyHash">,
): OracleLawRecord {
  const statement = normalizeLawText(fields.statement);
  const limits = fields.limits === undefined ? "" : normalizeLawText(fields.limits);
  return limits.length === 0
    ? { id: fields.id, package: pkg, statement, ...where }
    : { id: fields.id, package: pkg, statement, limits, ...where };
}

function lawsInFile(
  pkg: string,
  file: string,
  text: string,
  bodies: { readonly path: string; readonly hashOf: LawBodies["hashOf"] },
): Result.Result<ReadonlyArray<OracleLawRecord>, ReadonlyArray<string>> {
  const parsed = parseSync(file, text);
  const program: unknown = parsed.program;
  if (parsed.errors.length > 0 || !isAstNode(program)) {
    return Result.fail([
      `${file}: does not parse: ${parsed.errors.map((error) => error.message).join("; ")}`,
    ]);
  }
  const lookup = constLookupOf(program);
  const laws: Array<OracleLawRecord> = [];
  const problems: Array<string> = [];
  for (const call of oraclePropertyCalls(program)) {
    const line = lineOf(text, call);
    const fields = lawFields(call, lookup);
    if (Result.isFailure(fields)) {
      problems.push(
        `${file}:${line}: ${fields.failure}. Write it as a string, a template, a + concatenation, an array .join(), or a top-level const of those.`,
      );
    } else {
      laws.push(
        lockedLaw(pkg, fields.success, {
          file,
          line,
          owns: lawOwnsOf(call, lookup),
          bodyHash: bodies.hashOf(bodies.path, program, call),
        }),
      );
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
  const { hashOf } = lawBodies(programLoader());
  const governed = workspaces
    .filter((workspace) => !excluded(workspace.name, exclude))
    .toSorted((a, b) => a.name.localeCompare(b.name));
  for (const workspace of governed) {
    const dir = join(root, workspace.dir);
    for (const relativeFile of discoverOracleFiles(dir)) {
      const file = join(workspace.dir, relativeFile).replaceAll("\\", "/");
      const path = join(dir, relativeFile);
      const found = lawsInFile(workspace.name, file, readFileSync(path, "utf8"), { path, hashOf });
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

function blockLine(line: string): string {
  return line.length === 0 ? "" : `${BLOCK_INDENT}${line}`;
}

function textField(name: string, text: string): ReadonlyArray<string> {
  const normalized = normalizeLawText(text);
  if (normalized.length === 0) {
    return [`  ${name}: ""`];
  }
  if (normalized.includes("\n")) {
    return [`  ${name}: |-`, ...normalized.split("\n").map(blockLine)];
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

function withBodyHash(law: LockedLaw): LockedLaw {
  return law.bodyHash === undefined ? plainLaw(law) : { ...plainLaw(law), bodyHash: law.bodyHash };
}

export function formatOracleLock(laws: ReadonlyArray<LockedLaw>): string {
  const lines: Array<string> = [...LOCK_HEADER];
  const sorted = laws.map(withBodyHash).toSorted(byPackageThenId);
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
      ...textField("statement", law.statement),
      ...(law.limits === undefined ? [] : textField("limits", law.limits)),
      ...(law.bodyHash === undefined ? [] : [`  bodyHash: ${JSON.stringify(law.bodyHash)}`]),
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
      .map(([id, entry]) => withBodyHash({ id, ...entry }))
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

export function lawBodyDrift(
  locked: ReadonlyArray<LockedLaw>,
  laws: ReadonlyArray<OracleLawRecord>,
): ReadonlyArray<OracleLawRecord> {
  const before = new Map(locked.map((law) => [law.id, law]));
  return laws.filter((law) => {
    const previous = before.get(law.id);
    return (
      previous !== undefined &&
      sameLaw(plainLaw(previous), plainLaw(law)) &&
      isBodyChanged(previous.bodyHash, law.bodyHash)
    );
  });
}

function lockWords(text: string): ReadonlyArray<string> {
  return text.length === 0 ? [] : text.replaceAll("\n", ` ${LINE_BREAK_MARK} `).split(/ +/);
}

type DiffRun = {
  readonly value: ReadonlyArray<string>;
  readonly added: boolean;
  readonly removed: boolean;
};

function markedRun(change: DiffRun): string {
  const text = change.value.join(" ");
  if (change.removed) {
    return `[-${text}-]`;
  }
  return change.added ? `{+${text}+}` : text;
}

export function wordDiff(before: string, after: string): string {
  return Bun.diff.arrays(lockWords(before), lockWords(after)).map(markedRun).join(" ");
}

export function wordHunks(before: string, after: string, context = 4): ReadonlyArray<string> {
  const hunks: Array<string> = [];
  let current: Array<string> | undefined;
  let lead: ReadonlyArray<string> = [];
  for (const run of Bun.diff.arrays(lockWords(before), lockWords(after))) {
    if (run.added || run.removed) {
      current ??= [...lead];
      current.push(markedRun(run));
    } else if (current !== undefined && run.value.length > 2 * context) {
      hunks.push([...current, ...run.value.slice(0, context)].join(" "));
      current = undefined;
      lead = run.value.slice(-context);
    } else if (current === undefined) {
      lead = run.value.slice(-context);
    } else {
      current.push(...run.value);
    }
  }
  return current === undefined ? hunks : [...hunks, current.join(" ")];
}

function ruleCount(law: LockedLaw): string {
  return `${changeOf("", law.statement).rows.length} rule(s), ${law.statement.length} chars`;
}

function changeTag(name: string, { rows, state }: TextChange): ReadonlyArray<string> {
  return state === "same"
    ? []
    : [`${name}: ${state === "layout" ? UNCHANGED_TEXT.layout : countRules(rows)}`];
}

function changedRows({ rows, state }: TextChange): ReadonlyArray<string> {
  return state === "changed"
    ? rows.filter(isRowChanged).flatMap((row) => rowLines(row, { color: false, labels: true }))
    : [];
}

function changeLines(place: string, { before, after }: OracleLockChange): ReadonlyArray<string> {
  const statement = changeOf(before.statement, after.statement);
  const limits = changeOf(before.limits, after.limits);
  return [
    `  ~ changed ${after.id} (${place})`,
    ...(before.package === after.package
      ? []
      : [`      package: ${before.package} -> ${after.package}`]),
    ...changeTag("      rules", statement),
    ...changedRows(statement),
    ...changeTag("      limits", limits),
    ...changedRows(limits),
  ];
}

export const BODY_DRIFT_CHANGE =
  "the oracle body (its model, assertions, or fixed examples) changed since the lock, without a law-text diff";

export const BODY_DRIFT_ACTION = `Tell the reviewer what each oracle now expects. This notice fails nothing, and \`${ORACLE_LOCK_COMMAND}\`, run with explicit user approval, clears it.`;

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
    ...diff.added.map((law) => `  + added ${law.id} (${place(law)}) [${ruleCount(law)}]`),
    ...diff.changed.flatMap((change) => changeLines(place(change.after), change)),
    ...diff.removed.map((law) => `  - removed ${law.id} (${law.package}) [${ruleCount(law)}]`),
    oracleLockDirective(file),
    `For review, \`${ORACLE_LAWS_DIFF_COMMAND}\` prints every pending law in full, and \`${ORACLE_LAWS_DIFF_COMMAND} --html --out <file>\` writes them as a page.`,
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
  const bodyDrift = lawBodyDrift(locked.success, laws);
  if (isEmptyDiff(diff)) {
    return { status: "locked", file, count: laws.length, bodyDrift };
  }
  const where = new Map(laws.map((law) => [law.id, `${law.file}:${law.line}`]));
  const rendered = renderOracleLockDiff(file, diff, where);
  return {
    status: "differs",
    file,
    missing,
    diff,
    bodyDrift,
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
