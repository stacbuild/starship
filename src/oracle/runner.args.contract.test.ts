import { Array, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { isOracleFile } from "./files.ts";
import { baselineSeedCount } from "./runner-args.ts";
import { ORACLE_USAGE, inPackage, oracleEnv, parseOracleArgs, runOracle } from "./runner.ts";
import type { RunOracleOptions } from "./runner.ts";
import { capture, fixturePackage, scratchDirs } from "./runner.testkit.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

describe("starship oracle arguments", () => {
  test("parses targets, flags, and values in both spellings", () => {
    expect(
      parseOracleArgs([
        "packages/a",
        "--json",
        "--allow-gaps",
        "--strict-ownership",
        "--exhaustive",
        "--authored",
        "mutants",
        "--only=src/a.ts:M1,src/a.ts:M2",
        "--seed",
        "-4",
        "--contexts=3",
        "--test-timeout",
        "9000",
        "--env-prefix=APP",
        "--source",
        "src/a.ts,src/b.ts",
        "--out",
        "reports",
        "--no-cache",
        "--timings",
      ]),
    ).toEqual({
      kind: "run",
      options: {
        targets: ["packages/a"],
        json: true,
        allowGaps: true,
        strictOwnership: true,
        exhaustive: true,
        cache: false,
        timings: true,
        authored: "mutants",
        only: "src/a.ts:M1,src/a.ts:M2",
        seed: "-4",
        contexts: 3,
        testTimeout: 9000,
        envPrefix: "APP",
        sources: ["src/a.ts", "src/b.ts"],
        out: "reports",
      },
    });
    expect(parseOracleArgs([])).toEqual({
      kind: "run",
      options: {
        targets: [],
        json: false,
        allowGaps: false,
        strictOwnership: false,
        exhaustive: false,
        cache: true,
      },
    });
  });

  test("refuses --timings with --ownership-only, and a value for it", () => {
    expect(parseOracleArgs(["--ownership-only", "--timings"])).toEqual({
      kind: "invalid",
      error: "--ownership-only runs no mutant, so it takes no --timings",
    });
    expect(parseOracleArgs(["--timings=5"])).toMatchObject({ kind: "invalid" });
  });

  test("takes --ownership-only with targets, --json, and --strict-ownership, and no option of a mutation run", () => {
    expect(
      parseOracleArgs(["packages/a", "--ownership-only", "--json", "--strict-ownership"]),
    ).toMatchObject({
      kind: "run",
      options: { targets: ["packages/a"], ownershipOnly: true, json: true, strictOwnership: true },
    });
    for (const args of [["--only=src/a.ts:M1"], ["--source", "src/a.ts"], ["--allow-gaps"]]) {
      expect(parseOracleArgs(["--ownership-only", ...args])).toEqual({
        kind: "invalid",
        error: `--ownership-only runs no mutant, so it takes no ${String.split(args[0] ?? "", "=")[0]}`,
      });
    }
  });

  test("no longer takes the retired options", () => {
    for (const flag of ["--engine", "--config", "--daemon", "--stop-daemon", "--recheck"]) {
      expect(parseOracleArgs([flag])).toEqual({
        kind: "invalid",
        error: `Unknown option: ${flag}`,
      });
    }
  });

  test("rejects unknown options, missing values, malformed numbers and prefixes, and empty sources", () => {
    expect(parseOracleArgs(["--waive"])).toEqual({
      kind: "invalid",
      error: "Unknown option: --waive",
    });
    expect(parseOracleArgs(["--only"])).toEqual({ kind: "invalid", error: "--only needs a value" });
    expect(parseOracleArgs(["--seed", "x"])).toMatchObject({ kind: "invalid" });
    expect(parseOracleArgs(["--contexts", "0"])).toMatchObject({ kind: "invalid" });
    expect(parseOracleArgs(["--test-timeout", "1.5"])).toMatchObject({ kind: "invalid" });
    expect(parseOracleArgs(["--env-prefix", "1APP"])).toMatchObject({ kind: "invalid" });
    expect(parseOracleArgs(["--json=yes"])).toMatchObject({ kind: "invalid" });
    const empty = parseOracleArgs(["--source", ","]);
    expect(empty.kind === "invalid" ? empty.error : "").toContain("empty file");
    expect(parseOracleArgs(["--source", "src/a.ts,,src/b.ts"])).toMatchObject({
      kind: "invalid",
    });
    expect(parseOracleArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseOracleArgs(["--docs"])).toEqual({ kind: "docs" });
  });
});

const effectiveSeeds = (...args: ReadonlyArray<string>): number | string => {
  const parsed = parseOracleArgs(args);
  return parsed.kind === "run" ? baselineSeedCount(parsed.options) : parsed.kind;
};

describe("--baseline-seeds", () => {
  test("is 5 by default, and each count from 1 up in both spellings", () => {
    expect(effectiveSeeds()).toBe(5);
    expect(effectiveSeeds("--source", "src/a.ts")).toBe(5);
    expect(effectiveSeeds("--baseline-seeds", "1")).toBe(1);
    expect(effectiveSeeds("--baseline-seeds=10")).toBe(10);
  });

  test("is 1 with --only and --ownership-only, unless --only comes with a count", () => {
    expect(effectiveSeeds("--only", "src/a.ts:M1")).toBe(1);
    expect(effectiveSeeds("--ownership-only")).toBe(1);
    expect(effectiveSeeds("--only", "src/a.ts:M1", "--baseline-seeds", "3")).toBe(3);
    expect(parseOracleArgs(["--ownership-only", "--baseline-seeds", "3"])).toEqual({
      kind: "invalid",
      error: "--ownership-only runs no mutant, so it takes no --baseline-seeds",
    });
  });

  test.each(["0", "-1", "x", "1.5", ""])("refuses %p", (count) => {
    const parsed = parseOracleArgs([`--baseline-seeds=${count}`]);
    expect(parsed.kind === "invalid" ? parsed.error : "").toContain("--baseline-seeds");
  });
});

describe("oracle file names", () => {
  const names = [
    "src/a.oracle.test.ts",
    "src/a.oracle.property.test.tsx",
    "src/a.oracles.test.mjs",
    "src/a.oracle-model.test.js",
    "src/a.oracle.test.cts",
    "src/a.oracle.test.cjs",
    "src/A.Oracle.Test.TS",
    "src/a.test.ts",
    "src/oracle.test.ts",
    "src/a.oracle.ts",
    "src/a.smoke.test.ts",
    "src/a.oracle.smoke.test.ts",
    "src/a.contract.test.ts",
    "src/a.e2e.test.ts",
    "src/a.oracle.testkit.ts",
  ];

  test("isOracleFile takes only <name>.oracle.test.<ext>", () => {
    expect(Array.filter(names, isOracleFile)).toEqual([
      "src/a.oracle.test.ts",
      "src/a.oracle.test.cts",
      "src/a.oracle.test.cjs",
      "src/A.Oracle.Test.TS",
    ]);
  });
});

describe("the engine's environment", () => {
  test("passes the variables a check needs and drops every other one", () => {
    expect(
      oracleEnv({
        BUILD_NUMBER: "12",
        CI: "true",
        GITHUB_ACTIONS: "true",
        GITHUB_RUN_ID: "1",
        HCA_CLOUD_PROVIDER: "azure",
        LC_ALL: "C",
        NODE_OPTIONS: "--inspect",
        ORACLE_SEED: "7",
        PATH: "/bin",
        SGX_AESM_ADDR: "1",
        SystemRoot: "C:\\Windows",
      }),
    ).toEqual({
      CI: "true",
      GITHUB_ACTIONS: "true",
      LC_ALL: "C",
      ORACLE_SEED: "7",
      PATH: "/bin",
      SystemRoot: "C:\\Windows",
    });
  });

  test("passes the replay variables of a custom prefix", () => {
    const base = { APP_RUNS_MULTIPLIER: "10", OTHER_RUNS_MULTIPLIER: "10" };
    expect(oracleEnv(base, "APP")).toEqual({ APP_RUNS_MULTIPLIER: "10" });
    expect(oracleEnv(base)).toEqual({});
  });
});

const warningOf = async (options: Omit<RunOracleOptions, "cwd" | "io">) => {
  const { io, stdout, stderr } = capture();
  const cwd = fixturePackage(scratch.make(), "@fixture/bare", {});
  const { exitCode } = await runOracle({ cwd, io, ...options });
  expect(exitCode).toBe(0);
  expect(stdout()).not.toContain("STARSHIP_SEED");
  return stderr();
};

const warning = (name: string) =>
  `starship oracle: STARSHIP_SEED is ignored: pass --seed <n> to starship oracle, or set ${name}=<n> for a direct bun test run\n`;

describe("the seed variable of a direct bun test run", () => {
  test("is in the usage, with the other replay variables", () => {
    expect(ORACLE_USAGE).toContain("ORACLE_SEED=<n> bun test");
    for (const name of ["ORACLE_SEED", "ORACLE_PATH", "ORACLE_PROPERTY", "ORACLE_UNIT"]) {
      expect(ORACLE_USAGE).toContain(name);
    }
  });

  test("is in the one-line warning that STARSHIP_SEED is ignored, which leaves the exit code at 0", async () => {
    const env = { STARSHIP_SEED: "7" };
    expect(await warningOf({ env })).toBe(warning("ORACLE_SEED"));
    expect(await warningOf({ env, json: true, seed: "7" })).toBe(warning("ORACLE_SEED"));
    expect(await warningOf({ env, envPrefix: "APP" })).toBe(warning("APP_SEED"));
  });

  test("is not in a warning when STARSHIP_SEED is unset or empty, when it is the variable of the prefix, or when no seed is used", async () => {
    expect(await warningOf({ env: { STARSHIP_SEED: undefined, ORACLE_SEED: "7" } })).toBe("");
    expect(await warningOf({ env: { STARSHIP_SEED: "" } })).toBe("");
    const env = { STARSHIP_SEED: "7" };
    expect(await warningOf({ env, envPrefix: "STARSHIP" })).toBe("");
    expect(await warningOf({ env, ownershipOnly: true })).toBe("");
  });
});

describe("replay lines", () => {
  test("run from the package they belong to", () => {
    expect(inPackage("  replay: bun test ./src/a.oracle.test.ts -t '^a$'", "/pkg dir")).toBe(
      "  replay: cd '/pkg dir' && bun test ./src/a.oracle.test.ts -t '^a$'",
    );
    expect(inPackage("Rerun: bun test ./src/a.oracle.test.ts", "/pkg")).toBe(
      "Rerun: cd /pkg && bun test ./src/a.oracle.test.ts",
    );
    expect(inPackage("Replay: ORACLE_SEED=1 bun test ./src/a.oracle.test.ts", "/pkg")).toBe(
      "Replay: cd /pkg && ORACLE_SEED=1 bun test ./src/a.oracle.test.ts",
    );
  });

  test("leave every other line alone", () => {
    for (const line of [
      "oracle-gaps: baseline all 1 oracle file pass",
      "replay (PowerShell): bun test ./src/a.oracle.test.ts",
    ]) {
      expect(inPackage(line, "/pkg")).toBe(line);
    }
  });
});
