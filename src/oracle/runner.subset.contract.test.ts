import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Array, Result, Schema } from "effect";
import {
  CLAMP,
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  clampOracle,
  fixturePackage,
  lines,
  run,
  scratchDirs,
} from "./runner.testkit.ts";
import type { GapResults } from "./runner.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const REFUSED = 2;
const ADULT_ORACLE = "src/adult.oracle.test.ts";
const CLAMP_ORACLE = "src/clamp.oracle.test.ts";

const ADULT_THROUGH_HELPER = lines(
  'import { atLeast } from "./limit.ts";',
  "export function isAdult(age: number): boolean {",
  "  return atLeast(age, 18);",
  "}",
);

const LIMIT = lines(
  "export function atLeast(value: number, limit: number): boolean {",
  "  return value >= limit;",
  "}",
);

const REFUSED_WHEN_BUNDLED = `import "vitest";\n${clampOracle()}`;

const Report = Schema.fromJsonString(
  Schema.Struct({
    baseline: Schema.Array(Schema.Struct({ file: Schema.String })),
    results: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        source: Schema.String,
        function: Schema.String,
        outcome: Schema.String,
      }),
    ),
  }),
);

const readReport = (text: string) => Result.getOrThrow(Schema.decodeResult(Report)(text));

function twoOracles(root: string, files: Readonly<Record<string, string>> = {}): string {
  return fixturePackage(join(root, "two"), "@fixture/two", {
    "src/adult.ts": ADULT_THROUGH_HELPER,
    "src/limit.ts": LIMIT,
    "src/clamp.ts": CLAMP,
    "src/orphan.ts": lines(
      "export function double(value: number): number {",
      "  return value * 2;",
      "}",
    ),
    [ADULT_ORACLE]: adultOracle(),
    [CLAMP_ORACLE]: clampOracle(),
    ...files,
  });
}

type Selection = Pick<Parameters<typeof run>[1], "sources" | "only" | "exhaustive">;

async function check(root: string, pkg: string, selection: Selection = {}) {
  const { exitCode, packages } = await run(root, { cwd: pkg, io: capture().io, ...selection });
  const [report] = packages;
  const judged =
    report?.report === null || report === undefined
      ? undefined
      : readReport(readFileSync(join(report.out ?? "", "results.json"), "utf8"));
  return { exitCode, report, ran: Array.map(judged?.baseline ?? [], ({ file }) => file), judged };
}

describe("starship oracle on part of a package whose oracles own functions", () => {
  test(
    "never bundles or runs an oracle file that owns none of the --source or --only code",
    async () => {
      const root = scratch.make();
      const pkg = twoOracles(root, { [CLAMP_ORACLE]: REFUSED_WHEN_BUNDLED });

      expect((await check(root, pkg)).exitCode).toBe(REFUSED);
      for (const selection of [
        { sources: ["src/adult.ts"] },
        { sources: ["src/adult.ts", "src/limit.ts"], exhaustive: true },
        { only: "limit.ts:M1" },
        { only: "limit.ts:M1", sources: ["src/limit.ts"] },
      ]) {
        const { exitCode, ran, report } = await check(root, pkg, selection);
        expect({ selection, exitCode, ran, failures: report?.failures }).toEqual({
          selection,
          exitCode: 0,
          ran: [ADULT_ORACLE],
          failures: [],
        });
        expect(report?.killed).toBeGreaterThan(0);
      }
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "runs the oracle file that reaches a --source file through a call, with the verdicts of --exhaustive and of a full run",
    async () => {
      const root = scratch.make();
      const pkg = twoOracles(root);
      const sources = ["src/limit.ts"];

      const subset = await check(root, pkg, { sources });
      const exhaustive = await check(root, pkg, { sources, exhaustive: true });
      const full = await check(root, pkg);

      expect(subset.ran).toEqual([ADULT_ORACLE]);
      expect(subset.exitCode).toBe(0);
      expect(subset.report).toMatchObject({ failures: [], gaps: [], unowned: 0 });
      expect(subset.report?.killed).toBeGreaterThan(0);
      expect(subset.judged?.results).toEqual(exhaustive.judged?.results ?? []);
      expect(subset.judged?.results).toEqual(
        Array.filter(full.judged?.results ?? [], ({ source }) => source === "src/limit.ts"),
      );
      expect(full.ran).toEqual([ADULT_ORACLE, CLAMP_ORACLE]);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "runs no oracle file for an --only mutant that none owns, or for a list that matches no mutant",
    async () => {
      const root = scratch.make();
      const pkg = twoOracles(root);

      const orphan = await check(root, pkg, { only: "orphan.ts:M1" });
      expect(orphan.ran).toEqual([]);
      expect(orphan.exitCode).toBe(0);
      expect(orphan.report?.unownedFunctions).toEqual(["src/orphan.ts#double"]);

      const unknown = await check(root, pkg, { only: "limit.ts:M99" });
      expect(unknown.ran).toEqual([]);
      expect(unknown.exitCode).toBe(REFUSED);
      expect(Array.join(unknown.report?.problems ?? [], "\n")).toContain("matched no mutant");
    },
    E2E_TIMEOUT_MS,
  );

  test("asks an oracle file that reaches a --source file through a call to run a law, and no other file to run", async () => {
    const root = scratch.make();
    const pkg = twoOracles(root);
    const failuresOf = async (entry: Partial<GapResults["baseline"][number]>) => {
      const results = Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          baseline: [{ file: ADULT_ORACLE, ...entry }],
          results: [],
        }),
      );
      const { packages } = await run(root, {
        cwd: pkg,
        io: capture().io,
        sources: ["src/limit.ts"],
        fake: { results },
      });
      return Array.map(packages[0]?.failures ?? [], ({ file, kind }) => [file, kind]);
    };

    expect(await failuresOf({ passed: 3 })).toEqual([]);
    expect(await failuresOf({ passed: 0, skipped: 3 })).toEqual([[ADULT_ORACLE, "empty"]]);
    expect(await failuresOf({ passed: 2, failed: 1, failure: "boom" })).toEqual([
      [ADULT_ORACLE, "load"],
    ]);
  });
});
