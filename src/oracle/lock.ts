import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Array, Function, Order, Record, Result, Schema, String } from "effect";
import { parseSync } from "oxc-parser";
import type { AstNode } from "./ast.ts";
import { isAstNode } from "./ast.ts";
import type { LawBodies } from "./law-body.ts";
import { isBodyChanged, lawBodies } from "./law-body.ts";
import type { LawFields } from "./law-calls.ts";
import { constLookupOf, lawFields, lawOwnsOf, lineOf, oraclePropertyCalls } from "./law-calls.ts";
import type { TextChange } from "./law-diff.ts";
import { changeOf, countRules, isRowChanged, UNCHANGED_TEXT, visibleText } from "./law-diff.ts";
import { rowLines } from "./law-rows.ts";
import { wrapWords } from "./law-wrap.ts";
import { programLoader } from "./module-links.ts";
import { discoverOracleFiles } from "./package-files.ts";
import type { StaticLookup } from "./static-text.ts";
import { findStaticProperty, normalizeLawText, staticText } from "./static-text.ts";

export { wrapLawText, wrapWords } from "./law-wrap.ts";

export const DEFAULT_ORACLE_LOCK_FILE = "oracles.lock";

export const ORACLE_LOCK_COMMAND = "bunx starship oracle lock";

export const ORACLE_LAWS_DIFF_COMMAND = "bunx starship laws --diff";

export const NO_FEATURE = "(unassigned)";

export type LockedLaw = {
  readonly id: string;
  readonly package: string;
  readonly feature?: string;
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

const PLAIN_SCALAR = /^[a-z][a-z0-9]*(?:[-_.][a-z0-9]+)*$/;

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
  feature: Schema.optionalKey(Schema.String),
  statement: Schema.String,
  limits: Schema.optionalKey(Schema.String),
  bodyHash: Schema.optionalKey(Schema.String),
});

const LockFile = Schema.Record(Schema.String, LockEntry);

const decodeLockFile = Schema.decodeUnknownResult(LockFile, { onExcessProperty: "error" });

type LawText = LawFields & { readonly feature: string | undefined };

type PlainLaw = {
  readonly id: string;
  readonly package: string;
  readonly statement: string;
  feature?: string;
  limits?: string;
};

function plainLaw(law: LawText | LockedLaw, pkg: string): LockedLaw {
  const feature = normalizeLawText(law.feature ?? "");
  const limits = normalizeLawText(law.limits ?? "");
  const plain: PlainLaw = {
    id: law.id,
    package: pkg,
    statement: normalizeLawText(law.statement),
  };
  if (feature.length > 0) {
    plain.feature = feature;
  }
  if (limits.length > 0) {
    plain.limits = limits;
  }
  return plain;
}

function featureOf(
  call: AstNode,
  id: string,
  lookup: StaticLookup,
): Result.Result<string | undefined, string> {
  const law = findStaticProperty(call.arguments?.[0], "law", lookup);
  const found = law.kind === "found" ? findStaticProperty(law.value, "feature", lookup) : law;
  if (found.kind !== "found") {
    return Result.succeed(undefined);
  }
  const feature = staticText(found.value, lookup);
  return feature === undefined
    ? Result.fail(`oracleProperty "${id}" has a \`law.feature\` that is not statically resolvable`)
    : Result.succeed(feature);
}

function lawTextOf(call: AstNode, lookup: StaticLookup): Result.Result<LawText, string> {
  return Result.flatMap(lawFields(call, lookup), (fields) =>
    Result.map(featureOf(call, fields.id, lookup), (feature) => ({ ...fields, feature })),
  );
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
      `${file}: does not parse: ${Array.join(
        Array.map(parsed.errors, (error) => error.message),
        "; ",
      )}`,
    ]);
  }
  const lookup = constLookupOf(program);
  const laws: Array<OracleLawRecord> = [];
  const problems: Array<string> = [];
  for (const call of oraclePropertyCalls(program)) {
    const line = lineOf(text, call);
    const fields = lawTextOf(call, lookup);
    if (Result.isFailure(fields)) {
      problems.push(
        `${file}:${line}: ${fields.failure}. Write it as a string, a template, a + concatenation, an array .join(), or a top-level const of those.`,
      );
    } else {
      laws.push({
        ...plainLaw(fields.success, pkg),
        file,
        line,
        owns: lawOwnsOf(call, lookup),
        bodyHash: bodies.hashOf(bodies.path, program, call),
      });
    }
  }
  return problems.length > 0 ? Result.fail(problems) : Result.succeed(laws);
}

function excluded(name: string, exclude: ReadonlyArray<string>): boolean {
  return Array.some(exclude, (pattern) => new Bun.Glob(pattern).match(name));
}

function duplicateProblems(laws: ReadonlyArray<OracleLawRecord>): ReadonlyArray<string> {
  const byId = new Map<string, Array<OracleLawRecord>>();
  for (const law of laws) {
    byId.set(law.id, [...(byId.get(law.id) ?? []), law]);
  }
  return Array.flatMap([...byId], ([id, found]) =>
    found.length > 1
      ? [
          `oracle law id "${id}" is declared more than once: ${Array.join(
            Array.map(found, (law) => `${law.file}:${law.line}`),
            ", ",
          )}. Give each law its own id.`,
        ]
      : [],
  );
}

function compareFeatures(a: string | undefined, b: string | undefined): -1 | 0 | 1 {
  if (a === undefined || b === undefined) {
    return a === b ? 0 : a === undefined ? 1 : -1;
  }
  return String.localeCompare(b)(a);
}

const byPlaceOrder: Order.Order<LockedLaw> = Order.make(
  (a, b) =>
    String.localeCompare(b.package)(a.package) ||
    compareFeatures(a.feature, b.feature) ||
    String.localeCompare(b.id)(a.id),
);

export const extractOracleLaws: {
  (
    workspaces: ReadonlyArray<LockWorkspace>,
    exclude?: ReadonlyArray<string>,
  ): (root: string) => Result.Result<ReadonlyArray<OracleLawRecord>, ReadonlyArray<string>>;
  (
    root: string,
    workspaces: ReadonlyArray<LockWorkspace>,
    exclude?: ReadonlyArray<string>,
  ): Result.Result<ReadonlyArray<OracleLawRecord>, ReadonlyArray<string>>;
} = Function.dual(
  (args) => typeof args[0] === "string",
  (
    root: string,
    workspaces: ReadonlyArray<LockWorkspace>,
    exclude: ReadonlyArray<string> = [],
  ): Result.Result<ReadonlyArray<OracleLawRecord>, ReadonlyArray<string>> => {
    const laws: Array<OracleLawRecord> = [];
    const problems: Array<string> = [];
    const { hashOf } = lawBodies(programLoader());
    const governed = Array.sort(
      Array.filter(workspaces, (workspace) => !excluded(workspace.name, exclude)),
      Order.make<LockWorkspace>((a, b) => String.localeCompare(b.name)(a.name)),
    );
    for (const workspace of governed) {
      const dir = join(root, workspace.dir);
      for (const relativeFile of discoverOracleFiles(dir)) {
        const file = String.replaceAll("\\", "/")(join(workspace.dir, relativeFile));
        const path = join(dir, relativeFile);
        const found = lawsInFile(workspace.name, file, readFileSync(path, "utf8"), {
          path,
          hashOf,
        });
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
      : Result.succeed(Array.sort(laws, byPlaceOrder));
  },
);

function yamlScalar(text: string): string {
  return PLAIN_SCALAR.test(text) && !YAML_WORDS.has(text)
    ? text
    : Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(text));
}

function blockLine(line: string): string {
  return line.length === 0 ? "" : `${BLOCK_INDENT}${line}`;
}

function textField(name: string, text: string): ReadonlyArray<string> {
  const normalized = normalizeLawText(text);
  if (normalized.length === 0) {
    return [`  ${name}: ""`];
  }
  if (String.includes("\n")(normalized)) {
    return [`  ${name}: |-`, ...Array.map(String.split(normalized, "\n"), blockLine)];
  }
  return [
    `  ${name}: >-`,
    ...Array.map(
      wrapWords(normalized, WRAP_WIDTH - BLOCK_INDENT.length),
      (line) => `${BLOCK_INDENT}${line}`,
    ),
  ];
}

function withBodyHash(law: LockedLaw): LockedLaw {
  const plain = plainLaw(law, law.package);
  return law.bodyHash === undefined ? plain : { ...plain, bodyHash: law.bodyHash };
}

export function formatOracleLock(laws: ReadonlyArray<LockedLaw>): string {
  const lines: Array<string> = [...LOCK_HEADER];
  const sorted = Array.sort(Array.map(laws, withBodyHash), byPlaceOrder);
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
      `${yamlScalar(law.id)}:`,
      `  package: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(law.package))}`,
      ...(law.feature === undefined ? [] : [`  feature: ${yamlScalar(law.feature)}`]),
      ...textField("statement", law.statement),
      ...(law.limits === undefined ? [] : textField("limits", law.limits)),
      ...(law.bodyHash === undefined
        ? []
        : [
            `  bodyHash: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(law.bodyHash))}`,
          ]),
    );
  }
  return `${Array.join(lines, "\n")}\n`;
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : globalThis.String(error);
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
    Array.sort(
      Array.map(Record.toEntries(decoded.success), ([id, entry]) => withBodyHash({ id, ...entry })),
      byPlaceOrder,
    ),
  );
}

function sameText(a: LockedLaw, b: LockedLaw): boolean {
  return (
    a.package === b.package && a.statement === b.statement && (a.limits ?? "") === (b.limits ?? "")
  );
}

function sameLaw(a: LockedLaw, b: LockedLaw): boolean {
  return a.feature === b.feature && sameText(a, b);
}

export const diffOracleLock: {
  (actual: ReadonlyArray<LockedLaw>): (locked: ReadonlyArray<LockedLaw>) => OracleLockDiff;
  (locked: ReadonlyArray<LockedLaw>, actual: ReadonlyArray<LockedLaw>): OracleLockDiff;
} = Function.dual(
  2,
  (locked: ReadonlyArray<LockedLaw>, actual: ReadonlyArray<LockedLaw>): OracleLockDiff => {
    const before = new Map(Array.map(locked, (law) => [law.id, plainLaw(law, law.package)]));
    const after = new Map(Array.map(actual, (law) => [law.id, plainLaw(law, law.package)]));
    const added = Array.filter([...after.values()], (law) => !before.has(law.id));
    const removed = Array.filter([...before.values()], (law) => !after.has(law.id));
    const changed = Array.flatMap([...after.values()], (law) => {
      const previous = before.get(law.id);
      return previous === undefined || sameLaw(previous, law)
        ? []
        : [{ before: previous, after: law }];
    });
    return {
      added: Array.sort(added, byPlaceOrder),
      removed: Array.sort(removed, byPlaceOrder),
      changed: Array.sort(
        changed,
        Order.make<OracleLockChange>((a, b) => byPlaceOrder(a.after, b.after)),
      ),
    };
  },
);

export const lawBodyDrift: {
  (
    laws: ReadonlyArray<OracleLawRecord>,
  ): (locked: ReadonlyArray<LockedLaw>) => ReadonlyArray<OracleLawRecord>;
  (
    locked: ReadonlyArray<LockedLaw>,
    laws: ReadonlyArray<OracleLawRecord>,
  ): ReadonlyArray<OracleLawRecord>;
} = Function.dual(
  2,
  (
    locked: ReadonlyArray<LockedLaw>,
    laws: ReadonlyArray<OracleLawRecord>,
  ): ReadonlyArray<OracleLawRecord> => {
    const before = new Map(Array.map(locked, (law) => [law.id, law]));
    return Array.filter(laws, (law) => {
      const previous = before.get(law.id);
      return (
        previous !== undefined &&
        sameText(plainLaw(previous, previous.package), plainLaw(law, law.package)) &&
        isBodyChanged(previous.bodyHash, law.bodyHash)
      );
    });
  },
);

function lockWords(text: string): ReadonlyArray<string> {
  return text.length === 0
    ? []
    : String.split(String.replaceAll("\n", ` ${LINE_BREAK_MARK} `)(text), / +/);
}

type DiffRun = {
  readonly value: ReadonlyArray<string>;
  readonly added: boolean;
  readonly removed: boolean;
};

function markedRun(change: DiffRun): string {
  const text = Array.join(change.value, " ");
  if (change.removed) {
    return `[-${text}-]`;
  }
  return change.added ? `{+${text}+}` : text;
}

export const wordDiff: {
  (after: string): (before: string) => string;
  (before: string, after: string): string;
} = Function.dual(2, (before: string, after: string): string =>
  Array.join(Array.map(Bun.diff.arrays(lockWords(before), lockWords(after)), markedRun), " "),
);

export const wordHunks: {
  (after: string, context?: number): (before: string) => ReadonlyArray<string>;
  (before: string, after: string, context?: number): ReadonlyArray<string>;
} = Function.dual(
  (args) => args.length >= 2 && typeof args[1] === "string",
  (before: string, after: string, context: number = 4): ReadonlyArray<string> => {
    const hunks: Array<string> = [];
    let current: Array<string> | undefined;
    let lead: ReadonlyArray<string> = [];
    for (const run of Bun.diff.arrays(lockWords(before), lockWords(after))) {
      if (run.added || run.removed) {
        current ??= [...lead];
        current.push(markedRun(run));
      } else if (current !== undefined && run.value.length > 2 * context) {
        hunks.push(Array.join([...current, ...run.value.slice(0, context)], " "));
        current = undefined;
        lead = run.value.slice(-context);
      } else if (current === undefined) {
        lead = run.value.slice(-context);
      } else {
        current.push(...run.value);
      }
    }
    return current === undefined ? hunks : [...hunks, Array.join(current, " ")];
  },
);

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
    ? Array.flatMap(rows, (row) =>
        isRowChanged(row) ? rowLines(row, { color: false, labels: true }) : [],
      )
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
    ...(before.feature === after.feature
      ? []
      : [
          `      feature: ${visibleText(before.feature ?? NO_FEATURE)} -> ${visibleText(after.feature ?? NO_FEATURE)}`,
        ]),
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

export const renderOracleLockDiff: {
  (diff: OracleLockDiff, where?: ReadonlyMap<string, string>): (file: string) => string;
  (file: string, diff: OracleLockDiff, where?: ReadonlyMap<string, string>): string;
} = Function.dual(
  (args) => typeof args[0] === "string",
  (file: string, diff: OracleLockDiff, where: ReadonlyMap<string, string> = new Map()): string => {
    const place = (law: LockedLaw): string => {
      const found = where.get(law.id);
      return found === undefined ? law.package : `${law.package}, ${found}`;
    };
    return Array.join(
      [
        `${file}: ${diff.added.length} added, ${diff.changed.length} changed, ${diff.removed.length} removed law(s)`,
        ...Array.map(
          diff.added,
          (law) => `  + added ${law.id} (${place(law)}) [${ruleCount(law)}]`,
        ),
        ...Array.flatMap(diff.changed, (change) => changeLines(place(change.after), change)),
        ...Array.map(
          diff.removed,
          (law) => `  - removed ${law.id} (${law.package}) [${ruleCount(law)}]`,
        ),
        oracleLockDirective(file),
        `For review, \`${ORACLE_LAWS_DIFF_COMMAND}\` prints every pending law in full, and \`${ORACLE_LAWS_DIFF_COMMAND} --html --out <file>\` writes them as a page.`,
      ],
      "\n",
    );
  },
);

function isEmptyDiff(diff: OracleLockDiff): boolean {
  return diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0;
}

export const checkOracleLock: {
  (
    workspaces: ReadonlyArray<LockWorkspace>,
    options?: OracleLockOptions,
  ): (root: string) => OracleLockCheck;
  (
    root: string,
    workspaces: ReadonlyArray<LockWorkspace>,
    options?: OracleLockOptions,
  ): OracleLockCheck;
} = Function.dual(
  (args) => typeof args[0] === "string",
  (
    root: string,
    workspaces: ReadonlyArray<LockWorkspace>,
    options: OracleLockOptions = {},
  ): OracleLockCheck => {
    const file = options.file ?? DEFAULT_ORACLE_LOCK_FILE;
    const extracted = extractOracleLaws(root, workspaces, options.exclude ?? []);
    if (Result.isFailure(extracted)) {
      return {
        status: "invalid",
        file,
        problems: extracted.failure,
        message: Array.join(
          [
            `${file}: cannot read the oracle laws`,
            ...Array.map(extracted.failure, (problem) => `  ${problem}`),
          ],
          "\n",
        ),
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
    const where = new Map(Array.map(laws, (law) => [law.id, `${law.file}:${law.line}`]));
    const rendered = renderOracleLockDiff(file, diff, where);
    return {
      status: "differs",
      file,
      missing,
      diff,
      bodyDrift,
      message: missing ? `${file} is missing.\n${rendered}` : rendered,
    };
  },
);

export const writeOracleLock: {
  (
    workspaces: ReadonlyArray<LockWorkspace>,
    options?: OracleLockOptions,
  ): (
    root: string,
  ) => Result.Result<{ readonly file: string; readonly count: number }, ReadonlyArray<string>>;
  (
    root: string,
    workspaces: ReadonlyArray<LockWorkspace>,
    options?: OracleLockOptions,
  ): Result.Result<{ readonly file: string; readonly count: number }, ReadonlyArray<string>>;
} = Function.dual(
  (args) => typeof args[0] === "string",
  (
    root: string,
    workspaces: ReadonlyArray<LockWorkspace>,
    options: OracleLockOptions = {},
  ): Result.Result<{ readonly file: string; readonly count: number }, ReadonlyArray<string>> => {
    const file = options.file ?? DEFAULT_ORACLE_LOCK_FILE;
    const extracted = extractOracleLaws(root, workspaces, options.exclude ?? []);
    if (Result.isFailure(extracted)) {
      return Result.fail(extracted.failure);
    }
    writeFileSync(join(root, file), formatOracleLock(extracted.success));
    return Result.succeed({ file, count: extracted.success.length });
  },
);
