import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ORACLE_FILES_GLOB, isOracleFile } from "./files.ts";
import { ADULT, adultOracle, capture, fixturePackage, run, scratchDirs } from "./runner.testkit.ts";
import {
  GENERATED_CONFIG,
  createReplayRewriter,
  createWarningFilter,
  oracleGapsEnv,
  parseOracleArgs,
} from "./runner.ts";
import { ORACLE_VITEST_EXCLUDE, createOracleVitestConfig, exactIncludes } from "./vitest.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

describe("starship oracle arguments", () => {
  test("parses targets, flags, and values in both spellings", () => {
    expect(
      parseOracleArgs([
        "packages/a",
        "--daemon",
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
        "--config",
        "vitest.oracle.config.ts",
        "--out",
        "reports",
      ]),
    ).toEqual({
      kind: "run",
      options: {
        targets: ["packages/a"],
        daemon: true,
        stopDaemon: false,
        json: true,
        allowGaps: true,
        strictOwnership: true,
        exhaustive: true,
        authored: "mutants",
        only: "src/a.ts:M1,src/a.ts:M2",
        seed: "-4",
        contexts: 3,
        testTimeout: 9000,
        envPrefix: "APP",
        sources: ["src/a.ts", "src/b.ts"],
        config: "vitest.oracle.config.ts",
        out: "reports",
      },
    });
    expect(parseOracleArgs([])).toEqual({
      kind: "run",
      options: {
        targets: [],
        daemon: false,
        stopDaemon: false,
        json: false,
        allowGaps: false,
        strictOwnership: false,
        exhaustive: false,
      },
    });
    expect(parseOracleArgs(["--stop-daemon"])).toMatchObject({
      kind: "run",
      options: { stopDaemon: true },
    });
  });

  test("takes the engine that runs the check, and only one of the two", () => {
    expect(parseOracleArgs(["--engine", "node"])).toMatchObject({
      kind: "run",
      options: { engine: "node" },
    });
    expect(parseOracleArgs(["--engine=bun"])).toMatchObject({
      kind: "run",
      options: { engine: "bun" },
    });
    expect(parseOracleArgs(["--engine", "deno"])).toEqual({
      kind: "invalid",
      error: "--engine must be bun or node, not deno",
    });
    expect(parseOracleArgs(["--engine"])).toEqual({
      kind: "invalid",
      error: "--engine needs a value",
    });
  });

  test("turns the second look at each rejection on or off, and leaves it to the run otherwise", () => {
    expect(parseOracleArgs(["--recheck", "on"])).toMatchObject({ options: { recheck: true } });
    expect(parseOracleArgs(["--recheck=off"])).toMatchObject({ options: { recheck: false } });
    expect(parseOracleArgs(["--recheck", "always"])).toEqual({
      kind: "invalid",
      error: "--recheck must be on or off, not always",
    });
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

describe("oracle-gaps output filter", () => {
  const escape = String.fromCharCode(27);
  const warning = `.oracle-gaps-123/vitest-0.config.mts (2:28) ${escape}[33m[UNRESOLVED_IMPORT] ${escape}[0mCould not resolve 'vitest/config' in .oracle-gaps-123/vitest-0.config.mts`;

  test("drops the config bundler's unresolved vitest/config warning, which the resolve hook answers, and keeps the rest", () => {
    const keep = createWarningFilter();
    const stream = [
      "oracle-gaps: note log /tmp/x/stream.log",
      warning,
      "   ╭─[ .oracle-gaps-123/vitest-0.config.mts:2:29 ]",
      " 2 │ import { mergeConfig } from 'vitest/config'",
      "───╯",
      "",
      "src/a.ts (1:1) [UNRESOLVED_IMPORT] Could not resolve 'left-pad' in src/a.ts",
      "oracle-gaps: baseline all 1 oracle file pass",
    ];
    expect(stream.filter((line) => keep(line))).toEqual([
      "oracle-gaps: note log /tmp/x/stream.log",
      "src/a.ts (1:1) [UNRESOLVED_IMPORT] Could not resolve 'left-pad' in src/a.ts",
      "oracle-gaps: baseline all 1 oracle file pass",
    ]);
  });

  test("keeps an oracle-gaps, refused, or fix line that arrives before the warning's closing blank line", () => {
    const keep = createWarningFilter();
    const stream = [
      warning,
      " 2 │ import { mergeConfig } from 'vitest/config'",
      "refused: the package's Vitest failed to load",
      "fix: Install a working Vitest",
      "oracle-gaps: done refused",
    ];
    expect(stream.filter((line) => keep(line))).toEqual([
      "refused: the package's Vitest failed to load",
      "fix: Install a working Vitest",
      "oracle-gaps: done refused",
    ]);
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

  test("isOracleFile agrees with the generated config's default include and exclude, and takes only <name>.oracle.test.<ext>", () => {
    const config = createOracleVitestConfig();
    const included = config.test.include.map((glob) => new Bun.Glob(glob));
    const excluded = config.test.exclude.map((glob) => new Bun.Glob(glob));
    for (const name of names) {
      const globbed =
        included.some((glob) => glob.match(name)) && !excluded.some((glob) => glob.match(name));
      expect(isOracleFile(name), name).toBe(globbed);
    }
    expect(config.test.include).toEqual([ORACLE_FILES_GLOB]);
    expect(config.test.exclude).toEqual([...ORACLE_VITEST_EXCLUDE]);
    expect(names.filter(isOracleFile)).toEqual([
      "src/a.oracle.test.ts",
      "src/a.oracle.test.cts",
      "src/a.oracle.test.cjs",
      "src/A.Oracle.Test.TS",
    ]);
  });

  test("exactIncludes escapes glob syntax, so each include matches only its own file", () => {
    const [include] = exactIncludes(["src/[id]/a+b.oracle.test.ts"]);
    const glob = new Bun.Glob(include ?? "");
    expect(glob.match("src/[id]/a+b.oracle.test.ts")).toBe(true);
    expect(glob.match("src/i/a+b.oracle.test.ts")).toBe(false);
  });

  test("the generated config of a run includes exactly the discovered oracle files", async () => {
    const root = scratch.make();
    const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
      "src/adult.ts": ADULT,
      "src/adult.oracle.test.ts": adultOracle(),
    });
    await run(root, { cwd: pkg, io: capture().io, node: join(root, "no-such-node") });
    const config = readFileSync(join(pkg, GENERATED_CONFIG), "utf8");
    expect(config).toContain('"include": [\n      "src/adult.oracle.test.ts"\n    ]');
  });
});

describe("the oracle-gaps environment", () => {
  test("passes the variables the gap check needs and drops every other one", () => {
    const { NODE_OPTIONS, STARSHIP_ORACLE_NODE_MODULES, ...env } = oracleGapsEnv({
      BUILD_NUMBER: "12",
      CI: "true",
      GITHUB_ACTIONS: "true",
      GITHUB_RUN_ID: "1",
      HCA_CLOUD_PROVIDER: "azure",
      LC_ALL: "C",
      ORACLE_SEED: "7",
      PATH: "/bin",
      SGX_AESM_ADDR: "1",
      SystemRoot: "C:\\Windows",
    });
    expect(env).toEqual({
      CI: "true",
      GITHUB_ACTIONS: "true",
      LC_ALL: "C",
      ORACLE_SEED: "7",
      PATH: "/bin",
      SystemRoot: "C:\\Windows",
    });
    expect(NODE_OPTIONS).toContain("--import=");
    expect(STARSHIP_ORACLE_NODE_MODULES.length).toBeGreaterThan(0);
  });

  test("passes the replay variables of a custom prefix", () => {
    const base = { APP_RUNS_MULTIPLIER: "10", OTHER_RUNS_MULTIPLIER: "10" };
    const env = oracleGapsEnv(base, undefined, undefined, "APP");
    expect(env).toHaveProperty("APP_RUNS_MULTIPLIER", "10");
    expect(env).not.toHaveProperty("OTHER_RUNS_MULTIPLIER");
    expect(oracleGapsEnv(base)).not.toHaveProperty("APP_RUNS_MULTIPLIER");
  });
});

describe("replay lines", () => {
  const env = oracleGapsEnv({}, "/pkg/node_modules/.starship-oracle/modules");
  const rewrite = createReplayRewriter("/pkg dir", GENERATED_CONFIG, "node", env);

  test("turn oracle-gaps' baseline replay into a command that runs Starship's Vitest from the package with the run's config", () => {
    const stream = rewrite(
      "  replay: vitest run --config node_modules/.starship-oracle/vitest.config.mjs src/a.oracle.test.ts -t '^a$'",
    );
    expect(stream).toStartWith("  replay: cd '/pkg dir' && STARSHIP_ORACLE_NODE_MODULES=");
    expect(stream).toEndWith(
      "vitest.mjs run --config node_modules/.starship-oracle/vitest.config.mjs src/a.oracle.test.ts -t '^a$'",
    );
    expect(rewrite("  replay: vitest run src/a.oracle.test.ts")).toEndWith(
      `vitest.mjs run --config ${GENERATED_CONFIG} src/a.oracle.test.ts`,
    );
  });

  test("turn each launcher's oracle-replay line into Starship's oracle-replay, rooted at the package with the run's config", () => {
    const launchers = [
      "npx --no -- oracle-replay",
      "pnpm exec oracle-replay",
      "yarn run oracle-replay",
    ];
    for (const launcher of launchers) {
      const rerun = rewrite(`Rerun: ${launcher} pkg/src/a.oracle.test.ts -t '^a$'`);
      expect(rerun, launcher).toStartWith("Rerun: cd '/pkg dir' && STARSHIP_ORACLE_NODE_MODULES=");
      expect(rerun, launcher).toEndWith(
        `oracle-replay/index.mjs --config ${GENERATED_CONFIG} --root . pkg/src/a.oracle.test.ts -t '^a$'`,
      );
      expect(rerun, launcher).not.toContain(launcher);
    }
    const replay = rewrite(
      "Replay: ORACLE_SEED=1 ORACLE_PATH=0 ORACLE_PROPERTY='a' ORACLE_UNIT='u' npx --no -- oracle-replay src/a.oracle.test.ts -t '^a$'",
    );
    expect(replay).toStartWith(
      "Replay: cd '/pkg dir' && ORACLE_SEED=1 ORACLE_PATH=0 ORACLE_PROPERTY='a' ORACLE_UNIT='u' STARSHIP_ORACLE_NODE_MODULES=",
    );
    expect(replay).toEndWith(
      `oracle-replay/index.mjs --config ${GENERATED_CONFIG} --root . src/a.oracle.test.ts -t '^a$'`,
    );
    expect(
      rewrite("Rerun: npx --no -- oracle-replay --config other.mjs --root=. src/a.oracle.test.ts"),
    ).toEndWith("oracle-replay/index.mjs --config other.mjs --root=. src/a.oracle.test.ts");
  });

  test("drop the color codes a colored Vitest wraps a line in, which the shell would glue onto the -t pattern", () => {
    const escape = String.fromCharCode(27);
    const colored = rewrite(
      `${escape}[31mRerun: npx --no -- oracle-replay src/a.oracle.test.ts -t '^a$'${escape}[39m`,
    );
    expect(colored).toStartWith("Rerun: cd '/pkg dir' && ");
    expect(colored).toEndWith("--root . src/a.oracle.test.ts -t '^a$'");
  });

  test("leave every other line alone", () => {
    expect(rewrite("oracle-gaps: baseline all 1 oracle file pass")).toBeUndefined();
    expect(rewrite("replay (PowerShell): vitest run src/a.oracle.test.ts")).toBeUndefined();
    expect(rewrite("Rerun: -t '^a$'")).toBeUndefined();
    expect(rewrite("Rerun: npx --no -- oracle-replayer src/a.oracle.test.ts")).toBeUndefined();
  });
});
