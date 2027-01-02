import { Array, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ADULT,
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  fixturePackage,
  lines,
  run,
  scratchDirs,
} from "./runner.testkit.ts";
import type { GapResults } from "./runner.ts";
import { baselineFailures } from "./runner.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const FAILING_ADULT = String.replace("age >= 18", "age > 18")(ADULT);

function adultPackage(root: string, files: Readonly<Record<string, string>> = {}): string {
  return fixturePackage(join(root, "adult"), "@fixture/adult", {
    "src/adult.ts": ADULT,
    "src/adult.oracle.test.ts": adultOracle(),
    ...files,
  });
}

function baselineOf(baseline: GapResults["baseline"]): GapResults {
  return { baseline, results: [] };
}

describe("starship oracle fails on each oracle file the baseline could not judge", () => {
  test(
    "fails on an oracle file that does not load, beside one that passes",
    async () => {
      const root = scratch.make();
      const pkg = adultPackage(root, {
        "src/broken.oracle.test.ts": lines('import { missing } from "./missing.ts";', "missing();"),
      });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(1);
      expect(result.packages[0]?.status).toBe("failed");
      expect(result.packages[0]?.failures).toMatchObject([
        { file: "src/broken.oracle.test.ts", kind: "load" },
      ]);
      expect(result.packages[0]?.failures[0]?.detail).toContain("./missing.ts");
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "fails on a failing law of an oracleProperty called through a namespace import",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": FAILING_ADULT,
        "src/adult.oracle.test.ts": adultOracle({ namespace: true }),
      });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(1);
      expect(
        Array.some(result.packages[0]?.failures ?? [], (failure) => failure.kind === "law"),
      ).toBe(true);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "fails on an oracle file oracle-gaps reads as ordinary, whose failing law it would ignore",
    async () => {
      const root = scratch.make();
      const ordinary = String.replace(
        '  owns: ["src/adult.ts#isAdult"],\n',
        "",
      )(
        adultOracle({
          namespace: true,
          id: "ordinary-law",
          corrupt: "o.value",
        }),
      );
      const pkg = adultPackage(root, { "src/ordinary.oracle.test.ts": ordinary });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(1);
      expect(
        Array.filter(
          result.packages[0]?.failures ?? [],
          (failure) => failure.file === "src/ordinary.oracle.test.ts",
        ),
      ).toMatchObject([{ kind: "load" }]);
    },
    E2E_TIMEOUT_MS,
  );
});

describe("baselineFailures", () => {
  test("ignores ordinary test files a custom config adds, and counts every failure of an oracle file", () => {
    expect(
      Array.map(
        baselineFailures(
          baselineOf([
            { file: "src/a.test.ts", ordinary: true, failure: "boom", passed: 0 },
            { file: "src/b.oracle.test.ts", ordinary: true, passed: 0 },
            { file: "src/c.oracle.test.ts", passed: 0, skipped: 0 },
            { file: "src/d.oracle.test.ts", passed: 2 },
          ]),
          [
            "src/b.oracle.test.ts",
            "src/c.oracle.test.ts",
            "src/d.oracle.test.ts",
            "src/e.oracle.test.ts",
          ],
          true,
        ),
        (failure) => [failure.file, failure.kind],
      ),
    ).toEqual([
      ["src/b.oracle.test.ts", "load"],
      ["src/c.oracle.test.ts", "empty"],
      ["src/e.oracle.test.ts", "missing"],
    ]);
  });

  test("does not ask a partial run, whose baseline oracle-gaps skips, for every oracle file", () => {
    expect(baselineFailures(baselineOf([]), ["src/a.oracle.test.ts"], false)).toEqual([]);
  });
});
