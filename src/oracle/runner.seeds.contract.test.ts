import { Array, Option, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checksAsked } from "./engine/engine.testkit.ts";
import {
  ADULT,
  CLAMP,
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  clampOracle,
  fixturePackage,
  run,
  scratchDirs,
} from "./runner.testkit.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const ORACLE_FILE = "src/adult.oracle.test.ts";
const FAILING_SEED = "-622628995";
const AGE_ONLY_THAT_SEED_DRAWS = 20;

const wrongModel = String.replace(
  "model: (age: number) => age >= 18",
  `model: (age: number) => age >= 18 && age !== ${AGE_ONLY_THAT_SEED_DRAWS}`,
);

const atThatAge = (statement: string) =>
  String.replace(
    '    observe("adult", isAdult(age));',
    `    if (age === ${AGE_ONLY_THAT_SEED_DRAWS}) { ${statement} }\n    observe("adult", isAdult(age));`,
  );

const TSCONFIG = Result.getOrThrow(
  Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
    compilerOptions: {
      allowImportingTsExtensions: true,
      module: "preserve",
      moduleResolution: "bundler",
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      types: [],
    },
    include: ["src"],
  }),
);

const Results = Schema.Struct({
  provisional: Schema.Boolean,
  results: Schema.Array(Schema.Struct({ id: Schema.String, outcome: Schema.String })),
  failedSeeds: Schema.optionalKey(Schema.Unknown),
});

const resultsOf = (out: string | null | undefined) =>
  Result.getOrThrow(
    Schema.decodeResult(Schema.fromJsonString(Results))(
      readFileSync(join(out ?? "", "results.json"), "utf8"),
    ),
  );

const adultPackage = (oracle: string, files: Readonly<Record<string, string>> = {}): string =>
  fixturePackage(scratch.make(), "@fixture/seeds", {
    "tsconfig.json": TSCONFIG,
    "src/adult.ts": ADULT,
    [ORACLE_FILE]: oracle,
    ...files,
  });

type Settings = Omit<Parameters<typeof run>[1], "cwd" | "io">;

const check = async (root: string, settings: Settings = {}) => {
  const { io, stdout } = capture();
  const { exitCode, packages } = await run(root, { ...settings, cwd: root, io });
  return { exitCode, report: packages[0], stdout: stdout() };
};

const bunTest = (root: string, env: Readonly<Record<string, string>>) => {
  const { exitCode, stderr } = Bun.spawnSync([process.execPath, "test", `./${ORACLE_FILE}`], {
    cwd: root,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return { exitCode, output: stderr.toString() };
};

describe("an oracle that passes on the campaign seed and fails on another baseline seed", () => {
  test(
    "passes with --baseline-seeds 1, and fails by default with the seed, the law, and its replay",
    async () => {
      const root = adultPackage(wrongModel(adultOracle()));
      const one = await check(root, { baselineSeeds: 1 });
      expect([one.exitCode, one.report?.gaps, one.report?.killed]).toEqual([0, [], 2]);

      const { exitCode, report, stdout } = await check(root);
      expect([exitCode, report?.status, report?.reused]).toEqual([1, "failed", false]);
      expect(report?.failures).toMatchObject([{ file: ORACLE_FILE, kind: "law" }]);
      expect(report?.failures[0]?.detail).toContain(`with ORACLE_SEED=${FAILING_SEED}: `);
      expect(report?.failures[0]?.detail).toContain("adult-at-eighteen violated");

      const replay = `ORACLE_SEED=${FAILING_SEED} bun test ./${ORACLE_FILE}`;
      expect(stdout).toContain(replay);
      expect(Array.join(report?.problems ?? [], "\n")).toContain(replay);
      expect(resultsOf(report?.out)).toEqual({
        provisional: true,
        results: [],
        failedSeeds: [{ file: ORACLE_FILE, seed: FAILING_SEED, replay }],
      });

      expect(bunTest(root, { ORACLE_SEED: "1" }).exitCode).toBe(0);
      const replayed = bunTest(root, { ORACLE_SEED: FAILING_SEED });
      expect(replayed.exitCode).toBe(1);
      expect(replayed.output).toContain("adult-at-eighteen violated");
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "keeps no result, of the package or of its other oracle file, so the next run fails too",
    async () => {
      const root = adultPackage(wrongModel(adultOracle()), {
        "src/clamp.ts": CLAMP,
        "src/clamp.oracle.test.ts": clampOracle(),
      });
      const first = await check(root);
      const second = await check(root, { timings: true });

      expect([first.exitCode, second.exitCode]).toEqual([1, 1]);
      expect([second.report?.reused, second.report?.reusedFiles ?? []]).toEqual([false, []]);
      expect(second.report?.timings?.files).toHaveLength(2);
      expect(second.report?.failures).toEqual(first.report?.failures);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "fails the same with --exhaustive, and with --only once a count is given",
    async () => {
      const root = adultPackage(wrongModel(adultOracle()));
      const fast = await check(root);
      const exhaustive = await check(root, { exhaustive: true });
      const only = { only: "adult.ts:M1" };
      const some = await check(root, { ...only, baselineSeeds: 2 });

      expect(exhaustive.exitCode).toBe(1);
      expect(exhaustive.report?.failures).toEqual(fast.report?.failures);
      expect(exhaustive.report?.problems).toEqual(fast.report?.problems);
      expect([some.exitCode, some.report?.status]).toEqual([1, "failed"]);
      expect((await check(root, only)).exitCode).toBe(0);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "is found under the replay prefix that the oracle file configures",
    async () => {
      const root = adultPackage(
        String.replace(
          "\noracleProperty({",
          '\nconfigureOracles({ envPrefix: "APP" });\noracleProperty({',
        )(
          String.replace(
            "import { differs",
            "import { configureOracles, differs",
          )(wrongModel(adultOracle())),
        ),
      );
      const { exitCode, stdout } = await check(root, { envPrefix: "APP" });

      expect(exitCode).toBe(1);
      expect(stdout).toContain(`APP_SEED=${FAILING_SEED} bun test ./${ORACLE_FILE}`);
      expect(bunTest(root, { APP_SEED: FAILING_SEED }).exitCode).toBe(1);
    },
    E2E_TIMEOUT_MS,
  );
});

describe("another baseline seed", () => {
  test.each([
    ["a refused call", 'void Bun.dns.lookup("localhost");', "Bun.dns.lookup"],
    ["a promise that never settles", "await Promise.withResolvers<void>().promise;", "timed out"],
  ])(
    "fails the package on %s that the campaign seed never reaches",
    async (_name, statement, says) => {
      const root = adultPackage(
        String.replace(
          "  owns: [",
          "  timeout: 2000,\n  owns: [",
        )(
          String.replace("driver: (age", "driver: async (age")(atThatAge(statement)(adultOracle())),
        ),
      );
      const { exitCode, report } = await check(root);

      expect([exitCode, report?.status]).toEqual([1, "failed"]);
      expect(report?.failures[0]?.detail).toContain(`ORACLE_SEED=${FAILING_SEED}`);
      expect(report?.failures[0]?.detail).toContain(says);
      expect(Array.join(report?.problems ?? [], "\n")).toContain(
        `ORACLE_SEED=${FAILING_SEED} bun test ./${ORACLE_FILE}`,
      );
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "changes no verdict: every mutant is still judged on the campaign seed",
    async () => {
      const root = adultPackage(adultOracle(), {
        "src/clamp.ts": CLAMP,
        "src/clamp.oracle.test.ts": clampOracle(),
      });
      const verdicts = async (settings: Settings) => {
        const { report } = await check(root, { cache: false, contexts: 1, ...settings });
        return [report?.status, report?.killed, resultsOf(report?.out).results];
      };
      const one = await verdicts({ baselineSeeds: 1, allowGaps: true });

      expect(await verdicts({ allowGaps: true })).toEqual(one);
      expect(await verdicts({ allowGaps: true, exhaustive: true })).toEqual(one);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "is not tried for an oracle file that fails on the campaign seed",
    async () => {
      const root = adultPackage(
        String.replace(
          "model: (age: number) => age >= 18",
          "model: (age: number) => age > 18",
        )(adultOracle()),
      );
      const { exitCode, report } = await check(root);

      expect(exitCode).toBe(1);
      expect(resultsOf(report?.out).failedSeeds ?? []).toEqual([]);
      expect(report?.failures[0]?.detail).not.toContain("with ORACLE_SEED=");
    },
    E2E_TIMEOUT_MS,
  );
});

describe("the count of baseline seeds that the engine gets", () => {
  test.each<readonly [Settings, string]>([
    [{}, "5"],
    [{ baselineSeeds: 1 }, "1"],
    [{ only: "adult.ts:M1" }, "1"],
    [{ only: "adult.ts:M1", baselineSeeds: 3 }, "3"],
  ])("for %p is %p", async (settings, expected) => {
    const root = adultPackage(adultOracle());
    await check(root, { ...settings, fake: { results: '{ "baseline": [], "results": [] }' } });
    const args = Option.getOrThrow(Array.head(checksAsked(root))).args;

    expect(args[args.indexOf("--baseline-seeds") + 1]).toBe(expected);
  });
});
