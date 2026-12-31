import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { Array, Function, Option, Order, Record, Result, Schema, String } from "effect";
import { matchGlobWithin } from "../core/index.ts";
import type { Answer, Answers, PreparedCheck } from "./answers.ts";
import { answerChecks } from "./answers.ts";
import { declarativeBindings, isDeclarativeModule } from "./declarative.ts";
import { BASELINE_SEEDS } from "./engine/baseline-seeds.ts";
import { tanstackDirectory } from "./engine/engine-files.ts";
import { TYPE_ERROR } from "./engine/type-rejections.ts";
import { isOn } from "./environment.ts";
import { isProductionFile } from "./files.ts";
import { FreeRider, freeRiderGaps, freeRiderProblems } from "./free-riders.ts";
import type { OwnershipAnswer } from "./engine/ownership-answers.ts";
import { askOwnership } from "./ownership-only.ts";
import { ownedSources } from "./owns.ts";
import { discoverOracleFiles, isDirectory, walkPackage } from "./package-files.ts";
import { writeSchemaMistakes } from "./schema-mistakes.ts";
import { baselineSeedCount } from "./runner-args.ts";
import type { OracleSignals, SignalRelay } from "./signals.ts";
import { createRelay, processSignals } from "./signals.ts";
import { byOracleLoads } from "./source-order.ts";
import type { OracleIo } from "./streams.ts";
import { describeError, processIo } from "./streams.ts";
import type { OracleTimings } from "./timings.ts";
import { timingsOf, timingsSection, timingsText, withTimings } from "./timings.ts";

export { declarativeBindings } from "./declarative.ts";
export { ORACLE_USAGE, parseOracleArgs } from "./runner-args.ts";
export type { OracleCliOptions, ParsedOracleArgs } from "./runner-args.ts";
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
  readonly ownershipOnly?: boolean;
  readonly strictPackages?: ReadonlyMap<string, StrictOwnership>;
  readonly sqlitePackages?: ReadonlyArray<string>;
  readonly authored?: string;
  readonly only?: string;
  readonly seed?: string;
  readonly baselineSeeds?: number;
  readonly contexts?: number;
  readonly testTimeout?: number;
  readonly envPrefix?: string;
  readonly sources?: ReadonlyArray<string>;
  readonly out?: string;
  readonly exhaustive?: boolean;
  readonly cache?: boolean;
  readonly timings?: boolean;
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
  readonly reusedFiles?: ReadonlyArray<string>;
  readonly partial: boolean;
  readonly provisional: boolean;
  readonly mutants: number;
  readonly killed: number;
  readonly typeErrors: number;
  readonly ownershipOnly: boolean;
  readonly strictOwnership: boolean;
  readonly strictExclude: ReadonlyArray<string>;
  readonly unowned: number;
  readonly excludedUnowned: number;
  readonly unownedFunctions: ReadonlyArray<string>;
  readonly gaps: ReadonlyArray<OracleGap>;
  readonly failures: ReadonlyArray<OracleFailure>;
  readonly problems: ReadonlyArray<string>;
  readonly replays: ReadonlyArray<string>;
  readonly timings?: OracleTimings | null;
};

export type OracleRunResult = {
  readonly exitCode: number;
  readonly packages: ReadonlyArray<OraclePackageReport>;
};

const DEFAULT_SEED = "1";

const SOURCE_ROOT = "src";

const NON_GAP_OUTCOMES = new Set(["killed", "unowned", TYPE_ERROR]);

const DEFAULT_ENV_PREFIX = "ORACLE";

const MISTAKEN_SEED = "STARSHIP_SEED";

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

const PROBLEM_LINE = /^(?:refused: |fix: |oracle-gaps: error )/;

const REPLAY_LINE = /^(\s*)(replay|Replay|Rerun): (.*)$/;

const BaselineEntry = Schema.Struct({
  file: Schema.String,
  ordinary: Schema.optionalKey(Schema.Boolean),
  failure: Schema.optionalKey(Schema.String),
  laws: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  passed: Schema.optionalKey(Schema.Finite),
  failed: Schema.optionalKey(Schema.Finite),
  skipped: Schema.optionalKey(Schema.Finite),
});

const MutantResult = Schema.Struct({
  id: Schema.String,
  number: Schema.optionalKey(Schema.Finite),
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

const FailedSeed = Schema.Struct({
  file: Schema.String,
  seed: Schema.String,
  replay: Schema.String,
});

const GapResults = Schema.Struct({
  provisional: Schema.optionalKey(Schema.Boolean),
  failedSeeds: FailedSeed.pipe(Schema.Array, Schema.optionalKey),
  baseline: Schema.Array(BaselineEntry),
  results: Schema.Array(MutantResult),
  freeRiders: FreeRider.pipe(Schema.Array, Schema.optionalKey),
  reusedFiles: Schema.String.pipe(Schema.Array, Schema.optionalKey),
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
      Schema.Struct({ packages: Schema.String.pipe(Schema.Array, Schema.optionalKey) }),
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
  return String.replace(/\/+$/, "")(String.replace(/^\.\//, "")(String.trim(pattern)));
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
    if (String.startsWith("!")(pattern)) {
      const negated = normalizePattern(String.slice(1)(pattern));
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
      const rel = String.replaceAll("\\", "/")(file);
      if (
        rel !== "package.json" &&
        !String.split(rel, "/").includes("node_modules") &&
        !Array.some(excludes, (exclude) => exclude.match(dirname(rel)))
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
        String.replaceAll("\\", "/")(relative(rootCanonical, canonicalDir)) ===
        dirname(packageJson);
      located.push({ packageJson, canonicalDir, direct });
    }
  }
  const byCanonical = new Map<string, string>();
  for (const candidate of Array.sort(
    located,
    Order.make<WorkspaceCandidate>((a, b) => {
      const byDirect = Number(b.direct) - Number(a.direct);
      return byDirect < 0
        ? -1
        : byDirect > 0
          ? 1
          : String.localeCompare(b.packageJson)(a.packageJson);
    }),
  )) {
    if (!byCanonical.has(candidate.canonicalDir)) {
      byCanonical.set(candidate.canonicalDir, candidate.packageJson);
    }
  }
  return Array.sort(
    Array.map([...byCanonical.values()], (packageJson) => join(root, dirname(packageJson))),
    Order.make<string>((a, b) => String.localeCompare(b)(a)),
  );
}

export function productionSources(packageDir: string): ReadonlyArray<string> {
  return walkPackage(packageDir, join(packageDir, SOURCE_ROOT), isProductionFile);
}

export const defaultSources: {
  (oracleFiles: ReadonlyArray<string>): (packageDir: string) => ReadonlyArray<string>;
  (packageDir: string, oracleFiles: ReadonlyArray<string>): ReadonlyArray<string>;
} = Function.dual(
  2,
  (packageDir: string, oracleFiles: ReadonlyArray<string>): ReadonlyArray<string> =>
    Array.sort(
      [...new Set([...productionSources(packageDir), ...ownedSources(packageDir, oracleFiles)])],
      Order.make<string>((a, b) => String.localeCompare(b)(a)),
    ),
);

export function oracleDocsDir(): string {
  return join(tanstackDirectory(), "docs");
}

export const oracleEnv: {
  (
    envPrefix?: string,
  ): (
    base: Readonly<Record<string, string | undefined>>,
  ) => Readonly<Record<string, string | undefined>>;
  (
    base: Readonly<Record<string, string | undefined>>,
    envPrefix?: string,
  ): Readonly<Record<string, string | undefined>>;
} = Function.dual(
  (args) => typeof args[0] === "object" && args[0] !== null,
  (
    base: Readonly<Record<string, string | undefined>>,
    envPrefix: string = DEFAULT_ENV_PREFIX,
  ): Readonly<Record<string, string | undefined>> => {
    const prefixes = Array.map(
      [...PASSED_ENV_PREFIXES, DEFAULT_ENV_PREFIX, envPrefix],
      (prefix) => `${prefix}_`,
    );
    return Record.fromEntries(
      Array.filter(
        Record.toEntries(base),
        ([name]) =>
          PASSED_ENV.has(String.toUpperCase(name)) ||
          Array.some(prefixes, (prefix) => String.startsWith(prefix)(name)),
      ),
    );
  },
);

function shellWord(word: string): string {
  return /^[\w./=:@+-]+$/.test(word)
    ? word
    : `'${String.replaceAll("'", globalThis.String.raw`'\''`)(word)}'`;
}

export const inPackage: {
  (packageDir: string): (line: string) => string;
  (line: string, packageDir: string): string;
} = Function.dual(2, (line: string, packageDir: string): string => {
  const [, indent = "", label = "", command] = REPLAY_LINE.exec(line) ?? [];
  return command === undefined
    ? line
    : `${indent}${label}: cd ${shellWord(packageDir)} && ${command}`;
});

const CAMPAIGN_UNIT =
  /^(?:fixed seed -?\d+|random seed|fixed history|constructed history|enumerated history): /;

function unitOf(test: string): string {
  return String.replace(CAMPAIGN_UNIT, "")(String.split(test, " > ").at(-1) ?? test);
}

function failureKind(test: string, detail: string): OracleFailureKind {
  const last = String.split(test, " > ").at(-1) ?? test;
  if (String.startsWith("calibration: ")(last) || String.startsWith("probe ")(last)) {
    return "calibration";
  }
  if (last === "reach" || String.includes("did not enter")(detail)) {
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
  const named = Array.map(tests, (test) => {
    const short = String.startsWith(`${entry.file} > `)(test)
      ? String.slice(entry.file.length + 3)(test)
      : test;
    const prefix = `${short}: `;
    const detail =
      entry.failure !== undefined && String.startsWith(prefix)(entry.failure)
        ? String.slice(prefix.length)(entry.failure)
        : "";
    return { short, detail, kind: failureKind(short, detail) };
  });
  const unreached = new Set(
    Array.map(
      Array.filter(named, (test) => test.kind === "reach"),
      (test) => unitOf(test.short),
    ),
  );
  return Array.map(named, (test) => ({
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

export const baselineFailures: {
  (
    oracleFiles?: ReadonlyArray<string>,
    full?: boolean,
  ): (results: GapResults) => ReadonlyArray<OracleFailure>;
  (
    results: GapResults,
    oracleFiles?: ReadonlyArray<string>,
    full?: boolean,
  ): ReadonlyArray<OracleFailure>;
} = Function.dual(
  (args) => typeof args[0] === "object" && args[0] !== null && !Array.isArray(args[0]),
  (
    results: GapResults,
    oracleFiles: ReadonlyArray<string> = [],
    full: boolean = false,
  ): ReadonlyArray<OracleFailure> => {
    const owned = new Set(oracleFiles);
    const failures = Array.flatMap(results.baseline, (entry) =>
      entryFailures(entry, owned.has(entry.file)),
    );
    if (!full) {
      return failures;
    }
    const ran = new Set(Array.map(results.baseline, (entry) => entry.file));
    const missing = Array.flatMap(oracleFiles, (file): ReadonlyArray<OracleFailure> =>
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
  },
);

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
  const gaps = Array.map(Array.filter(results.results, isGap), (result) => ({
    id: result.id,
    key: result.key ?? result.id,
    outcome: result.outcome,
    source: result.source ?? "",
    line: result.line ?? null,
    original: result.original ?? null,
    replacement: result.replacement ?? null,
  }));
  return [...gaps, ...freeRiderGaps(results.freeRiders ?? [])];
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
  const patterns = Array.filter(
    Array.map(globs, (glob) => normalizePattern(glob)),
    (pattern) => pattern.length > 0,
  );
  const matchers = Array.flatMap(patterns, (pattern) => [
    new Bun.Glob(pattern),
    new Bun.Glob(`${pattern}/**`),
  ]);
  return (source) =>
    Array.some(matchers, (matcher) => matcher.match(source)) ||
    Array.some(patterns, (pattern) => matchGlobWithin(pattern, source));
}

export const unownedMutants: {
  (
    declarative?: ReadonlySet<string>,
    exclude?: ReadonlyArray<string>,
  ): (results: GapResults) => OracleOwnership;
  (
    results: GapResults,
    declarative?: ReadonlySet<string>,
    exclude?: ReadonlyArray<string>,
  ): OracleOwnership;
} = Function.dual(
  (args) => typeof args[0] === "object" && args[0] !== null && "results" in args[0],
  (
    results: GapResults,
    declarative: ReadonlySet<string> = new Set(),
    exclude: ReadonlyArray<string> = [],
  ): OracleOwnership => {
    const excluded = sourceExcluder(exclude);
    const unowned = Array.filter(
      results.results,
      (result) =>
        result.probeGuard !== true &&
        result.outcome === "unowned" &&
        !inDeclarativeBinding(result, declarative) &&
        result.authored !== true,
    );
    const owed = Array.filter(unowned, (result) => !excluded(result.source ?? ""));
    return {
      unowned: owed.length,
      functions: Array.sort(
        [...new Set(Array.map(owed, functionKey))],
        Order.make<string>((a, b) => String.localeCompare(b)(a)),
      ),
      excluded: unowned.length - owed.length,
    };
  },
);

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
      return Array.map(workspace, named);
    }
    return [named(here)];
  }
  return Array.map(targets, (target) => {
    const path = resolve(cwd, target);
    if (isDirectory(path) && readManifest(path) !== undefined) {
      return named(path);
    }
    const match = Option.getOrUndefined(
      Array.findFirst(workspace, (dir) => readManifest(dir)?.name === target),
    );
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
    ownershipOnly: false,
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
    Array.join(sources, ","),
    "--seed",
    options.seed ?? DEFAULT_SEED,
    BASELINE_SEEDS,
    globalThis.String(baselineSeedCount(options)),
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
    args.push("--contexts", globalThis.String(options.contexts));
  }
  if (options.testTimeout !== undefined) {
    args.push("--test-timeout", globalThis.String(options.testTimeout));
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
  const slug = String.replace(/^[+.]+/, "")(String.replaceAll(/[^A-Za-z0-9._-]+/g, "+")(label));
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
  const undecided = Array.filter(gaps, (gap) => UNDECIDED_OUTCOMES.has(gap.outcome));
  if (undecided.length === 0) {
    return [];
  }
  const timeouts = Array.filter(undecided, (gap) => gap.outcome === "timeout").length;
  return [
    `undecided: ${timeouts} timeout and ${undecided.length - timeouts} indeterminate gap(s) that no law judged, also not when each mutant ran once more with nothing else running. Make the tests that reach them faster, or independent of the clock and of random values`,
  ];
}

function withCallTreeGaps(results: GapResults): GapResults {
  return {
    ...results,
    results: Array.map(results.results, (result) => ({ ...result, outcome: outcomeOf(result) })),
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
    ? Array.filter(
        productionSources(target.dir),
        (source) => !excluded(source) && !isDeclarativeSource(target.dir, source),
      )
    : [];
  if (unowned.length === 0) {
    return emptyReport(target, "skipped", 0, { strictOwnership: strict, strictExclude: exclude });
  }
  const owed = `${unowned.length} production file(s) and no *.oracle.test.ts file, so no oracle owns ${Array.join(unowned, ", ")}`;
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

const NO_SOURCES =
  "no source to mutate: keep production code under src/, declare owns: ['lib/x.ts#fn'] on each oracleProperty, or pass --source";

function unownedProblem(
  options: RunOracleOptions,
  { lastResort }: Strictness,
  { unowned, functions }: OracleOwnership,
): string {
  const owed = `${unowned} mutant(s) in functions no oracle owns: ${Array.join(functions, ", ")}. Own each with an owns entry`;
  return options.strictOwnership === true
    ? `--strict-ownership: ${owed}, or remove the dead code`
    : `strict ownership (Starship.oracle strict in starship.config.ts): ${owed}, remove the dead code, or add its file ${lastResort}`;
}

type PlannedReport = { readonly kind: "report"; readonly report: OraclePackageReport };

type PlannedCheck =
  | { readonly kind: "check"; readonly target: PackageTarget; readonly check: PreparedCheck }
  | PlannedReport;

function ends(report: OraclePackageReport): PlannedReport {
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
      : Array.map(options.sources, (source) => String.replace(/^\.\//, "")(source));
  if (sources.length === 0) {
    return ends(
      emptyReport(target, "refused", 2, {
        oracleFiles,
        problems: [NO_SOURCES],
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
    Array.flatMap(planned, (plan) => (plan.kind === "check" ? [plan.check] : [])),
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
    for (const line of String.split(text, "\n").slice(0, -1)) {
      const shown = inPackage(line, target.dir);
      if (PROBLEM_LINE.test(line)) {
        problems.push(line);
      }
      if (shown !== line) {
        replays.push(String.trim(shown));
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
  if (report.gapsExitCode === 0) {
    answer.keepFiles();
  }
  if (report.status === "passed" && report.gaps.length === 0) {
    answer.keep();
  }
  return options.timings === true ? timed(report, check, answer) : report;
}

function timed(
  report: OraclePackageReport,
  { out }: PreparedCheck,
  { reply }: Answer,
): OraclePackageReport {
  const path = join(out, "results.json");
  const results = report.report === null ? undefined : readResults(path);
  if (
    results === undefined ||
    Result.isFailure(results) ||
    reply.kind === "failed" ||
    reply.timings === undefined
  ) {
    return { ...report, timings: null };
  }
  const timings = timingsOf(reply.timings, results.success.results);
  writeFileSync(path, withTimings(readFileSync(path, "utf8"), timings));
  appendFileSync(join(out, "summary.md"), timingsSection(timings));
  return { ...report, timings };
}

function judgedFiles(
  options: RunOracleOptions,
  target: PackageTarget,
  oracleFiles: ReadonlyArray<string>,
): ReadonlyArray<string> {
  if (options.sources === undefined) {
    return oracleFiles;
  }
  const selected = new Set(
    Array.map(options.sources, (source) => String.replace(/^\.\//, "")(source)),
  );
  return Array.filter(oracleFiles, (file) => {
    const owned = ownedSources(target.dir, [file]);
    return owned.length === 0 || Array.some(owned, (source) => selected.has(source));
  });
}

function reuseOf(
  { reusedFiles = [] }: GapResults,
  isReused: boolean | undefined,
): Pick<OraclePackageReport, "reusedFiles"> {
  return reusedFiles.length > 0 && isReused !== true ? { reusedFiles } : {};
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
  const counted = Array.filter(
    results.results,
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
    ...reuseOf(results, shared.reused),
    mutants: counted.length,
    killed: Array.filter(counted, (result) => result.outcome === "killed").length,
    typeErrors: Array.filter(counted, (result) => result.outcome === TYPE_ERROR).length,
    strictOwnership: strictness.strict,
    strictExclude: strictness.exclude,
    unowned: ownership.unowned,
    excludedUnowned: ownership.excluded,
    unownedFunctions: ownership.functions,
  };
  const { failedSeeds = [] } = results;
  if (partial && results.results.length === 0 && failedSeeds.length === 0) {
    return emptyReport(target, "refused", 2, {
      ...report,
      problems: [
        ...shared.problems,
        `refused: --only ${options.only ?? ""} matched no mutant of ${shared.sources === undefined ? "the sources" : Array.join(shared.sources, ", ")}`,
        "fix: copy each id from a `gap` line of a full run, such as src/x.ts:M3 as printed",
      ],
    });
  }
  const failures = baselineFailures(results, judgedFiles(options, target, oracleFiles), !partial);
  const gaps = resultGaps(results);
  const problems = [...shared.problems];
  if (Array.some(gaps, (gap) => gap.outcome === "setup-error")) {
    problems.push(SETUP_ERROR_HINT);
  }
  problems.push(
    ...Array.map(
      failedSeeds,
      ({ file, seed, replay }) =>
        `baseline seed: ${file} passes on seed ${options.seed ?? DEFAULT_SEED} and fails on seed ${seed}, so no mutant was judged. ${inPackage(`Replay: ${replay}`, target.dir)}`,
    ),
    ...undecidedHint(gaps),
    ...freeRiderProblems(results.freeRiders ?? []),
  );
  if (report.provisional && failures.length === 0) {
    problems.push("oracle-gaps marked the report provisional: a baseline oracle file failed");
  }
  const strict = strictness.strict && ownership.unowned > 0;
  if (strict) {
    problems.push(unownedProblem(options, strictness, ownership));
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

const NO_TIMINGS =
  "timings: none, because this result was kept from an earlier run: pass --no-cache to measure it";

function timingLines({ timings, reused }: OraclePackageReport): ReadonlyArray<string> {
  if (timings === undefined || (timings === null && !reused)) {
    return [];
  }
  return timings === null ? [NO_TIMINGS] : timingsText(timings);
}

export const renderOracleReport: {
  (cwd: string): (report: OraclePackageReport) => string;
  (report: OraclePackageReport, cwd: string): string;
} = Function.dual(2, (report: OraclePackageReport, cwd: string): string => {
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
      : report.ownershipOnly
        ? `${report.oracleFiles.length} oracle file(s), ${report.sources.length} source file(s), ${report.unowned} unowned${excluded}`
        : `${report.oracleFiles.length} oracle file(s), ${report.mutants} mutant(s), ${report.killed} killed${rejected}, ${report.gaps.length} gap(s), ${report.unowned} unowned${excluded}`;
  if (report.status === "passed" || report.status === "failed") {
    const notes = [
      ...(report.strictOwnership ? ["strict ownership"] : []),
      ...(report.ownershipOnly ? ["ownership only, no test or mutant ran"] : []),
      ...(report.partial ? ["partial run (--only)"] : []),
      ...(report.reused ? ["unchanged since an earlier run"] : []),
      ...(report.reusedFiles === undefined
        ? []
        : [`${report.reusedFiles.length} oracle file(s) unchanged since an earlier run`]),
      ...(report.gaps.length > 0 && report.exitCode === 0 ? ["gaps allowed (--allow-gaps)"] : []),
    ];
    lines.push(
      `${mark} starship oracle ${name}: ${report.status}, ${totals}${notes.length > 0 ? `; ${Array.join(notes, "; ")}` : ""}`,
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
      `    warning: ${report.unowned} mutant(s) in functions no oracle owns (--strict-ownership fails on them): ${Array.join(report.unownedFunctions, ", ")}`,
    );
  }
  for (const problem of report.problems) {
    lines.push(`    ${problem}`);
  }
  if (report.report !== null) {
    lines.push(`    report: ${report.report}`);
  }
  lines.push(...Array.map(timingLines(report), (line) => (line === "" ? "" : `    ${line}`)));
  return `${Array.join(lines, "\n")}\n`;
});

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

type AskedPackage = {
  readonly kind: "ask";
  readonly target: PackageTarget;
  readonly oracleFiles: ReadonlyArray<string>;
  readonly sources: ReadonlyArray<string>;
};

type PlannedOwnership = AskedPackage | PlannedReport;

function planOwnership(options: RunOracleOptions, target: PackageTarget): PlannedOwnership {
  if (target.problem !== undefined) {
    return ends(emptyReport(target, "refused", 2, { problems: [target.problem] }));
  }
  if (!strictnessOf(options, target).strict) {
    return ends(emptyReport(target, "skipped", 0));
  }
  const oracleFiles = discoverOracleFiles(target.dir);
  if (oracleFiles.length === 0) {
    return ends(withoutOracleFiles(options, target));
  }
  const sources = defaultSources(target.dir, oracleFiles);
  if (sources.length === 0) {
    return ends(emptyReport(target, "refused", 2, { oracleFiles, problems: [NO_SOURCES] }));
  }
  writeSchemaMistakes(target.dir, sources);
  return { kind: "ask", target, oracleFiles, sources };
}

function ownershipReport(
  options: RunOracleOptions,
  { target, oracleFiles, sources }: AskedPackage,
  answer: OwnershipAnswer,
): OraclePackageReport {
  const strictness = strictnessOf(options, target);
  const shared = {
    oracleFiles,
    sources,
    strictOwnership: true,
    strictExclude: strictness.exclude,
  };
  switch (answer.kind) {
    case "refused":
      return emptyReport(target, "refused", 2, {
        ...shared,
        problems: [`refused: ${answer.cause}`, `fix: ${answer.fix}`],
      });
    case "failed":
      return emptyReport(target, "error", 3, { ...shared, problems: [answer.error] });
    case "found": {
      const ownership = unownedMutants(
        { baseline: [], results: answer.unowned },
        declarativeSetFor(target.dir, sources),
        strictness.exclude,
      );
      const failed = ownership.unowned > 0;
      return emptyReport(target, failed ? "failed" : "passed", failed ? 1 : 0, {
        ...shared,
        unowned: ownership.unowned,
        excludedUnowned: ownership.excluded,
        unownedFunctions: ownership.functions,
        problems: failed ? [unownedProblem(options, strictness, ownership)] : [],
      });
    }
  }
}

async function ownershipReports(
  options: RunOracleOptions,
  targets: ReadonlyArray<PackageTarget>,
  signals: SignalRelay,
): Promise<ReadonlyArray<OraclePackageReport>> {
  const planned = Array.map(targets, (target) => planOwnership(options, target));
  const asked = Array.flatMap(planned, (plan) => (plan.kind === "ask" ? [plan] : []));
  const answers = await askOwnership(
    Array.map(asked, ({ target, oracleFiles, sources }) => ({
      directory: target.dir,
      oracleFiles,
      sources,
    })),
    { bun: options.bun ?? process.execPath, cwd: resolve(options.cwd), signals },
  );
  if (signals.received() !== undefined) {
    return [];
  }
  const answered = new Map(
    Array.flatMap(asked, (plan, index) => {
      const answer = answers[index];
      return answer === undefined ? [] : [[plan.target, ownershipReport(options, plan, answer)]];
    }),
  );
  return Array.map(
    Array.flatMap(planned, (plan) => {
      if (plan.kind === "report") {
        return [plan.report];
      }
      const report = answered.get(plan.target);
      return report === undefined ? [] : [report];
    }),
    (report) => ({ ...report, ownershipOnly: true }),
  );
}

function nothingChecked({ ownershipOnly }: RunOracleOptions): string {
  return ownershipOnly === true
    ? "starship oracle: no package has strict ownership, nothing to check\n"
    : "starship oracle: no *.oracle.test.ts files found, nothing to check\n";
}

function ignoredSeed({ env, envPrefix, ownershipOnly }: RunOracleOptions): string | undefined {
  const seedVariable = `${envPrefix ?? DEFAULT_ENV_PREFIX}_SEED`;
  const value = { ...process.env, ...env }[MISTAKEN_SEED] ?? "";
  return value === "" || ownershipOnly === true || seedVariable === MISTAKEN_SEED
    ? undefined
    : `starship oracle: ${MISTAKEN_SEED} is ignored: pass --seed <n> to starship oracle, or set ${seedVariable}=<n> for a direct bun test run\n`;
}

export async function runOracle(options: RunOracleOptions): Promise<OracleRunResult> {
  const io = options.io ?? processIo;
  const cwd = resolve(options.cwd);
  const warning = ignoredSeed(options);
  if (warning !== undefined) {
    io.stderr(warning);
  }
  const targets = resolveTargets(options);
  let base = options.out === undefined ? undefined : resolve(cwd, options.out);
  const outRoot = (): string => {
    base ??= mkdtempSync(join(tmpdir(), "starship-oracle-"));
    return base;
  };
  const relay = createRelay(options.signals ?? processSignals);
  const packages: Array<OraclePackageReport> = [];
  const used = new Set<string>();
  const add = (report: OraclePackageReport, isAnnounced: boolean): void => {
    packages.push(report);
    if (options.json !== true && (report.status !== "skipped" || isAnnounced)) {
      io.stdout(renderOracleReport(report, cwd));
    }
  };
  const checkOwnership = async (): Promise<void> => {
    for (const report of await ownershipReports(options, targets, relay)) {
      add(report, false);
    }
  };
  const checkMutants = async (): Promise<void> => {
    const announceSkips = (options.targets ?? []).length > 0 || targets.length === 1;
    const planned = Array.map(targets, (target) =>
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
      add(report, announceSkips);
    }
    if (relay.received() === undefined) {
      await answers.finish();
    }
  };
  try {
    await (options.ownershipOnly === true ? checkOwnership() : checkMutants());
  } finally {
    relay.dispose();
  }
  const stoppedBy = relay.received();
  const failedCode = Option.getOrUndefined(
    Array.findFirst(packages, (report) => report.exitCode !== 0),
  )?.exitCode;
  const exitCode = failedCode ?? (stoppedBy === undefined ? 0 : stoppedBy === "SIGINT" ? 130 : 143);
  if (options.json === true) {
    io.stdout(
      `${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))({ exitCode, packages }))}\n`,
    );
  } else if (
    packages.length > 0 &&
    Array.every(packages, (report) => report.status === "skipped")
  ) {
    io.stdout(nothingChecked(options));
  }
  return { exitCode, packages };
}
