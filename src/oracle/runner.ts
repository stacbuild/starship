import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { Option, Result, Schema } from "effect";
import type { Answer, Answers, PreparedCheck } from "./answers.ts";
import { answerChecks } from "./answers.ts";
import { declarativeBindings, isDeclarativeModule } from "./declarative.ts";
import { tanstackDirectory } from "./engine/engine-files.ts";
import { TYPE_ERROR } from "./engine/type-rejections.ts";
import { isOn } from "./environment.ts";
import { isProductionFile } from "./files.ts";
import { ownedSources } from "./owns.ts";
import { discoverOracleFiles, isDirectory, walkPackage } from "./package-files.ts";
import { writeSchemaMistakes } from "./schema-mistakes.ts";
import type { OracleSignals, SignalRelay } from "./signals.ts";
import { createRelay, processSignals } from "./signals.ts";
import { byOracleLoads } from "./source-order.ts";
import type { OracleIo } from "./streams.ts";
import { describeError, processIo } from "./streams.ts";

export { declarativeBindings } from "./declarative.ts";
export { discoverOracleFiles } from "./package-files.ts";
export type { OracleSignal, OracleSignals } from "./signals.ts";
export type { OracleIo } from "./streams.ts";

export type StrictOwnership = {
  readonly exclude: ReadonlyArray<string>;
  readonly isStrictKind?: boolean;
};

export type RunOracleOptions = {
  readonly cwd: string;
  readonly targets?: ReadonlyArray<string>;
  readonly json?: boolean;
  readonly allowGaps?: boolean;
  readonly strictOwnership?: boolean;
  readonly strictPackages?: ReadonlyMap<string, StrictOwnership>;
  readonly sqlitePackages?: ReadonlyArray<string>;
  readonly authored?: string;
  readonly only?: string;
  readonly seed?: string;
  readonly contexts?: number;
  readonly testTimeout?: number;
  readonly envPrefix?: string;
  readonly sources?: ReadonlyArray<string>;
  readonly out?: string;
  readonly exhaustive?: boolean;
  readonly cache?: boolean;
  readonly bun?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly io?: OracleIo;
  readonly signals?: OracleSignals;
};

export type OracleFailureKind = "load" | "law" | "calibration" | "reach" | "missing" | "empty";

export type OracleFailure = {
  readonly file: string;
  readonly test: string;
  readonly kind: OracleFailureKind;
  readonly detail: string;
};

export type OracleGap = {
  readonly id: string;
  readonly key: string;
  readonly outcome: string;
  readonly source: string;
  readonly line: number | null;
  readonly original: string | null;
  readonly replacement: string | null;
};

export type OraclePackageStatus = "passed" | "failed" | "skipped" | "refused" | "error" | "stopped";

export type OraclePackageReport = {
  readonly package: string;
  readonly name: string | null;
  readonly status: OraclePackageStatus;
  readonly exitCode: number;
  readonly gapsExitCode: number | null;
  readonly oracleFiles: ReadonlyArray<string>;
  readonly sources: ReadonlyArray<string>;
  readonly out: string | null;
  readonly report: string | null;
  readonly reused: boolean;
  readonly partial: boolean;
  readonly provisional: boolean;
  readonly mutants: number;
  readonly killed: number;
  readonly typeErrors: number;
  readonly strictOwnership: boolean;
  readonly strictExclude: ReadonlyArray<string>;
  readonly unowned: number;
  readonly excludedUnowned: number;
  readonly unownedFunctions: ReadonlyArray<string>;
  readonly gaps: ReadonlyArray<OracleGap>;
  readonly failures: ReadonlyArray<OracleFailure>;
  readonly problems: ReadonlyArray<string>;
  readonly replays: ReadonlyArray<string>;
};

export type OracleRunResult = {
  readonly exitCode: number;
  readonly packages: ReadonlyArray<OraclePackageReport>;
};

export type OracleCliOptions = {
  targets: Array<string>;
  json: boolean;
  allowGaps: boolean;
  strictOwnership: boolean;
  exhaustive: boolean;
  cache: boolean;
  authored?: string;
  only?: string;
  seed?: string;
  contexts?: number;
  testTimeout?: number;
  envPrefix?: string;
  sources?: Array<string>;
  out?: string;
};

type FlagValue = {
  readonly flag: string;
  readonly value: string | undefined;
  readonly next: number;
};

export type ParsedOracleArgs =
  | { readonly kind: "run"; readonly options: OracleCliOptions }
  | { readonly kind: "help" }
  | { readonly kind: "docs" }
  | { readonly kind: "invalid"; readonly error: string };

export const ORACLE_USAGE = [
  "Usage: starship oracle [package...] [options]",
  "",
  "Runs every *.oracle.test.ts file of each package through the gap check of @tanstack/oracles,",
  "on Starship's Bun engine, and fails on a failing, skipped, or unloaded baseline oracle file,",
  "calibration, or declared state, and on any gap. Without a package it checks the package that",
  "holds the working directory, or every workspace package from the workspace root.",
  "",
  "`starship oracle lock` writes every law into the Starship.oracle({ lock }) file, which",
  "`starship check` compares with the oracle files. Run it only with explicit user approval.",
  "",
  "Options:",
  "  --allow-gaps          Report gaps without failing (exploration only)",
  "  --strict-ownership    Also fail on any mutant in a function no oracle owns, in every",
  "                        package (Starship.oracle({ strict }) turns it on per package)",
  "  --json                Print one JSON report instead of the oracle-gaps stream",
  "  --authored <dir>      Authored mutants (oracle-gaps --mutants)",
  "  --only <id,id>        Run only these mutants (a partial run)",
  "  --seed <n>            Campaign seed (default 1)",
  "  --contexts <n>        Worker threads of the engine (default one per CPU, from 2 to 16)",
  "  --test-timeout <ms>   Time limit per test, for the baseline and every mutant",
  "  --env-prefix <name>   Prefix of the replay variables, as configureOracles sets it (default ORACLE)",
  "  --source <a,b>        Sources to mutate, relative to the package (default: every production",
  "                        file under src/ and every file an owns entry names)",
  "  --out <dir>           Directory for the oracle-gaps reports",
  "  --exhaustive          Run every test that can reach a mutant, without a shortcut or a stop at",
  "                        the first rejection (a check of the engine itself)",
  "  --no-cache            Judge every package, also one that did not change since it last passed",
  "  --docs                Print the directory of the @tanstack/oracles reference docs",
].join("\n");

const DEFAULT_SEED = "1";

const SOURCE_ROOT = "src";

const NON_GAP_OUTCOMES = new Set(["killed", "unowned", TYPE_ERROR]);

const DEFAULT_ENV_PREFIX = "ORACLE";

const PASSED_ENV = new Set([
  "APPDATA",
  "CI",
  "COLORTERM",
  "COMSPEC",
  "DEBUG",
  "FORCE_COLOR",
  "GITHUB_ACTIONS",
  "HOME",
  "HOMEDRIVE",
  "HOMEPATH",
  "LANG",
  "LANGUAGE",
  "LOCALAPPDATA",
  "LOGNAME",
  "NODE_ENV",
  "NO_COLOR",
  "PATH",
  "PATHEXT",
  "PROGRAMDATA",
  "SHELL",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "TEMP",
  "TERM",
  "TMP",
  "TMPDIR",
  "TZ",
  "USER",
  "USERPROFILE",
  "WINDIR",
]);

const PASSED_ENV_PREFIXES = ["LC"];

export const SETUP_ERROR_HINT =
  "hint: a setup-error gap means an oracle file failed to load with the mutant in place. An oracle file that imports an owned module at its top crashes on load when the mutant breaks a call that the module makes on load: load the module at the top with a caught `await import(...)` and observe a failed load in the driver instead.";

const UNDECIDED_OUTCOMES = new Set(["indeterminate", "timeout"]);

const VALUE_FLAGS = new Set([
  "--authored",
  "--only",
  "--seed",
  "--contexts",
  "--test-timeout",
  "--env-prefix",
  "--source",
  "--out",
]);

const BOOLEAN_FLAGS = new Set([
  "--allow-gaps",
  "--strict-ownership",
  "--json",
  "--exhaustive",
  "--no-cache",
]);

const PROBLEM_LINE = /^(?:refused: |fix: |oracle-gaps: error )/;

const REPLAY_LINE = /^(\s*)(replay|Replay|Rerun): (.*)$/;

const ENV_PREFIX = /^[A-Za-z_][A-Za-z0-9_]*$/;

const BaselineEntry = Schema.Struct({
  file: Schema.String,
  ordinary: Schema.optionalKey(Schema.Boolean),
  failure: Schema.optionalKey(Schema.String),
  laws: Schema.optionalKey(Schema.Array(Schema.String)),
  passed: Schema.optionalKey(Schema.Finite),
  failed: Schema.optionalKey(Schema.Finite),
  skipped: Schema.optionalKey(Schema.Finite),
});

const MutantResult = Schema.Struct({
  id: Schema.String,
  key: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.String),
  function: Schema.optionalKey(Schema.String),
  schema: Schema.optionalKey(Schema.Boolean),
  position: Schema.optionalKey(Schema.Finite),
  line: Schema.optionalKey(Schema.Finite),
  original: Schema.optionalKey(Schema.String),
  replacement: Schema.optionalKey(Schema.String),
  outcome: Schema.String,
  class: Schema.optionalKey(Schema.String),
  detectedOutcome: Schema.optionalKey(Schema.String),
  authored: Schema.optionalKey(Schema.Boolean),
  probeGuard: Schema.optionalKey(Schema.Boolean),
});

const GapResults = Schema.Struct({
  provisional: Schema.optionalKey(Schema.Boolean),
  baseline: Schema.Array(BaselineEntry),
  results: Schema.Array(MutantResult),
});

export type GapResults = typeof GapResults.Type;

const DependencyMap = Schema.Record(Schema.String, Schema.String);

const PackageManifest = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  dependencies: Schema.optionalKey(DependencyMap),
  peerDependencies: Schema.optionalKey(DependencyMap),
  devDependencies: Schema.optionalKey(DependencyMap),
  workspaces: Schema.optionalKey(
    Schema.Union([
      Schema.Array(Schema.String),
      Schema.Struct({ packages: Schema.optionalKey(Schema.Array(Schema.String)) }),
    ]),
  ),
});

type PackageManifest = typeof PackageManifest.Type;

const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(PackageManifest));

const decodeResults = Schema.decodeUnknownResult(Schema.fromJsonString(GapResults));

function readManifest(dir: string): PackageManifest | undefined {
  const path = join(dir, "package.json");
  if (!existsSync(path)) {
    return undefined;
  }
  return Option.getOrUndefined(decodeManifest(readFileSync(path, "utf8")));
}

function isPatternList(
  workspaces: NonNullable<PackageManifest["workspaces"]>,
): workspaces is ReadonlyArray<string> {
  return Array.isArray(workspaces);
}

function workspacePatterns(manifest: PackageManifest | undefined): ReadonlyArray<string> {
  const workspaces = manifest?.workspaces;
  if (workspaces === undefined) {
    return [];
  }
  return isPatternList(workspaces) ? workspaces : (workspaces.packages ?? []);
}

function canonicalPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function nearestPackageDir(start: string): string | undefined {
  let dir = resolve(start);
  while (true) {
    if (readManifest(dir) !== undefined) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
}

function workspaceRootOf(start: string): string | undefined {
  let dir = resolve(start);
  while (true) {
    if (workspacePatterns(readManifest(dir)).length > 0) {
      return dir;
    }
    const parent = dirname(dir);
    if (parent === dir) {
      return undefined;
    }
    dir = parent;
  }
}

function normalizePattern(pattern: string): string {
  return pattern.trim().replace(/^\.\//, "").replace(/\/+$/, "");
}

type WorkspaceCandidate = {
  readonly packageJson: string;
  readonly canonicalDir: string;
  readonly direct: boolean;
};

export function workspacePackageDirs(root: string): ReadonlyArray<string> {
  const includes: Array<string> = [];
  const excludes: Array<Bun.Glob> = [];
  for (const raw of workspacePatterns(readManifest(root))) {
    const pattern = normalizePattern(raw);
    if (pattern.startsWith("!")) {
      const negated = normalizePattern(pattern.slice(1));
      if (negated.length > 0) {
        excludes.push(new Bun.Glob(negated), new Bun.Glob(`${negated}/**`));
      }
    } else if (pattern.length > 0) {
      includes.push(pattern);
    }
  }
  const rootCanonical = canonicalPath(root) ?? root;
  const candidates = new Set<string>();
  for (const pattern of includes) {
    const glob = new Bun.Glob(`${pattern}/package.json`);
    for (const file of glob.scanSync({ cwd: root, onlyFiles: true, followSymlinks: true })) {
      const rel = file.replaceAll("\\", "/");
      if (
        rel !== "package.json" &&
        !rel.split("/").includes("node_modules") &&
        !excludes.some((exclude) => exclude.match(dirname(rel)))
      ) {
        candidates.add(rel);
      }
    }
  }
  const located: Array<WorkspaceCandidate> = [];
  for (const packageJson of candidates) {
    const canonicalDir = canonicalPath(join(root, dirname(packageJson)));
    if (canonicalDir !== undefined && canonicalDir !== rootCanonical) {
      const direct =
        relative(rootCanonical, canonicalDir).replaceAll("\\", "/") === dirname(packageJson);
      located.push({ packageJson, canonicalDir, direct });
    }
  }
  const byCanonical = new Map<string, string>();
  for (const candidate of located.toSorted(
    (a, b) => Number(b.direct) - Number(a.direct) || a.packageJson.localeCompare(b.packageJson),
  )) {
    if (!byCanonical.has(candidate.canonicalDir)) {
      byCanonical.set(candidate.canonicalDir, candidate.packageJson);
    }
  }
  return [...byCanonical.values()]
    .map((packageJson) => join(root, dirname(packageJson)))
    .toSorted((a, b) => a.localeCompare(b));
}

export function productionSources(packageDir: string): ReadonlyArray<string> {
  return walkPackage(packageDir, join(packageDir, SOURCE_ROOT), isProductionFile);
}

export function defaultSources(
  packageDir: string,
  oracleFiles: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return [
    ...new Set([...productionSources(packageDir), ...ownedSources(packageDir, oracleFiles)]),
  ].toSorted((a, b) => a.localeCompare(b));
}

export function oracleDocsDir(): string {
  return join(tanstackDirectory(), "docs");
}

export function oracleEnv(
  base: Readonly<Record<string, string | undefined>>,
  envPrefix: string = DEFAULT_ENV_PREFIX,
): Readonly<Record<string, string | undefined>> {
  const prefixes = [...PASSED_ENV_PREFIXES, DEFAULT_ENV_PREFIX, envPrefix].map(
    (prefix) => `${prefix}_`,
  );
  return Object.fromEntries(
    Object.entries(base).filter(
      ([name]) =>
        PASSED_ENV.has(name.toUpperCase()) || prefixes.some((prefix) => name.startsWith(prefix)),
    ),
  );
}

function shellWord(word: string): string {
  return /^[\w./=:@+-]+$/.test(word) ? word : `'${word.replaceAll("'", String.raw`'\''`)}'`;
}

export function inPackage(line: string, packageDir: string): string {
  const [, indent = "", label = "", command] = REPLAY_LINE.exec(line) ?? [];
  return command === undefined
    ? line
    : `${indent}${label}: cd ${shellWord(packageDir)} && ${command}`;
}

const CAMPAIGN_UNIT =
  /^(?:fixed seed -?\d+|random seed|fixed history|constructed history|enumerated history): /;

function unitOf(test: string): string {
  return (test.split(" > ").at(-1) ?? test).replace(CAMPAIGN_UNIT, "");
}

function failureKind(test: string, detail: string): OracleFailureKind {
  const last = test.split(" > ").at(-1) ?? test;
  if (last.startsWith("calibration: ") || last.startsWith("probe ")) {
    return "calibration";
  }
  if (last === "reach" || detail.includes("did not enter")) {
    return "reach";
  }
  return "law";
}

type BaselineEntry = GapResults["baseline"][number];

function lawFailures(entry: BaselineEntry): ReadonlyArray<OracleFailure> {
  const tests = entry.laws ?? [];
  if (tests.length === 0) {
    return [
      {
        file: entry.file,
        test: "",
        kind: "load",
        detail: entry.failure ?? "the oracle file failed without a failing test",
      },
    ];
  }
  const named = tests.map((test) => {
    const short = test.startsWith(`${entry.file} > `) ? test.slice(entry.file.length + 3) : test;
    const prefix = `${short}: `;
    const detail =
      entry.failure?.startsWith(prefix) === true ? entry.failure.slice(prefix.length) : "";
    return { short, detail, kind: failureKind(short, detail) };
  });
  const unreached = new Set(
    named.filter((test) => test.kind === "reach").map((test) => unitOf(test.short)),
  );
  return named.map((test) => ({
    file: entry.file,
    test: test.short,
    kind: test.kind === "law" && unreached.has(unitOf(test.short)) ? "reach" : test.kind,
    detail: test.detail,
  }));
}

function entryFailures(entry: BaselineEntry, owned: boolean): ReadonlyArray<OracleFailure> {
  if (entry.ordinary === true) {
    return owned
      ? [
          {
            file: entry.file,
            test: "",
            kind: "load",
            detail:
              entry.failure ??
              "it has no oracleProperty call with an owns list that the engine can read, so none of its laws judges a mutant",
          },
        ]
      : [];
  }
  if ((entry.failed ?? 0) > 0 || entry.failure !== undefined) {
    return lawFailures(entry);
  }
  if ((entry.passed ?? 0) > 0) {
    return [];
  }
  const skipped = entry.skipped ?? 0;
  return [
    {
      file: entry.file,
      test: "",
      kind: "empty",
      detail:
        skipped > 0
          ? `no law ran: all ${skipped} of its tests were skipped`
          : "no law ran: it registered no test",
    },
  ];
}

export function baselineFailures(
  results: GapResults,
  oracleFiles: ReadonlyArray<string> = [],
  full = false,
): ReadonlyArray<OracleFailure> {
  const owned = new Set(oracleFiles);
  const failures = results.baseline.flatMap((entry) => entryFailures(entry, owned.has(entry.file)));
  if (!full) {
    return failures;
  }
  const ran = new Set(results.baseline.map((entry) => entry.file));
  const missing = oracleFiles.flatMap((file): ReadonlyArray<OracleFailure> =>
    ran.has(file)
      ? []
      : [
          {
            file,
            test: "",
            kind: "missing",
            detail: "the engine never ran this oracle file, so none of its laws judges a mutant",
          },
        ],
  );
  return [...failures, ...missing];
}

type MutantResult = GapResults["results"][number];

function isGap(result: MutantResult): boolean {
  return (
    result.probeGuard !== true &&
    (!NON_GAP_OUTCOMES.has(result.outcome) ||
      (result.outcome === "unowned" && result.authored === true))
  );
}

function functionKey(result: MutantResult): string {
  return `${result.source ?? "?"}#${result.function ?? "?"}`;
}

function inDeclarativeBinding(result: MutantResult, declarative: ReadonlySet<string>): boolean {
  return result.authored !== true && declarative.has(functionKey(result));
}

export function resultGaps(results: GapResults): ReadonlyArray<OracleGap> {
  return results.results.filter(isGap).map((result) => ({
    id: result.id,
    key: result.key ?? result.id,
    outcome: result.outcome,
    source: result.source ?? "",
    line: result.line ?? null,
    original: result.original ?? null,
    replacement: result.replacement ?? null,
  }));
}

export type OracleOwnership = {
  readonly unowned: number;
  readonly functions: ReadonlyArray<string>;
  readonly excluded: number;
};

function declarativeSetFor(
  packageDir: string,
  sources: ReadonlyArray<string>,
): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const source of sources) {
    const full = join(packageDir, source);
    if (!existsSync(full)) {
      continue;
    }
    for (const name of declarativeBindings(full, readFileSync(full, "utf8"))) {
      keys.add(`${source}#${name}`);
    }
  }
  return keys;
}

function sourceExcluder(globs: ReadonlyArray<string>): (source: string) => boolean {
  const matchers = globs.flatMap((glob) => {
    const pattern = normalizePattern(glob);
    return pattern.length === 0 ? [] : [new Bun.Glob(pattern), new Bun.Glob(`${pattern}/**`)];
  });
  return (source) => matchers.some((matcher) => matcher.match(source));
}

export function unownedMutants(
  results: GapResults,
  declarative: ReadonlySet<string> = new Set(),
  exclude: ReadonlyArray<string> = [],
): OracleOwnership {
  const excluded = sourceExcluder(exclude);
  const unowned = results.results.filter(
    (result) =>
      result.probeGuard !== true &&
      result.outcome === "unowned" &&
      !inDeclarativeBinding(result, declarative) &&
      result.authored !== true,
  );
  const owed = unowned.filter((result) => !excluded(result.source ?? ""));
  return {
    unowned: owed.length,
    functions: [...new Set(owed.map(functionKey))].toSorted((a, b) => a.localeCompare(b)),
    excluded: unowned.length - owed.length,
  };
}

type PackageTarget = {
  readonly dir: string;
  readonly name: string | null;
  readonly problem?: string;
};

function named(dir: string): PackageTarget {
  return { dir, name: readManifest(dir)?.name ?? null };
}

type Strictness = {
  readonly strict: boolean;
  readonly exclude: ReadonlyArray<string>;
  readonly lastResort: string;
};

const EXCLUDE_HINT = "to the rule's exclude";

const WAIVER_HINT =
  "to the waiveOwnership of a temporary sunsets.yaml entry (a shared, domain, or vendor package takes no exclude)";

function strictnessOf(options: RunOracleOptions, target: PackageTarget): Strictness {
  const configured = target.name === null ? undefined : options.strictPackages?.get(target.name);
  return {
    strict: options.strictOwnership === true || configured !== undefined,
    exclude: configured?.exclude ?? [],
    lastResort: configured?.isStrictKind === true ? WAIVER_HINT : EXCLUDE_HINT,
  };
}

function resolveTargets(options: RunOracleOptions): ReadonlyArray<PackageTarget> {
  const cwd = resolve(options.cwd);
  const root = workspaceRootOf(cwd);
  const here = nearestPackageDir(cwd);
  const workspace =
    root === undefined ? (here === undefined ? [] : [here]) : workspacePackageDirs(root);
  const targets = options.targets ?? [];
  if (targets.length === 0) {
    if (here === undefined) {
      return [{ dir: cwd, name: null, problem: `no package.json at or above ${cwd}` }];
    }
    if (workspacePatterns(readManifest(here)).length > 0) {
      return workspace.map(named);
    }
    return [named(here)];
  }
  return targets.map((target) => {
    const path = resolve(cwd, target);
    if (isDirectory(path) && readManifest(path) !== undefined) {
      return named(path);
    }
    const match = workspace.find((dir) => readManifest(dir)?.name === target);
    if (match !== undefined) {
      return named(match);
    }
    return {
      dir: path,
      name: null,
      problem: `"${target}" is neither a package directory nor a workspace package name`,
    };
  });
}

function emptyReport(
  target: PackageTarget,
  status: OraclePackageStatus,
  exitCode: number,
  extra: Partial<OraclePackageReport> = {},
): OraclePackageReport {
  return {
    package: target.dir,
    name: target.name,
    status,
    exitCode,
    gapsExitCode: null,
    oracleFiles: [],
    sources: [],
    out: null,
    report: null,
    reused: false,
    partial: false,
    provisional: false,
    mutants: 0,
    killed: 0,
    typeErrors: 0,
    strictOwnership: false,
    strictExclude: [],
    unowned: 0,
    excludedUnowned: 0,
    unownedFunctions: [],
    gaps: [],
    failures: [],
    problems: [],
    replays: [],
    ...extra,
  };
}

function gapsArgs(
  options: RunOracleOptions,
  target: PackageTarget,
  sources: ReadonlyArray<string>,
  out: string,
): ReadonlyArray<string> {
  const args = [
    "--package",
    target.dir,
    "--source",
    sources.join(","),
    "--seed",
    options.seed ?? DEFAULT_SEED,
    "--out",
    out,
  ];
  if (options.authored !== undefined) {
    args.push("--mutants", resolve(options.cwd, options.authored));
  }
  if (options.only !== undefined) {
    args.push("--only", options.only);
  }
  if (options.contexts !== undefined) {
    args.push("--contexts", String(options.contexts));
  }
  if (options.testTimeout !== undefined) {
    args.push("--test-timeout", String(options.testTimeout));
  }
  if (options.envPrefix !== undefined) {
    args.push("--env-prefix", options.envPrefix);
  }
  return args;
}

function statusOfExit(code: number): OraclePackageStatus {
  if (code === 2) {
    return "refused";
  }
  if (code === 130 || code === 143) {
    return "stopped";
  }
  return "error";
}

function slugOf(target: PackageTarget, root: string): string {
  const label = target.name ?? relative(root, target.dir);
  const slug = label.replaceAll(/[^A-Za-z0-9._-]+/g, "+").replace(/^[+.]+/, "");
  return slug.length > 0 ? slug : "package";
}

function prepareOut(out: string): string | undefined {
  try {
    mkdirSync(out, { recursive: true });
    rmSync(join(out, "results.json"), { force: true });
    rmSync(join(out, "summary.md"), { force: true });
    return undefined;
  } catch (error) {
    return `cannot prepare the report directory ${out}: ${describeError(error)}`;
  }
}

function outcomeOf(result: MutantResult): string {
  if (
    result.class === "indeterminate" &&
    (result.outcome === "survived" || result.outcome === "uncovered")
  ) {
    return result.class;
  }
  if (result.outcome !== "uncovered") {
    return result.outcome;
  }
  if (result.detectedOutcome === undefined) {
    return "unowned";
  }
  return result.class === undefined ? result.detectedOutcome : "survived";
}

function undecidedHint(gaps: ReadonlyArray<OracleGap>): ReadonlyArray<string> {
  const undecided = gaps.filter((gap) => UNDECIDED_OUTCOMES.has(gap.outcome));
  if (undecided.length === 0) {
    return [];
  }
  const timeouts = undecided.filter((gap) => gap.outcome === "timeout").length;
  return [
    `undecided: ${timeouts} timeout and ${undecided.length - timeouts} indeterminate gap(s) that no law judged, also not when each mutant ran once more with nothing else running. Make the tests that reach them faster, or independent of the clock and of random values`,
  ];
}

function withCallTreeGaps(results: GapResults): GapResults {
  return {
    ...results,
    results: results.results.map((result) => ({ ...result, outcome: outcomeOf(result) })),
  };
}

function readResults(path: string): Result.Result<GapResults, string> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return Result.fail(`the engine finished, but ${path} is unreadable: ${describeError(error)}`);
  }
  const decoded = decodeResults(text);
  return Result.isFailure(decoded)
    ? Result.fail(
        `the engine finished, but ${path} is not a gap report: ${decoded.failure.message}`,
      )
    : Result.succeed(withCallTreeGaps(decoded.success));
}

function isDeclarativeSource(dir: string, source: string): boolean {
  const filePath = join(dir, source);
  try {
    return isDeclarativeModule(filePath, readFileSync(filePath, "utf8"));
  } catch {
    return false;
  }
}

function withoutOracleFiles(options: RunOracleOptions, target: PackageTarget): OraclePackageReport {
  const { strict, exclude, lastResort } = strictnessOf(options, target);
  const excluded = sourceExcluder(exclude);
  const unowned = strict
    ? productionSources(target.dir).filter(
        (source) => !excluded(source) && !isDeclarativeSource(target.dir, source),
      )
    : [];
  if (unowned.length === 0) {
    return emptyReport(target, "skipped", 0, { strictOwnership: strict, strictExclude: exclude });
  }
  const owed = `${unowned.length} production file(s) and no *.oracle.test.ts file, so no oracle owns ${unowned.join(", ")}`;
  return emptyReport(target, "failed", 1, {
    sources: unowned,
    strictOwnership: true,
    strictExclude: exclude,
    problems: [
      options.strictOwnership === true
        ? `--strict-ownership: ${owed}. Write an oracle file that owns them, or remove the dead code`
        : `strict ownership (Starship.oracle strict in starship.config.ts): ${owed}. Write an oracle file that owns them, remove the dead code, or add the files ${lastResort}`,
    ],
  });
}

type PlannedCheck =
  | { readonly kind: "check"; readonly target: PackageTarget; readonly check: PreparedCheck }
  | { readonly kind: "report"; readonly report: OraclePackageReport };

function ends(report: OraclePackageReport): PlannedCheck {
  return { kind: "report", report };
}

function planCheck(options: RunOracleOptions, target: PackageTarget, out: string): PlannedCheck {
  if (target.problem !== undefined) {
    return ends(emptyReport(target, "refused", 2, { problems: [target.problem] }));
  }
  const oracleFiles = discoverOracleFiles(target.dir);
  if (oracleFiles.length === 0) {
    return ends(withoutOracleFiles(options, target));
  }
  const sources =
    options.sources === undefined
      ? defaultSources(target.dir, oracleFiles)
      : options.sources.map((source) => source.replace(/^\.\//, ""));
  if (sources.length === 0) {
    return ends(
      emptyReport(target, "refused", 2, {
        oracleFiles,
        problems: [
          "no source to mutate: keep production code under src/, declare owns: ['lib/x.ts#fn'] on each oracleProperty, or pass --source",
        ],
      }),
    );
  }
  const problem = prepareOut(out);
  if (problem !== undefined) {
    return ends(emptyReport(target, "error", 3, { oracleFiles, sources, problems: [problem] }));
  }
  writeSchemaMistakes(target.dir, sources);
  const loaded = byOracleLoads(target.dir, sources, oracleFiles);
  const root = workspaceRootOf(target.dir) ?? target.dir;
  return {
    kind: "check",
    target,
    check: {
      name: target.name ?? (relative(root, target.dir) || "."),
      directory: target.dir,
      root,
      out,
      oracleFiles,
      sources,
      args: gapsArgs(options, target, loaded, out),
      allowsSqlite: target.name !== null && options.sqlitePackages?.includes(target.name) === true,
      isSubset: options.sources !== undefined,
    },
  };
}

function answersTo(
  options: RunOracleOptions,
  planned: ReadonlyArray<PlannedCheck>,
  signals: SignalRelay,
): Answers {
  const io = options.io ?? processIo;
  const env = { ...process.env, ...options.env };
  const isExhaustive = options.exhaustive === true;
  const isWhole = options.only === undefined && options.authored === undefined;
  return answerChecks(
    planned.flatMap((plan) => (plan.kind === "check" ? [plan.check] : [])),
    {
      bun: options.bun ?? process.execPath,
      env: oracleEnv(env, options.envPrefix),
      cacheEnv: env,
      signals,
      tell: (line) => {
        io.stderr(`starship oracle: ${line}\n`);
      },
      isExhaustive,
      reusesResults:
        options.cache !== false && !isOn(env["TURBO_FORCE"]) && isWhole && !isExhaustive,
    },
  );
}

function checkPackage(
  options: RunOracleOptions,
  target: PackageTarget,
  { out, oracleFiles, sources }: PreparedCheck,
  { reply, isReused }: Answer,
): OraclePackageReport {
  if (reply.kind === "failed") {
    const problems = [reply.problem];
    return emptyReport(target, "error", 3, { oracleFiles, sources, out, problems });
  }
  const io = options.io ?? processIo;
  const problems: Array<string> = [];
  const replays: Array<string> = [];
  const read = (text: string, write: (text: string) => void): void => {
    for (const line of text.split("\n").slice(0, -1)) {
      const shown = inPackage(line, target.dir);
      if (PROBLEM_LINE.test(line)) {
        problems.push(line);
      }
      if (shown !== line) {
        replays.push(shown.trim());
      }
      if (options.json !== true) {
        write(`${shown}\n`);
      }
    }
  };
  read(reply.stderr, io.stderr);
  read(reply.stdout, io.stdout);
  const shared = {
    oracleFiles,
    sources,
    out,
    gapsExitCode: reply.code,
    reused: isReused,
    partial: options.only !== undefined,
    problems,
    replays,
  };
  if (reply.code !== 0) {
    return emptyReport(target, statusOfExit(reply.code), reply.code, shared);
  }
  const results = readResults(join(out, "results.json"));
  if (Result.isFailure(results)) {
    return emptyReport(target, "error", 3, { ...shared, problems: [...problems, results.failure] });
  }
  return judge(options, target, shared, results.success);
}

function reportOn(
  options: RunOracleOptions,
  target: PackageTarget,
  check: PreparedCheck,
  answer: Answer,
): OraclePackageReport {
  const report = checkPackage(options, target, check, answer);
  if (report.status === "passed" && report.gaps.length === 0) {
    answer.keep();
  }
  return report;
}

function judgedFiles(
  options: RunOracleOptions,
  target: PackageTarget,
  oracleFiles: ReadonlyArray<string>,
): ReadonlyArray<string> {
  if (options.sources === undefined) {
    return oracleFiles;
  }
  const selected = new Set(options.sources.map((source) => source.replace(/^\.\//, "")));
  return oracleFiles.filter((file) => {
    const owned = ownedSources(target.dir, [file]);
    return owned.length === 0 || owned.some((source) => selected.has(source));
  });
}

function judge(
  options: RunOracleOptions,
  target: PackageTarget,
  shared: Partial<OraclePackageReport> & {
    readonly out: string;
    readonly problems: ReadonlyArray<string>;
  },
  results: GapResults,
): OraclePackageReport {
  const partial = options.only !== undefined;
  const oracleFiles = shared.oracleFiles ?? [];
  const declarative = declarativeSetFor(target.dir, shared.sources ?? []);
  const counted = results.results.filter(
    (result) =>
      result.probeGuard !== true &&
      !(result.outcome === "unowned" && inDeclarativeBinding(result, declarative)),
  );
  const strictness = strictnessOf(options, target);
  const ownership = unownedMutants(results, declarative, strictness.exclude);
  const report = {
    ...shared,
    report: join(shared.out, "summary.md"),
    provisional: results.provisional === true,
    mutants: counted.length,
    killed: counted.filter((result) => result.outcome === "killed").length,
    typeErrors: counted.filter((result) => result.outcome === TYPE_ERROR).length,
    strictOwnership: strictness.strict,
    strictExclude: strictness.exclude,
    unowned: ownership.unowned,
    excludedUnowned: ownership.excluded,
    unownedFunctions: ownership.functions,
  };
  if (partial && results.results.length === 0) {
    return emptyReport(target, "refused", 2, {
      ...report,
      problems: [
        ...shared.problems,
        `refused: --only ${options.only ?? ""} matched no mutant of ${shared.sources?.join(", ") ?? "the sources"}`,
        "fix: copy each id from a `gap` line of a full run, such as src/x.ts:M3 as printed",
      ],
    });
  }
  const failures = baselineFailures(results, judgedFiles(options, target, oracleFiles), !partial);
  const gaps = resultGaps(results);
  const problems = [...shared.problems];
  if (gaps.some((gap) => gap.outcome === "setup-error")) {
    problems.push(SETUP_ERROR_HINT);
  }
  problems.push(...undecidedHint(gaps));
  if (report.provisional && failures.length === 0) {
    problems.push("oracle-gaps marked the report provisional: a baseline oracle file failed");
  }
  const strict = strictness.strict && ownership.unowned > 0;
  if (strict) {
    problems.push(
      options.strictOwnership === true
        ? `--strict-ownership: ${ownership.unowned} mutant(s) in functions no oracle owns: ${ownership.functions.join(", ")}. Own each with an owns entry, or remove the dead code`
        : `strict ownership (Starship.oracle strict in starship.config.ts): ${ownership.unowned} mutant(s) in functions no oracle owns: ${ownership.functions.join(", ")}. Own each with an owns entry, remove the dead code, or add its file ${strictness.lastResort}`,
    );
  }
  const failed =
    failures.length > 0 ||
    report.provisional ||
    strict ||
    (gaps.length > 0 && options.allowGaps !== true);
  return {
    ...emptyReport(target, failed ? "failed" : "passed", failed ? 1 : 0, report),
    gaps,
    failures,
    problems,
  };
}

function label(report: OraclePackageReport, cwd: string): string {
  return report.name ?? (relative(cwd, report.package) || ".");
}

export function renderOracleReport(report: OraclePackageReport, cwd: string): string {
  const name = label(report, cwd);
  if (report.status === "skipped") {
    return `- starship oracle ${name}: no *.oracle.test.ts files, nothing to check\n`;
  }
  const lines: Array<string> = [];
  const mark = report.exitCode === 0 ? "✓" : "✗";
  const rejected = report.typeErrors > 0 ? `, ${report.typeErrors} rejected by TypeScript` : "";
  const excluded =
    report.excludedUnowned > 0 ? ` (${report.excludedUnowned} more in excluded files)` : "";
  const totals =
    report.oracleFiles.length === 0
      ? `no *.oracle.test.ts files, ${report.sources.length} production file(s) no oracle owns`
      : `${report.oracleFiles.length} oracle file(s), ${report.mutants} mutant(s), ${report.killed} killed${rejected}, ${report.gaps.length} gap(s), ${report.unowned} unowned${excluded}`;
  if (report.status === "passed" || report.status === "failed") {
    const notes = [
      ...(report.strictOwnership ? ["strict ownership"] : []),
      ...(report.partial ? ["partial run (--only)"] : []),
      ...(report.reused ? ["unchanged since an earlier run"] : []),
      ...(report.gaps.length > 0 && report.exitCode === 0 ? ["gaps allowed (--allow-gaps)"] : []),
    ];
    lines.push(
      `${mark} starship oracle ${name}: ${report.status}, ${totals}${notes.length > 0 ? `; ${notes.join("; ")}` : ""}`,
    );
  } else {
    const exit = report.gapsExitCode === null ? "" : ` (oracle-gaps exit ${report.gapsExitCode})`;
    lines.push(`${mark} starship oracle ${name}: ${report.status}${exit}`);
  }
  for (const failure of report.failures) {
    const where = failure.test.length > 0 ? `${failure.file} > ${failure.test}` : failure.file;
    lines.push(
      `    ${failure.kind}: ${where}${failure.detail.length > 0 ? `: ${failure.detail}` : ""}`,
    );
  }
  for (const gap of report.gaps) {
    const change =
      gap.original === null || gap.replacement === null
        ? ""
        : `: \`${gap.original}\` -> \`${gap.replacement}\``;
    const line = gap.line === null ? "" : ` L${gap.line}`;
    lines.push(`    gap ${gap.outcome} ${gap.id}${line}${change}`);
  }
  if (report.unowned > 0 && report.status === "passed") {
    lines.push(
      `    warning: ${report.unowned} mutant(s) in functions no oracle owns (--strict-ownership fails on them): ${report.unownedFunctions.join(", ")}`,
    );
  }
  for (const problem of report.problems) {
    lines.push(`    ${problem}`);
  }
  if (report.report !== null) {
    lines.push(`    report: ${report.report}`);
  }
  return `${lines.join("\n")}\n`;
}

function uniqueSlug(slug: string, used: Set<string>): string {
  let candidate = slug;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${slug}-${suffix}`;
    suffix++;
  }
  used.add(candidate);
  return candidate;
}

export async function runOracle(options: RunOracleOptions): Promise<OracleRunResult> {
  const io = options.io ?? processIo;
  const cwd = resolve(options.cwd);
  const targets = resolveTargets(options);
  let base = options.out === undefined ? undefined : resolve(cwd, options.out);
  const outRoot = (): string => {
    base ??= mkdtempSync(join(tmpdir(), "starship-oracle-"));
    return base;
  };
  const relay = createRelay(options.signals ?? processSignals);
  const packages: Array<OraclePackageReport> = [];
  const used = new Set<string>();
  try {
    const announceSkips = (options.targets ?? []).length > 0 || targets.length === 1;
    const planned = targets.map((target) =>
      planCheck(options, target, join(outRoot(), uniqueSlug(slugOf(target, cwd), used))),
    );
    const answers = answersTo(options, planned, relay);
    for (const plan of planned) {
      if (relay.received() !== undefined) {
        break;
      }
      const report =
        plan.kind === "report"
          ? plan.report
          : reportOn(options, plan.target, plan.check, await answers.to(plan.check));
      packages.push(report);
      if (options.json !== true && (report.status !== "skipped" || announceSkips)) {
        io.stdout(renderOracleReport(report, cwd));
      }
    }
    if (relay.received() === undefined) {
      await answers.finish();
    }
  } finally {
    relay.dispose();
  }
  const stoppedBy = relay.received();
  const failedCode = packages.find((report) => report.exitCode !== 0)?.exitCode;
  const exitCode = failedCode ?? (stoppedBy === undefined ? 0 : stoppedBy === "SIGINT" ? 130 : 143);
  if (options.json === true) {
    io.stdout(`${JSON.stringify({ exitCode, packages }, null, 2)}\n`);
  } else if (packages.length > 0 && packages.every((report) => report.status === "skipped")) {
    io.stdout("starship oracle: no *.oracle.test.ts files found, nothing to check\n");
  }
  return { exitCode, packages };
}

function flagValue(args: ReadonlyArray<string>, index: number): FlagValue {
  const arg = args[index] ?? "";
  const equals = arg.indexOf("=");
  if (arg.startsWith("--") && equals !== -1) {
    return { flag: arg.slice(0, equals), value: arg.slice(equals + 1), next: index + 1 };
  }
  if (VALUE_FLAGS.has(arg)) {
    return { flag: arg, value: args[index + 1], next: index + 2 };
  }
  return { flag: arg, value: undefined, next: index + 1 };
}

type Collected =
  | {
      readonly kind: "flags";
      readonly targets: Array<string>;
      readonly values: ReadonlyMap<string, string>;
      readonly flags: ReadonlySet<string>;
    }
  | Exclude<ParsedOracleArgs, { readonly kind: "run" }>;

function collectArgs(args: ReadonlyArray<string>): Collected {
  const targets: Array<string> = [];
  const values = new Map<string, string>();
  const flags = new Set<string>();
  let index = 0;
  while (index < args.length) {
    const { flag, value, next } = flagValue(args, index);
    index = next;
    if (flag === "--help" || flag === "-h") {
      return { kind: "help" };
    }
    if (flag === "--docs") {
      return { kind: "docs" };
    }
    if (BOOLEAN_FLAGS.has(flag)) {
      if (value !== undefined) {
        return { kind: "invalid", error: `${flag} takes no value` };
      }
      flags.add(flag);
    } else if (VALUE_FLAGS.has(flag)) {
      if (value === undefined || value.length === 0) {
        return { kind: "invalid", error: `${flag} needs a value` };
      }
      values.set(flag, value);
    } else if (flag.startsWith("-")) {
      return { kind: "invalid", error: `Unknown option: ${flag}` };
    } else {
      targets.push(flag);
    }
  }
  return { kind: "flags", targets, values, flags };
}

function positive(name: string, value: string | undefined): string | undefined {
  return value !== undefined && !/^[1-9]\d*$/.test(value)
    ? `${name} must be a positive whole number, not "${value}"`
    : undefined;
}

export function parseOracleArgs(args: ReadonlyArray<string>): ParsedOracleArgs {
  const collected = collectArgs(args);
  if (collected.kind !== "flags") {
    return collected;
  }
  const { targets, values, flags } = collected;
  const seed = values.get("--seed");
  if (seed !== undefined && !/^-?\d+$/.test(seed)) {
    return { kind: "invalid", error: `--seed must be an integer, not "${seed}"` };
  }
  const contexts = values.get("--contexts");
  const testTimeout = values.get("--test-timeout");
  const count = positive("--contexts", contexts) ?? positive("--test-timeout", testTimeout);
  if (count !== undefined) {
    return { kind: "invalid", error: count };
  }
  const envPrefix = values.get("--env-prefix");
  if (envPrefix !== undefined && !ENV_PREFIX.test(envPrefix)) {
    return {
      kind: "invalid",
      error: `--env-prefix must be an environment variable prefix such as ORACLE, not "${envPrefix}"`,
    };
  }
  const source = values.get("--source");
  const sources = source?.split(",").map((part) => part.trim());
  if (sources?.some((part) => part.length === 0) === true) {
    return {
      kind: "invalid",
      error: `--source names an empty file in "${source ?? ""}": separate the files with single commas, such as --source src/a.ts,src/b.ts`,
    };
  }
  const options: OracleCliOptions = {
    targets,
    json: flags.has("--json"),
    allowGaps: flags.has("--allow-gaps"),
    strictOwnership: flags.has("--strict-ownership"),
    exhaustive: flags.has("--exhaustive"),
    cache: !flags.has("--no-cache"),
  };
  const authored = values.get("--authored");
  if (authored !== undefined) {
    options.authored = authored;
  }
  const only = values.get("--only");
  if (only !== undefined) {
    options.only = only;
  }
  if (seed !== undefined) {
    options.seed = seed;
  }
  if (contexts !== undefined) {
    options.contexts = Number(contexts);
  }
  if (testTimeout !== undefined) {
    options.testTimeout = Number(testTimeout);
  }
  if (envPrefix !== undefined) {
    options.envPrefix = envPrefix;
  }
  if (sources !== undefined) {
    options.sources = sources;
  }
  const out = values.get("--out");
  if (out !== undefined) {
    options.out = out;
  }
  return { kind: "run", options };
}
