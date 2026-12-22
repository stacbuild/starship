import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ADULT,
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  fakeNode,
  fixturePackage,
  lines,
  run,
  scratchDirs,
  skippedOracle,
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

function fakeRun(root: string, pkg: string, report: string | undefined) {
  const args = join(root, "args.txt");
  const results = join(root, "results.json");
  if (report !== undefined) {
    writeFileSync(results, report);
  }
  const env =
    report === undefined
      ? { ORACLE_FAKE_ARGS: args }
      : { ORACLE_FAKE_ARGS: args, ORACLE_FAKE_RESULTS: results };
  return run(root, { cwd: pkg, io: capture().io, node: fakeNode(root), env });
}

describe("starship oracle reconciles the baseline with the discovered oracle files", () => {
  test(
    "fails on an oracle file whose every test is skipped",
    async () => {
      const root = scratch.make();
      const pkg = adultPackage(root, { "src/skipped.oracle.test.ts": skippedOracle() });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(1);
      expect(result.packages[0]?.failures).toMatchObject([
        { file: "src/skipped.oracle.test.ts", kind: "empty" },
      ]);
      expect(result.packages[0]?.failures[0]?.detail).toContain("skipped");
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "fails when a custom --config leaves out a discovered oracle file, even a failing one",
    async () => {
      const root = scratch.make();
      const pkg = adultPackage(root, {
        "src/failing.oracle.test.ts": adultOracle({ id: "never-runs", corrupt: "o.value" }),
        "oracle.config.mjs": lines(
          'export default { test: { include: ["src/adult.oracle.test.ts"], environment: "node" } };',
        ),
      });
      const result = await run(root, { cwd: pkg, io: capture().io, config: "oracle.config.mjs" });
      expect(result.exitCode).toBe(1);
      expect(result.packages[0]?.failures).toMatchObject([
        { file: "src/failing.oracle.test.ts", kind: "missing" },
      ]);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "refuses, through oracle-gaps, an owns entry that names a missing file",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": adultOracle({ owns: "src/missing.ts#isAdult" }),
      });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(2);
      expect(result.packages[0]?.status).toBe("refused");
      expect(result.packages[0]?.problems.join("\n")).toContain("src/missing.ts");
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
      expect(result.packages[0]?.problems.join("\n")).toContain("matched no mutant");
    },
    E2E_TIMEOUT_MS,
  );
});

describe("starship oracle judges the report oracle-gaps writes", () => {
  test("fails on an empty baseline, which ran none of the oracle files", async () => {
    const root = scratch.make();
    const pkg = adultPackage(root);
    const result = await fakeRun(root, pkg, JSON.stringify({ baseline: [], results: [] }));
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
      JSON.stringify({
        provisional: true,
        baseline: [{ file: "src/adult.oracle.test.ts", passed: 3, failed: 0, skipped: 0 }],
        results: [{ id: "adult.ts:M1", outcome: "killed" }],
      }),
    );
    expect(result.exitCode).toBe(1);
    expect(result.packages[0]?.problems.join("\n")).toContain("provisional");
  });

  test("never reads a stale results.json from an earlier run in the same --out", async () => {
    const root = scratch.make();
    const pkg = adultPackage(root);
    const passing = JSON.stringify({
      baseline: [{ file: "src/adult.oracle.test.ts", passed: 3, failed: 0, skipped: 0 }],
      results: [{ id: "adult.ts:M1", outcome: "killed" }],
    });
    expect((await fakeRun(root, pkg, passing)).exitCode).toBe(0);
    const silent = await fakeRun(root, pkg, undefined);
    expect(silent.exitCode).toBe(3);
    expect(silent.packages[0]?.status).toBe("error");
    expect(silent.packages[0]?.problems.join("\n")).toContain("results.json is unreadable");
  });

  test("reports a results.json that is not a gap report as a package error", async () => {
    const root = scratch.make();
    const pkg = adultPackage(root);
    const result = await fakeRun(root, pkg, "{ not json");
    expect(result.exitCode).toBe(3);
    expect(result.packages[0]?.problems.join("\n")).toContain("is not a gap report");
  });
});
