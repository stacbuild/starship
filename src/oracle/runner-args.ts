import { Array, Option, String } from "effect";
export type OracleCliOptions = {
  targets: Array<string>;
  json: boolean;
  allowGaps: boolean;
  strictOwnership: boolean;
  exhaustive: boolean;
  cache: boolean;
  ownershipOnly?: boolean;
  timings?: boolean;
  authored?: string;
  only?: string;
  seed?: string;
  baselineSeeds?: number;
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

export const ORACLE_USAGE = Array.join(
  [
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
    "  --ownership-only      Only find the functions no oracle owns in each strict package, from",
    "                        the source and in seconds: run no test, law, or mutant",
    "  --json                Print one JSON report instead of the oracle-gaps stream",
    "  --authored <dir>      Authored mutants (oracle-gaps --mutants)",
    "  --only <id,id>        Run only these mutants (a partial run)",
    "  --seed <n>            Campaign seed (default 1). A direct run takes it from ORACLE_SEED, as in",
    "                        `ORACLE_SEED=<n> bun test <file>.oracle.test.ts`, and is random without it",
    "  --baseline-seeds <n>  Seeds each oracle file must pass on without a mutant: --seed, and n - 1",
    "                        more made from it (default 5, or 1 with --only)",
    "  --contexts <n>        Worker threads of the engine (default one per CPU, from 2 to 16)",
    "  --test-timeout <ms>   Time limit per test, for the baseline and every mutant",
    "  --env-prefix <name>   Prefix of the replay variables ORACLE_SEED, ORACLE_PATH, ORACLE_PROPERTY,",
    "                        and ORACLE_UNIT, as configureOracles sets it (default ORACLE)",
    "  --source <a,b>        Sources to mutate, relative to the package (default: every production",
    "                        file under src/ and every file an owns entry names)",
    "  --out <dir>           Directory for the oracle-gaps reports",
    "  --exhaustive          Run every test that can reach a mutant, without a shortcut or a stop at",
    "                        the first rejection (a check of the engine itself)",
    "  --no-cache            Judge every package, also one that did not change since it last passed",
    "  --timings             Also report the seconds of each phase and oracle file, and the slowest",
    "                        mutants and tests, in the output, --json, results.json, and summary.md",
    "  --docs                Print the directory of the @tanstack/oracles reference docs",
  ],
  "\n",
);

const VALUE_FLAGS = new Set([
  "--authored",
  "--only",
  "--seed",
  "--baseline-seeds",
  "--contexts",
  "--test-timeout",
  "--env-prefix",
  "--source",
  "--out",
]);

const BOOLEAN_FLAGS = new Set([
  "--allow-gaps",
  "--strict-ownership",
  "--ownership-only",
  "--json",
  "--exhaustive",
  "--no-cache",
  "--timings",
]);

const OWNERSHIP_FLAGS: ReadonlySet<string> = new Set([
  "--ownership-only",
  "--strict-ownership",
  "--json",
]);

const ENV_PREFIX = /^[A-Za-z_][A-Za-z0-9_]*$/;

function flagValue(args: ReadonlyArray<string>, index: number): FlagValue {
  const arg = args[index] ?? "";
  const equals = Option.getOrElse(String.indexOf("=")(arg), () => -1);
  if (String.startsWith("--")(arg) && equals !== -1) {
    return {
      flag: String.slice(0, equals)(arg),
      value: String.slice(equals + 1)(arg),
      next: index + 1,
    };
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
    } else if (String.startsWith("-")(flag)) {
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

const DEFAULT_BASELINE_SEEDS = 5;

export function baselineSeedCount({
  baselineSeeds,
  only,
  ownershipOnly,
}: {
  readonly baselineSeeds?: number;
  readonly only?: string;
  readonly ownershipOnly?: boolean;
}): number {
  return (
    baselineSeeds ?? (only === undefined && ownershipOnly !== true ? DEFAULT_BASELINE_SEEDS : 1)
  );
}

export function parseOracleArgs(args: ReadonlyArray<string>): ParsedOracleArgs {
  const collected = collectArgs(args);
  if (collected.kind !== "flags") {
    return collected;
  }
  const { targets, values, flags } = collected;
  if (flags.has("--ownership-only")) {
    const other = Option.getOrUndefined(
      Array.findFirst([...flags, ...values.keys()], (flag) => !OWNERSHIP_FLAGS.has(flag)),
    );
    if (other !== undefined) {
      return {
        kind: "invalid",
        error: `--ownership-only runs no mutant, so it takes no ${other}`,
      };
    }
  }
  const seed = values.get("--seed");
  if (seed !== undefined && !/^-?\d+$/.test(seed)) {
    return { kind: "invalid", error: `--seed must be an integer, not "${seed}"` };
  }
  const contexts = values.get("--contexts");
  const testTimeout = values.get("--test-timeout");
  const baselineSeeds = values.get("--baseline-seeds");
  const count =
    positive("--contexts", contexts) ??
    positive("--test-timeout", testTimeout) ??
    positive("--baseline-seeds", baselineSeeds);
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
  const sources =
    source === undefined
      ? undefined
      : Array.map(String.split(source, ","), (part) => String.trim(part));
  if (sources !== undefined && Array.some(sources, (part) => part.length === 0)) {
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
  if (flags.has("--ownership-only")) {
    options.ownershipOnly = true;
  }
  if (flags.has("--timings")) {
    options.timings = true;
  }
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
  if (baselineSeeds !== undefined) {
    options.baselineSeeds = Number(baselineSeeds);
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
