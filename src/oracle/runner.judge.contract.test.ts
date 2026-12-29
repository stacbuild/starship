import { Array, Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ADULT,
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  fixturePackage,
  neverCalledOracle,
  run,
  scratchDirs,
} from "./runner.testkit.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

function adultPackage(root: string, files: Readonly<Record<string, string>> = {}): string {
  return fixturePackage(join(root, "adult"), "@fixture/adult", {
    "src/adult.ts": ADULT,
    "src/adult.oracle.test.ts": adultOracle(),
    ...files,
  });
}

function fakeRun(root: string, pkg: string, results?: string) {
  return run(root, { cwd: pkg, io: capture().io, fake: results === undefined ? {} : { results } });
}

describe("starship oracle reconciles the baseline with the discovered oracle files", () => {
  test(
    "fails on an oracle file that registers no test",
    async () => {
      const root = scratch.make();
      const pkg = adultPackage(root, { "src/never.oracle.test.ts": neverCalledOracle() });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(1);
      expect(result.packages[0]?.failures).toMatchObject([
        { file: "src/never.oracle.test.ts", kind: "empty" },
      ]);
      expect(result.packages[0]?.failures[0]?.detail).toContain("it registered no test");
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "refuses an owns entry that names a missing file",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": adultOracle({ owns: "src/missing.ts#isAdult" }),
      });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(2);
      expect(result.packages[0]?.status).toBe("refused");
      expect(Array.join(result.packages[0]?.problems ?? [], "\n")).toContain("src/missing.ts");
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "refuses an --only list that matches no mutant instead of passing",
    async () => {
      const root = scratch.make();
      const pkg = adultPackage(root);
      const result = await run(root, { cwd: pkg, io: capture().io, only: "adult.ts:M99" });
      expect(result.exitCode).toBe(2);
      expect(result.packages[0]?.status).toBe("refused");
      expect(Array.join(result.packages[0]?.problems ?? [], "\n")).toContain("matched no mutant");
    },
    E2E_TIMEOUT_MS,
  );
});

describe("starship oracle judges the report the engine writes", () => {
  test("fails on an empty baseline, which ran none of the oracle files", async () => {
    const root = scratch.make();
    const pkg = adultPackage(root);
    const result = await fakeRun(
      root,
      pkg,
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          baseline: [],
          results: [],
        }),
      ),
    );
    expect(result.exitCode).toBe(1);
    expect(result.packages[0]?.failures).toMatchObject([
      { file: "src/adult.oracle.test.ts", kind: "missing" },
    ]);
  });

  test("fails on a provisional report even when no baseline entry names a failure", async () => {
    const root = scratch.make();
    const pkg = adultPackage(root);
    const result = await fakeRun(
      root,
      pkg,
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          provisional: true,
          baseline: [{ file: "src/adult.oracle.test.ts", passed: 3, failed: 0, skipped: 0 }],
          results: [{ id: "adult.ts:M1", outcome: "killed" }],
        }),
      ),
    );
    expect(result.exitCode).toBe(1);
    expect(Array.join(result.packages[0]?.problems ?? [], "\n")).toContain("provisional");
  });

  test("never reads a stale results.json from an earlier run in the same --out", async () => {
    const root = scratch.make();
    const pkg = adultPackage(root);
    const passing = Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        baseline: [{ file: "src/adult.oracle.test.ts", passed: 3, failed: 0, skipped: 0 }],
        results: [{ id: "adult.ts:M1", outcome: "killed" }],
      }),
    );
    expect((await fakeRun(root, pkg, passing)).exitCode).toBe(0);
    const silent = await fakeRun(root, pkg);
    expect(silent.exitCode).toBe(3);
    expect(silent.packages[0]?.status).toBe("error");
    expect(Array.join(silent.packages[0]?.problems ?? [], "\n")).toContain(
      "results.json is unreadable",
    );
  });

  test("reports a results.json that is not a gap report as a package error", async () => {
    const root = scratch.make();
    const pkg = adultPackage(root);
    const result = await fakeRun(root, pkg, "{ not json");
    expect(result.exitCode).toBe(3);
    expect(Array.join(result.packages[0]?.problems ?? [], "\n")).toContain("is not a gap report");
  });
});
