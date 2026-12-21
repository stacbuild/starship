import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Option, Result, Schema } from "effect";
import { parseSync } from "oxc-parser";
import type { AstNode } from "./ast.ts";
import {
  isAstNode,
  keyName,
  list,
  memberName,
  programStatements,
  stringValue,
  unwrap,
} from "./ast.ts";
import { isProductionFile } from "./files.ts";
import { ownedSources } from "./owns.ts";
import { discoverOracleFiles, isDirectory, walkPackage } from "./package-files.ts";
import { missingOraclePeers, oraclePeersProblem } from "./peers.ts";
import { createOracleVitestConfig, exactIncludes, renderOracleVitestConfig } from "./vitest.ts";

export { discoverOracleFiles } from "./package-files.ts";

export type OracleIo = {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
};

export type OracleSignal = "SIGINT" | "SIGTERM";

export type OracleSignals = {
  readonly on: (signal: OracleSignal, listener: () => void) => void;
  readonly off: (signal: OracleSignal, listener: () => void) => void;
};

export type StrictOwnership = {
  readonly exclude: ReadonlyArray<string>;
};

export type RunOracleOptions = {
  readonly cwd: string;
  readonly targets?: ReadonlyArray<string>;
  readonly daemon?: boolean;
  readonly stopDaemon?: boolean;
  readonly json?: boolean;
  readonly allowGaps?: boolean;
  readonly strictOwnership?: boolean;
  readonly strictPackages?: ReadonlyMap<string, StrictOwnership>;
  readonly authored?: string;
  readonly only?: string;
  readonly seed?: string;
  readonly contexts?: number;
  readonly testTimeout?: number;
  readonly envPrefix?: string;
  readonly sources?: ReadonlyArray<string>;
  readonly config?: string;
  readonly out?: string;
  readonly node?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly io?: OracleIo;
  readonly signals?: OracleSignals;
  readonly peerInstalled?: (name: string) => boolean;
  readonly requirePeers?: boolean;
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

export type OraclePackageStatus =
  "passed" | "failed" | "skipped" | "refused" | "error" | "stopped" | "daemon-stopped";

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
  readonly partial: boolean;
  readonly provisional: boolean;
  readonly mutants: number;
  readonly killed: number;
  readonly schemaSetupErrors: number;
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
  daemon: boolean;
  stopDaemon: boolean;
  json: boolean;
  allowGaps: boolean;
  strictOwnership: boolean;
  authored?: string;
  only?: string;
  seed?: string;
  contexts?: number;
  testTimeout?: number;
  envPrefix?: string;
  sources?: Array<string>;
  config?: string;
  out?: string;
};

export type OracleGapsEnv = {
  readonly [name: string]: string | undefined;
  readonly NODE_OPTIONS: string;
  readonly STARSHIP_ORACLE_NODE_MODULES: string;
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
  "Runs every *.oracle.test.ts file of each package through oracle-gaps (the gap check of",
  "@tanstack/oracles) and fails on a failing, skipped, or unloaded baseline oracle file,",
  "calibration, or declared state, and on any gap. Without a package it checks the package",
  "that holds the working directory, or every workspace package from the workspace root.",
  "",
  "`starship oracle lock` writes every law into the Starship.oracle({ lock }) file, which",
  "`starship check` compares with the oracle files. Run it only with explicit user approval.",
  "",
  "Options:",
  "  --allow-gaps          Report gaps without failing (exploration only)",
  "  --strict-ownership    Also fail on any mutant in a function no oracle owns, in every",
  "                        package (Starship.oracle({ strict }) turns it on per package)",
  "  --daemon              Reuse a warm oracle-gaps daemon (local loops; CI runs cold)",
  "  --stop-daemon         Stop each package's warm oracle-gaps daemon, then exit",
  "  --json                Print one JSON report instead of the oracle-gaps stream",
  "  --authored <dir>      Authored mutants (oracle-gaps --mutants)",
  "  --only <id,id>        Run only these mutants (a partial run)",
  "  --seed <n>            Campaign seed (default 1)",
  "  --contexts <n>        Warm Vitest contexts per check",
  "  --test-timeout <ms>   Vitest's per-test limit for the baseline and every mutant",
  "  --env-prefix <name>   Prefix of the replay variables, as configureOracles sets it (default ORACLE)",
  "  --source <a,b>        Sources to mutate, relative to the package (default: every production",
  "                        file under src/ and every file an owns entry names)",
  "  --config <file>       Vitest config, relative to the package (default: generated)",
  "  --out <dir>           Directory for the oracle-gaps reports",
  "  --docs                Print the directory of the @tanstack/oracles reference docs",
].join("\n");

export const GENERATED_CONFIG = "node_modules/.starship-oracle/vitest.config.mjs";

export const TOOLCHAIN_MODULES = "node_modules/.starship-oracle/modules";

const DEFAULT_SEED = "1";

const HOOK = fileURLToPath(import.meta.resolve("@stacbuild/starship/oracle/node-path-hook"));

const SOURCE_ROOT = "src";

const NON_GAP_OUTCOMES = new Set(["killed", "unowned"]);

export const SETUP_ERROR_HINT =
  "hint: a setup-error gap means an oracle file failed to load with the mutant in place. An oracle file that imports an owned module-level Schema at its top crashes on load when the mutant changes that Schema: load the module with `await import(...)` inside the driver instead.";

const VALUE_FLAGS = new Set([
  "--authored",
  "--only",
  "--seed",
  "--contexts",
  "--test-timeout",
  "--env-prefix",
  "--source",
  "--config",
  "--out",
]);

const BOOLEAN_FLAGS = new Set([
  "--allow-gaps",
  "--strict-ownership",
  "--daemon",
  "--stop-daemon",
  "--json",
]);

const SIGNALS: ReadonlyArray<OracleSignal> = ["SIGINT", "SIGTERM"];

const ESCAPE = String.fromCharCode(27);

const BENIGN_CONFIG_WARNING =
  /^\.oracle-gaps-\d+\/vitest-\d+\.config\.[cm]?ts \(\d+:\d+\) \[UNRESOLVED_IMPORT\] Could not resolve 'vitest\/config'/;

const STREAM_LINE = /^(?:oracle-gaps: |refused: |fix: )/;

const REPLAY_LINE = /^(\s*)(replay|Replay|Rerun): (.*)$/;

const VITEST_RUN = /(^|\s)vitest run(?=\s|$)/;

const ORACLE_REPLAY = /(^|\s)(?:(?:pnpm exec|yarn run|npx --no --) )?oracle-replay(?=\s|$)/;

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
  line: Schema.optionalKey(Schema.Finite),
  original: Schema.optionalKey(Schema.String),
  replacement: Schema.optionalKey(Schema.String),
  outcome: Schema.String,
  authored: Schema.optionalKey(Schema.Boolean),
  probeGuard: Schema.optionalKey(Schema.Boolean),
});

const GapResults = Schema.Struct({
  provisional: Schema.optionalKey(Schema.Boolean),
  baseline: Schema.Array(BaselineEntry),
  results: Schema.Array(MutantResult),
});

export type GapResults = typeof GapResults.Type;

const PackageManifest = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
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

const processIo: OracleIo = {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
};

const processSignals: OracleSignals = {
  on: (signal, listener) => {
    process.on(signal, listener);
  },
  off: (signal, listener) => {
    process.off(signal, listener);
  },
};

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

function installContainer(name: string): string {
  const manifest = realpathSync(Bun.resolveSync(`${name}/package.json`, import.meta.dir));
  return dirname(dirname(manifest));
}

function oraclesBinary(name: "oracle-gaps" | "oracle-replay"): string {
  const manifest = Bun.resolveSync("@tanstack/oracles/package.json", import.meta.dir);
  return join(dirname(manifest), name, "index.mjs");
}

function gapsBinary(): string {
  return oraclesBinary("oracle-gaps");
}

function vitestBinary(): string {
  const manifest = realpathSync(Bun.resolveSync("vitest/package.json", import.meta.dir));
  return join(dirname(manifest), "vitest.mjs");
}

export function oracleDocsDir(): string {
  return join(dirname(gapsBinary()), "..", "docs");
}

export function oracleNodeModules(): ReadonlyArray<string> {
  return [...new Set([installContainer("vitest"), installContainer("esbuild")])];
}

function packageDirOf(name: string): string {
  return dirname(realpathSync(Bun.resolveSync(`${name}/package.json`, import.meta.dir)));
}

export function toolchainPackages(): ReadonlyMap<string, string> {
  const vitest = packageDirOf("vitest");
  const vite =
    canonicalPath(join(vitest, "node_modules", "vite")) ??
    canonicalPath(join(dirname(vitest), "vite")) ??
    packageDirOf("vite");
  return new Map([
    ["vitest", vitest],
    ["vite", vite],
    ["esbuild", packageDirOf("esbuild")],
  ]);
}

function link(target: string, path: string): void {
  if (canonicalPath(path) === target) {
    return;
  }
  rmSync(path, { force: true });
  try {
    symlinkSync(target, path, "dir");
  } catch (error) {
    if (canonicalPath(path) !== target) {
      throw error;
    }
  }
}

export function linkToolchain(packageDir: string): Result.Result<string, string> {
  const dir = join(packageDir, TOOLCHAIN_MODULES);
  try {
    mkdirSync(dir, { recursive: true });
    for (const [name, target] of toolchainPackages()) {
      link(target, join(dir, name));
    }
    return Result.succeed(dir);
  } catch (error) {
    return Result.fail(`cannot link the oracle toolchain into ${dir}: ${describeError(error)}`);
  }
}

function joinedList(first: ReadonlyArray<string>, rest: string | undefined): string {
  return [...first, ...(rest ?? "").split(delimiter)]
    .filter((part) => part.length > 0)
    .join(delimiter);
}

export function oracleGapsEnv(
  base: Readonly<Record<string, string | undefined>>,
  toolchain?: string,
): OracleGapsEnv {
  const modules = oracleNodeModules();
  const hook = `--import=${pathToFileURL(HOOK).href}`;
  const nodeOptions = base.NODE_OPTIONS ?? "";
  const env = {
    ...base,
    STARSHIP_ORACLE_NODE_MODULES: modules.join(delimiter),
    NODE_OPTIONS: nodeOptions.includes(hook) ? nodeOptions : `${nodeOptions} ${hook}`.trim(),
  } satisfies OracleGapsEnv;
  return toolchain === undefined
    ? env
    : { ...env, NODE_PATH: joinedList([toolchain], base.NODE_PATH) };
}

function shellWord(word: string): string {
  return /^[\w./=:@+-]+$/.test(word) ? word : `'${word.replaceAll("'", String.raw`'\''`)}'`;
}

export function createReplayRewriter(
  packageDir: string,
  config: string,
  node: string,
  env: OracleGapsEnv,
): (line: string) => string | undefined {
  const prefix = [
    `STARSHIP_ORACLE_NODE_MODULES=${shellWord(env.STARSHIP_ORACLE_NODE_MODULES)}`,
    `NODE_OPTIONS=${shellWord(env.NODE_OPTIONS)}`,
    shellWord(node),
  ].join(" ");
  const vitest = `${prefix} ${shellWord(vitestBinary())} run`;
  const replay = `${prefix} ${shellWord(oraclesBinary("oracle-replay"))}`;
  const configured = (command: string, launcher: string): string =>
    /(?:^|\s)--config(?:\s|=)/.test(command)
      ? launcher
      : `${launcher} --config ${shellWord(config)}`;
  return (line) => {
    const match = REPLAY_LINE.exec(stripAnsi(line));
    const command = match?.[3];
    if (match === null || command === undefined) {
      return undefined;
    }
    let rewritten: string;
    if (VITEST_RUN.test(command)) {
      const launcher = configured(command, vitest);
      rewritten = command.replace(VITEST_RUN, (_whole, space: string) => `${space}${launcher}`);
    } else if (ORACLE_REPLAY.test(command)) {
      const rooted = /(?:^|\s)--root(?:\s|=)/.test(command) ? "" : " --root .";
      const launcher = `${configured(command, replay)}${rooted}`;
      rewritten = command.replace(ORACLE_REPLAY, (_whole, space: string) => `${space}${launcher}`);
    } else {
      return undefined;
    }
    return `${match[1] ?? ""}${match[2] ?? "replay"}: cd ${shellWord(packageDir)} && ${rewritten}`;
  };
}

function stripAnsi(line: string): string {
  let result = "";
  let index = 0;
  while (index < line.length) {
    if (line[index] === ESCAPE && line[index + 1] === "[") {
      index += 2;
      while (index < line.length && !/[A-Za-z]/.test(line[index] ?? "")) {
        index++;
      }
      index++;
      continue;
    }
    result += line[index] ?? "";
    index++;
  }
  return result;
}

export function createWarningFilter(): (line: string) => boolean {
  let skipping = false;
  return (line) => {
    const plain = stripAnsi(line);
    if (skipping) {
      if (plain.trim().length === 0) {
        skipping = false;
        return false;
      }
      if (!STREAM_LINE.test(plain)) {
        return false;
      }
      skipping = false;
    }
    if (BENIGN_CONFIG_WARNING.test(plain)) {
      skipping = true;
      return false;
    }
    return true;
  };
}

async function pumpLines(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
): Promise<void> {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of stream) {
    pending += decoder.decode(chunk, { stream: true });
    let newline = pending.indexOf("\n");
    while (newline !== -1) {
      onLine(pending.slice(0, newline));
      pending = pending.slice(newline + 1);
      newline = pending.indexOf("\n");
    }
  }
  pending += decoder.decode();
  if (pending.length > 0) {
    onLine(pending);
  }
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
              "oracle-gaps read it as an ordinary test file: it has no oracleProperty call or owns list it can read, so none of its laws judges a mutant",
          },
        ]
      : [];
  }
  if ((entry.failed ?? 0) > 0 || entry.failure !== undefined) {
    return lawFailures(entry);
  }
  if (!owned || (entry.passed ?? 0) > 0) {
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
            detail:
              "oracle-gaps never ran this oracle file: the Vitest config's include leaves it out, so none of its laws judges a mutant",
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

function isSchemaSetupError(result: MutantResult, declarative: ReadonlySet<string>): boolean {
  return (
    result.probeGuard !== true &&
    result.outcome === "setup-error" &&
    inDeclarativeBinding(result, declarative)
  );
}

function schemaSetupErrors(
  results: GapResults,
  declarative: ReadonlySet<string> = new Set(),
): number {
  return results.results.filter((result) => isSchemaSetupError(result, declarative)).length;
}

export function resultGaps(
  results: GapResults,
  declarative: ReadonlySet<string> = new Set(),
): ReadonlyArray<OracleGap> {
  return results.results
    .filter((result) => isGap(result) && !isSchemaSetupError(result, declarative))
    .map((result) => ({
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

function importedEffectModule(program: AstNode, module: string): ReadonlySet<string> {
  const names = new Set<string>();
  const subpath = `effect/${module}`;
  for (const statement of programStatements(program)) {
    if (statement.type !== "ImportDeclaration") {
      continue;
    }
    const source = stringValue(statement.source);
    if (source !== "effect" && source !== subpath) {
      continue;
    }
    for (const specifier of statement.specifiers ?? []) {
      const local = specifier?.local?.name;
      if (
        local !== undefined &&
        ((specifier?.type === "ImportSpecifier" && keyName(specifier.imported) === module) ||
          (specifier?.type === "ImportNamespaceSpecifier" && source === subpath))
      ) {
        names.add(local);
      }
    }
  }
  return names;
}

function importedValueNames(program: AstNode): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of programStatements(program)) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") {
      continue;
    }
    for (const specifier of statement.specifiers ?? []) {
      const local = specifier?.local?.name;
      if (local !== undefined && specifier?.importKind !== "type") {
        names.add(local);
      }
    }
  }
  return names;
}

const HTTP_API_MODULES = new Set([
  "HttpApi",
  "HttpApiEndpoint",
  "HttpApiGroup",
  "HttpApiMiddleware",
  "HttpApiSchema",
  "HttpApiSecurity",
]);

function importedEffectHttpApi(program: AstNode) {
  const names = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of programStatements(program)) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") {
      continue;
    }
    if (stringValue(statement.source) !== "effect/http-api") {
      continue;
    }
    for (const specifier of statement.specifiers ?? []) {
      if (specifier === null || specifier === undefined) {
        continue;
      }
      const local = specifier.local?.name;
      if (local === undefined || specifier.importKind === "type") {
        continue;
      }
      if (
        specifier.type === "ImportSpecifier" &&
        HTTP_API_MODULES.has(keyName(specifier.imported) ?? "")
      ) {
        names.add(local);
      } else if (specifier.type === "ImportNamespaceSpecifier") {
        namespaces.add(local);
      }
    }
  }
  return { names, namespaces };
}

type DeclarativeScope = {
  readonly schemaNames: ReadonlySet<string>;
  readonly contextNames: ReadonlySet<string>;
  readonly errorReporterNames: ReadonlySet<string>;
  readonly httpApiNames: ReadonlySet<string>;
  readonly httpApiNamespaces: ReadonlySet<string>;
  readonly imported: ReadonlySet<string>;
  readonly declared: ReadonlySet<string>;
  readonly localValues: ReadonlySet<string>;
};

const SCHEMA_METHODS = new Set(["pipe", "check", "annotate"]);

function memberRoot(node: AstNode | null | undefined): AstNode | undefined {
  let current = unwrap(node);
  while (current?.type === "MemberExpression") {
    current = unwrap(current.object);
  }
  return current;
}

function isHttpApiNamespaceMember(
  node: AstNode | null | undefined,
  scope: DeclarativeScope,
): boolean {
  let current = unwrap(node);
  while (current?.type === "MemberExpression") {
    const object = unwrap(current.object);
    if (object?.type === "Identifier") {
      return (
        scope.httpApiNamespaces.has(object.name ?? "") &&
        HTTP_API_MODULES.has(memberName(current) ?? "")
      );
    }
    current = object;
  }
  return false;
}

function isHttpApiCallee(node: AstNode | null | undefined, scope: DeclarativeScope): boolean {
  const inner = unwrap(node);
  if (inner?.type === "CallExpression") {
    return isHttpApiCallee(inner.callee, scope);
  }
  if (isHttpApiNamespaceMember(inner, scope)) {
    return true;
  }
  const root = memberRoot(inner);
  if (root?.type === "Identifier" && scope.httpApiNames.has(root.name ?? "")) {
    return true;
  }
  return inner?.type === "MemberExpression" && isHttpApiCallee(inner.object, scope);
}

function isSchemaCallee(
  node: AstNode | null | undefined,
  scope: DeclarativeScope,
  inSchemaCall: boolean,
  inHttpApiCall: boolean,
): boolean {
  const inner = unwrap(node);
  if (inner?.type === "CallExpression") {
    return isDeclarativeNode(inner, scope, inSchemaCall, inHttpApiCall);
  }
  if (isHttpApiNamespaceMember(inner, scope)) {
    return true;
  }
  const root = memberRoot(inner);
  if (
    root?.type === "Identifier" &&
    (scope.schemaNames.has(root.name ?? "") || scope.httpApiNames.has(root.name ?? ""))
  ) {
    return true;
  }
  if (inner?.type !== "MemberExpression") {
    return false;
  }
  return (
    (root?.type === "CallExpression" || SCHEMA_METHODS.has(keyName(inner.property) ?? "")) &&
    isDeclarativeNode(inner.object, scope, inSchemaCall, inHttpApiCall)
  );
}

function isDeclarativeNode(
  node: AstNode | null | undefined,
  scope: DeclarativeScope,
  inSchemaCall: boolean,
  inHttpApiCall = false,
): boolean {
  const inner = unwrap(node);
  if (inner === undefined) {
    return false;
  }
  const declarative = (child: AstNode | null | undefined): boolean =>
    isDeclarativeNode(child, scope, inSchemaCall, inHttpApiCall);
  switch (inner.type) {
    case "Literal":
      return true;
    case "Identifier":
      return (
        inner.name !== undefined &&
        (scope.schemaNames.has(inner.name) ||
          scope.httpApiNames.has(inner.name) ||
          scope.declared.has(inner.name) ||
          (inSchemaCall && scope.imported.has(inner.name)) ||
          (inHttpApiCall && scope.localValues.has(inner.name)))
      );
    case "TemplateLiteral":
      return (inner.expressions ?? []).every(declarative);
    case "UnaryExpression":
      return (
        (inner.operator === "-" || inner.operator === "+" || inner.operator === "!") &&
        declarative(inner.argument)
      );
    case "MemberExpression":
      return isHttpApiNamespaceMember(inner, scope) || declarative(inner.object);
    case "ArrayExpression":
      return (inner.elements ?? []).every((element) => element === null || declarative(element));
    case "SpreadElement":
      return declarative(inner.argument);
    case "ObjectExpression":
      return (inner.properties ?? []).every((prop) => {
        if (prop === null) {
          return false;
        }
        if (prop.type === "SpreadElement") {
          return declarative(prop.argument);
        }
        return (
          prop.type === "Property" &&
          prop.method !== true &&
          prop.kind === "init" &&
          declarative(typeof prop.value === "object" ? prop.value : undefined)
        );
      });
    case "CallExpression": {
      const nextHttpApi = isHttpApiCallee(inner.callee, scope);
      return (
        isSchemaCallee(inner.callee, scope, inSchemaCall, nextHttpApi) &&
        (inner.arguments ?? []).every((arg) => isDeclarativeNode(arg, scope, true, nextHttpApi))
      );
    }
    default:
      return false;
  }
}

function isAbstractPort(superClass: AstNode | null | undefined, scope: DeclarativeScope): boolean {
  const named = unwrap(superClass);
  const factory = named?.type === "CallExpression" ? unwrap(named.callee) : undefined;
  const service = factory?.type === "CallExpression" ? unwrap(factory.callee) : undefined;
  const context = service?.type === "MemberExpression" ? unwrap(service.object) : undefined;
  const id = named?.arguments ?? [];
  return (
    factory?.arguments?.length === 0 &&
    memberName(service) === "Service" &&
    context?.type === "Identifier" &&
    scope.contextNames.has(context.name ?? "") &&
    id.length === 1 &&
    stringValue(id[0]) !== undefined
  );
}

function isErrorReporterIgnoreMember(member: AstNode, scope: DeclarativeScope): boolean {
  if (member.type !== "PropertyDefinition" || member.static === true || member.computed !== true) {
    return false;
  }
  const key = unwrap(member.key);
  const object = key?.type === "MemberExpression" ? unwrap(key.object) : undefined;
  const value = unwrap(isAstNode(member.value) ? member.value : undefined);
  return (
    object?.type === "Identifier" &&
    scope.errorReporterNames.has(object.name ?? "") &&
    memberName(key) === "ignore" &&
    value?.type === "Literal" &&
    typeof value.value === "boolean"
  );
}

function isDeclarativeClass(node: AstNode, scope: DeclarativeScope): boolean {
  const members = isAstNode(node.body) ? list(node.body.body) : [];
  return (
    node.type === "ClassDeclaration" &&
    ((isDeclarativeNode(node.superClass, scope, false) &&
      members.every((member) => isErrorReporterIgnoreMember(member, scope))) ||
      (members.length === 0 && isAbstractPort(node.superClass, scope)))
  );
}

function isFunctionValue(node: AstNode | null | undefined): boolean {
  const inner = unwrap(node);
  return inner?.type === "ArrowFunctionExpression" || inner?.type === "FunctionExpression";
}

export function declarativeBindings(filePath: string, code: string): ReadonlySet<string> {
  const parsed = parseSync(filePath, code);
  if (parsed.errors.length > 0 || !isAstNode(parsed.program)) {
    return new Set();
  }
  const program = parsed.program;
  const declared = new Set<string>();
  const localValues = new Set<string>();
  const httpApi = importedEffectHttpApi(program);
  const scope: DeclarativeScope = {
    schemaNames: importedEffectModule(program, "Schema"),
    contextNames: importedEffectModule(program, "Context"),
    errorReporterNames: importedEffectModule(program, "ErrorReporter"),
    httpApiNames: httpApi.names,
    httpApiNamespaces: httpApi.namespaces,
    imported: importedValueNames(program),
    declared,
    localValues,
  };
  let allTopLevelDeclarative = true;
  for (const raw of programStatements(program)) {
    const statement =
      raw.type === "ExportNamedDeclaration" &&
      raw.declaration !== null &&
      raw.declaration !== undefined
        ? raw.declaration
        : raw;
    if (
      statement.type === "ImportDeclaration" ||
      statement.type === "ExportAllDeclaration" ||
      statement.type === "ExportNamedDeclaration" ||
      statement.type === "TSTypeAliasDeclaration" ||
      statement.type === "TSInterfaceDeclaration"
    ) {
      continue;
    }
    if (statement.type === "FunctionDeclaration" || statement.type === "TSDeclareFunction") {
      continue;
    }
    if (statement.type === "VariableDeclaration") {
      for (const declarator of statement.declarations ?? []) {
        const name = declarator.id?.type === "Identifier" ? declarator.id.name : undefined;
        if (name !== undefined && !isFunctionValue(declarator.init)) {
          localValues.add(name);
        }
        if (name !== undefined && isDeclarativeNode(declarator.init, scope, false)) {
          declared.add(name);
        } else if (name === undefined || !isFunctionValue(declarator.init)) {
          allTopLevelDeclarative = false;
        }
      }
      continue;
    }
    if (statement.type === "ClassDeclaration") {
      const name = statement.id?.type === "Identifier" ? statement.id.name : undefined;
      if (name !== undefined) {
        localValues.add(name);
      }
      if (name !== undefined && isDeclarativeClass(statement, scope)) {
        declared.add(name);
      } else {
        allTopLevelDeclarative = false;
      }
      continue;
    }
    allTopLevelDeclarative = false;
  }
  if (allTopLevelDeclarative) {
    declared.add("<module>");
  }
  return declared;
}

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
    for (const name of declarativeBindings(source, readFileSync(full, "utf8"))) {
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
};

function strictnessOf(options: RunOracleOptions, target: PackageTarget): Strictness {
  const configured = target.name === null ? undefined : options.strictPackages?.get(target.name);
  return {
    strict: options.strictOwnership === true || configured !== undefined,
    exclude: configured?.exclude ?? [],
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
    partial: false,
    provisional: false,
    mutants: 0,
    killed: 0,
    schemaSetupErrors: 0,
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
  config: string,
  out: string,
): ReadonlyArray<string> {
  const args = [
    gapsBinary(),
    "--package",
    target.dir,
    "--source",
    sources.join(","),
    "--seed",
    options.seed ?? DEFAULT_SEED,
    "--config",
    config,
    "--out",
    out,
  ];
  if (options.daemon === true) {
    args.push("--daemon");
  }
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

function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type SignalRelay = {
  readonly received: () => OracleSignal | undefined;
  readonly track: (child: { kill(signal: OracleSignal): void }) => () => void;
};

type Spawned = {
  readonly code: number | undefined;
  readonly error: string | undefined;
};

async function spawnGaps(
  options: RunOracleOptions,
  target: PackageTarget,
  args: ReadonlyArray<string>,
  env: OracleGapsEnv,
  relay: SignalRelay,
  onLine: (write: (text: string) => void) => (line: string) => void,
): Promise<Spawned> {
  const io = options.io ?? processIo;
  try {
    const child = Bun.spawn([options.node ?? "node", ...args], {
      cwd: target.dir,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const untrack = relay.track(child);
    try {
      await Promise.all([
        pumpLines(child.stdout, onLine(io.stdout)),
        pumpLines(child.stderr, onLine(io.stderr)),
      ]);
      return { code: await child.exited, error: undefined };
    } finally {
      untrack();
    }
  } catch (error) {
    return {
      code: undefined,
      error: `could not start oracle-gaps under ${options.node ?? "node"}: ${describeError(error)}`,
    };
  }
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

function writeGeneratedConfig(
  target: PackageTarget,
  oracleFiles: ReadonlyArray<string>,
): string | undefined {
  const generated = join(target.dir, GENERATED_CONFIG);
  const content = renderOracleVitestConfig(
    createOracleVitestConfig({ include: exactIncludes(oracleFiles) }),
  );
  try {
    if (existsSync(generated) && readFileSync(generated, "utf8") === content) {
      return undefined;
    }
    mkdirSync(dirname(generated), { recursive: true });
    writeFileSync(generated, content);
    return undefined;
  } catch (error) {
    return `cannot write the generated Vitest config ${generated}: ${describeError(error)}`;
  }
}

function readResults(path: string): Result.Result<GapResults, string> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return Result.fail(`oracle-gaps exited 0 but ${path} is unreadable: ${describeError(error)}`);
  }
  const decoded = decodeResults(text);
  return Result.isFailure(decoded)
    ? Result.fail(
        `oracle-gaps exited 0 but ${path} is not a gap report: ${decoded.failure.message}`,
      )
    : Result.succeed(decoded.success);
}

async function stopPackageDaemon(
  options: RunOracleOptions,
  target: PackageTarget,
  relay: SignalRelay,
): Promise<OraclePackageReport> {
  const echo = options.json !== true;
  const problems: Array<string> = [];
  const spawned = await spawnGaps(
    options,
    target,
    [gapsBinary(), "--stop-daemon", "--package", target.dir],
    oracleGapsEnv({ ...process.env, ...options.env }),
    relay,
    (write) => (line) => {
      const plain = stripAnsi(line);
      if (/^(?:refused|fix): /.test(plain) || plain.startsWith("oracle-gaps: error ")) {
        problems.push(plain);
      }
      if (echo) {
        write(`${line}\n`);
      }
    },
  );
  if (spawned.code === undefined) {
    return emptyReport(target, "error", 3, {
      problems: [spawned.error ?? "oracle-gaps did not run"],
    });
  }
  return spawned.code === 0
    ? emptyReport(target, "daemon-stopped", 0, { gapsExitCode: 0, problems })
    : emptyReport(target, statusOfExit(spawned.code), spawned.code, {
        gapsExitCode: spawned.code,
        problems,
      });
}

function withoutOracleFiles(options: RunOracleOptions, target: PackageTarget): OraclePackageReport {
  const { strict, exclude } = strictnessOf(options, target);
  const excluded = sourceExcluder(exclude);
  const unowned =
    strict && options.stopDaemon !== true
      ? productionSources(target.dir).filter((source) => !excluded(source))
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
        : `strict ownership (Starship.oracle strict in starship.config.ts): ${owed}. Write an oracle file that owns them, remove the dead code, or add the files to the rule's exclude`,
    ],
  });
}

async function checkPackage(
  options: RunOracleOptions,
  target: PackageTarget,
  out: string,
  relay: SignalRelay,
): Promise<OraclePackageReport> {
  if (target.problem !== undefined) {
    return emptyReport(target, "refused", 2, { problems: [target.problem] });
  }
  const oracleFiles = discoverOracleFiles(target.dir);
  if (oracleFiles.length === 0) {
    return withoutOracleFiles(options, target);
  }
  if (options.stopDaemon === true) {
    return stopPackageDaemon(options, target, relay);
  }
  const sources =
    options.sources === undefined
      ? defaultSources(target.dir, oracleFiles)
      : options.sources.map((source) => source.replace(/^\.\//, ""));
  if (sources.length === 0) {
    return emptyReport(target, "refused", 2, {
      oracleFiles,
      problems: [
        "no source to mutate: keep production code under src/, declare owns: ['lib/x.ts#fn'] on each oracleProperty, or pass --source",
      ],
    });
  }
  let config = options.config;
  if (config === undefined) {
    const problem = writeGeneratedConfig(target, oracleFiles);
    if (problem !== undefined) {
      return emptyReport(target, "error", 3, { oracleFiles, sources, problems: [problem] });
    }
    config = GENERATED_CONFIG;
  }
  const outProblem = prepareOut(out);
  if (outProblem !== undefined) {
    return emptyReport(target, "error", 3, { oracleFiles, sources, problems: [outProblem] });
  }
  const toolchain = linkToolchain(target.dir);
  if (Result.isFailure(toolchain)) {
    return emptyReport(target, "error", 3, { oracleFiles, sources, problems: [toolchain.failure] });
  }
  const env = oracleGapsEnv({ ...process.env, ...options.env }, toolchain.success);
  const problems: Array<string> = [];
  const replays: Array<string> = [];
  const echo = options.json !== true;
  const rewrite = createReplayRewriter(target.dir, config, options.node ?? "node", env);
  const spawned = await spawnGaps(
    options,
    target,
    gapsArgs(options, target, sources, config, out),
    env,
    relay,
    (write) => {
      const keep = createWarningFilter();
      return (raw) => {
        if (!keep(raw)) {
          return;
        }
        const plain = stripAnsi(raw);
        if (/^(?:refused|fix): /.test(plain) || plain.startsWith("oracle-gaps: error ")) {
          problems.push(plain);
        }
        const replay = rewrite(plain);
        if (replay !== undefined) {
          replays.push(replay.trim());
        }
        if (echo) {
          write(`${replay ?? raw}\n`);
        }
      };
    },
  );
  if (spawned.code === undefined) {
    return emptyReport(target, "error", 3, {
      oracleFiles,
      sources,
      out,
      problems: [spawned.error ?? "oracle-gaps did not run"],
    });
  }
  const shared = {
    oracleFiles,
    sources,
    out,
    gapsExitCode: spawned.code,
    partial: options.only !== undefined,
    problems,
    replays,
  };
  if (spawned.code !== 0) {
    return emptyReport(target, statusOfExit(spawned.code), spawned.code, shared);
  }
  const read = readResults(join(out, "results.json"));
  if (Result.isFailure(read)) {
    return emptyReport(target, "error", 3, { ...shared, problems: [...problems, read.failure] });
  }
  return judge(options, target, shared, read.success);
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
      !(
        (result.outcome === "unowned" || result.outcome === "setup-error") &&
        inDeclarativeBinding(result, declarative)
      ),
  );
  const strictness = strictnessOf(options, target);
  const ownership = unownedMutants(results, declarative, strictness.exclude);
  const report = {
    ...shared,
    report: join(shared.out, "summary.md"),
    provisional: results.provisional === true,
    mutants: counted.length,
    killed: counted.filter((result) => result.outcome === "killed").length,
    schemaSetupErrors: schemaSetupErrors(results, declarative),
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
  const failures = baselineFailures(results, oracleFiles, !partial);
  const gaps = resultGaps(results, declarative);
  const problems = [...shared.problems];
  if (gaps.some((gap) => gap.outcome === "setup-error")) {
    problems.push(SETUP_ERROR_HINT);
  }
  if (report.provisional && failures.length === 0) {
    problems.push("oracle-gaps marked the report provisional: a baseline oracle file failed");
  }
  const strict = strictness.strict && ownership.unowned > 0;
  if (strict) {
    problems.push(
      options.strictOwnership === true
        ? `--strict-ownership: ${ownership.unowned} mutant(s) in functions no oracle owns: ${ownership.functions.join(", ")}. Own each with an owns entry, or remove the dead code`
        : `strict ownership (Starship.oracle strict in starship.config.ts): ${ownership.unowned} mutant(s) in functions no oracle owns: ${ownership.functions.join(", ")}. Own each with an owns entry, remove the dead code, or add its file to the rule's exclude`,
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
  const filtered =
    report.schemaSetupErrors > 0
      ? ` (${report.schemaSetupErrors} schema setup error(s) filtered)`
      : "";
  const excluded =
    report.excludedUnowned > 0 ? ` (${report.excludedUnowned} more in excluded files)` : "";
  const totals =
    report.oracleFiles.length === 0
      ? `no *.oracle.test.ts files, ${report.sources.length} production file(s) no oracle owns`
      : `${report.oracleFiles.length} oracle file(s), ${report.mutants} mutant(s), ${report.killed} killed, ${report.gaps.length} gap(s)${filtered}, ${report.unowned} unowned${excluded}`;
  if (report.status === "passed" || report.status === "failed") {
    const notes = [
      ...(report.strictOwnership ? ["strict ownership"] : []),
      ...(report.partial ? ["partial run (--only)"] : []),
      ...(report.gaps.length > 0 && report.exitCode === 0 ? ["gaps allowed (--allow-gaps)"] : []),
    ];
    lines.push(
      `${mark} starship oracle ${name}: ${report.status}, ${totals}${notes.length > 0 ? `; ${notes.join("; ")}` : ""}`,
    );
  } else if (report.status === "daemon-stopped") {
    lines.push(`${mark} starship oracle ${name}: daemon stopped`);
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

function createRelay(signals: OracleSignals): SignalRelay & { readonly dispose: () => void } {
  let received: OracleSignal | undefined;
  const children = new Set<{ kill(signal: OracleSignal): void }>();
  const listeners = SIGNALS.map((signal) => {
    const listener = (): void => {
      received ??= signal;
      for (const child of children) {
        child.kill(signal);
      }
    };
    signals.on(signal, listener);
    return { signal, listener };
  });
  return {
    received: () => received,
    track: (child) => {
      children.add(child);
      if (received !== undefined) {
        child.kill(received);
      }
      return () => {
        children.delete(child);
      };
    },
    dispose: () => {
      for (const { signal, listener } of listeners) {
        signals.off(signal, listener);
      }
    },
  };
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

function hasOracleFiles(target: PackageTarget): boolean {
  return target.problem === undefined && discoverOracleFiles(target.dir).length > 0;
}

export async function runOracle(options: RunOracleOptions): Promise<OracleRunResult> {
  const io = options.io ?? processIo;
  const cwd = resolve(options.cwd);
  const targets = resolveTargets(options);
  const needsPeers = options.requirePeers === true || targets.some(hasOracleFiles);
  const missing = needsPeers ? missingOraclePeers(options.peerInstalled) : [];
  if (missing.length > 0) {
    io.stderr(`${oraclePeersProblem(missing)}\n`);
    if (options.json === true) {
      io.stdout(`${JSON.stringify({ exitCode: 2, packages: [] }, null, 2)}\n`);
    }
    return { exitCode: 2, packages: [] };
  }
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
    for (const target of targets) {
      if (relay.received() !== undefined) {
        break;
      }
      const slug = uniqueSlug(slugOf(target, cwd), used);
      const report = await checkPackage(options, target, join(outRoot(), slug), relay);
      packages.push(report);
      if (options.json !== true && (report.status !== "skipped" || announceSkips)) {
        io.stdout(renderOracleReport(report, cwd));
      }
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
    daemon: flags.has("--daemon"),
    stopDaemon: flags.has("--stop-daemon"),
    json: flags.has("--json"),
    allowGaps: flags.has("--allow-gaps"),
    strictOwnership: flags.has("--strict-ownership"),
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
  const config = values.get("--config");
  if (config !== undefined) {
    options.config = config;
  }
  const out = values.get("--out");
  if (out !== undefined) {
    options.out = out;
  }
  return { kind: "run", options };
}
