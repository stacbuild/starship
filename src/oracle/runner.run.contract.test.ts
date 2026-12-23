import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ADULT,
  BUN_STYLE_TEST,
  CLAMP,
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  clampOracle,
  fixturePackage,
  run,
  scratchDirs,
} from "./runner.testkit.ts";
import { GENERATED_CONFIG } from "./runner.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const ciRun = (id: string) => ({
  GITHUB_ENV: `/tmp/set_env_${id}`,
  GITHUB_RUN_ID: id,
  HCA_CLOUD_PROVIDER: `cloud-${id}`,
  RUNNER_TRACKING_ID: id,
});

describe("runOracle end to end", () => {
  test(
    "passes a clean oracle in a package whose package.json declares no vitest",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": adultOracle(),
        "src/adult.test.ts": BUN_STYLE_TEST,
      });
      const manifest: unknown = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
      expect(JSON.stringify(manifest)).not.toContain("vitest");
      expect(existsSync(join(pkg, "node_modules", "vitest"))).toBe(false);

      const output = capture();
      const result = await run(root, { cwd: pkg, io: output.io });

      expect(result.exitCode).toBe(0);
      const [report] = result.packages;
      expect(report?.status).toBe("passed");
      expect(report?.oracleFiles).toEqual(["src/adult.oracle.test.ts"]);
      expect(report?.sources).toEqual(["src/adult.ts"]);
      expect(report?.failures).toEqual([]);
      expect(report?.gaps).toEqual([]);
      expect(report?.unowned).toBe(0);
      expect(report?.mutants).toBeGreaterThan(0);
      expect(report?.killed).toBe(report?.mutants);
      expect(existsSync(report?.report ?? "")).toBe(true);
      expect(existsSync(join(pkg, GENERATED_CONFIG))).toBe(true);
      expect(output.stdout()).toContain("✓ starship oracle @fixture/adult: passed");
      expect(output.stdout()).not.toContain("UNRESOLVED_IMPORT");
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "fails on surviving mutants and lists each gap, unless --allow-gaps asks only for the report",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "clamp"), "@fixture/clamp", {
        "src/clamp.ts": CLAMP,
        "src/clamp.oracle.test.ts": clampOracle(),
      });

      const strict = await run(root, { cwd: pkg, io: capture().io });
      expect(strict.exitCode).toBe(1);
      const report = strict.packages[0];
      expect(report?.status).toBe("failed");
      expect(report?.failures).toEqual([]);
      expect(report?.gaps.map((gap) => [gap.outcome, gap.original, gap.replacement])).toEqual([
        ["survived", "<", "<="],
        ["survived", ">", ">="],
      ]);

      const exploring = await run(root, { cwd: pkg, io: capture().io, allowGaps: true });
      expect(exploring.exitCode).toBe(0);
      expect(exploring.packages[0]?.status).toBe("passed");
      expect(exploring.packages[0]?.gaps).toHaveLength(2);
    },
    E2E_TIMEOUT_MS,
  );

  test("exits 0 without starting oracle-gaps when the package has no oracle files", async () => {
    const root = scratch.make();
    const pkg = fixturePackage(join(root, "plain"), "@fixture/plain", {
      "src/adult.ts": ADULT,
      "src/adult.test.ts": BUN_STYLE_TEST,
    });
    const output = capture();
    const result = await run(root, { cwd: pkg, io: output.io, node: join(root, "no-such-node") });
    expect(result.exitCode).toBe(0);
    expect(result.packages[0]?.status).toBe("skipped");
    expect(output.stdout()).toContain("no *.oracle.test.ts files");
  });

  test("reports an --out path that is a file as a package error, including in --json", async () => {
    const root = scratch.make();
    const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
      "src/adult.ts": ADULT,
      "src/adult.oracle.test.ts": adultOracle(),
    });
    writeFileSync(join(root, "out"), "not a directory");
    const output = capture();
    const result = await run(root, {
      cwd: pkg,
      json: true,
      io: output.io,
      node: join(root, "no-such-node"),
    });
    expect(result.exitCode).toBe(3);
    expect(result.packages[0]?.status).toBe("error");
    expect(result.packages[0]?.problems[0]).toContain("cannot prepare the report directory");
    expect(JSON.parse(output.stdout())).toMatchObject({ exitCode: 3 });
  });

  test(
    "reuses the evidence cache across unchanged runs, even when a CI run changes its own variables",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": adultOracle(),
      });

      const first = await run(root, {
        cwd: pkg,
        io: capture().io,
        engine: "node",
        env: ciRun("1"),
      });
      expect(first.exitCode).toBe(0);
      const generated = join(pkg, GENERATED_CONFIG);
      const before = statSync(generated).mtimeMs;

      const second = await run(root, {
        cwd: pkg,
        io: capture().io,
        engine: "node",
        env: ciRun("2"),
      });
      expect(second.exitCode).toBe(0);
      expect(statSync(generated).mtimeMs).toBe(before);
      const reportPath = second.packages[0]?.report;
      expect(reportPath).toBeDefined();
      const resultsPath = join(reportPath ?? "", "..", "results.json");
      const results: unknown = JSON.parse(readFileSync(resultsPath, "utf8"));
      expect(results).toMatchObject({
        evidence: {
          computed: 0,
        },
      });
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "reuses the evidence cache when an edit adds mutants to a file no oracle loads",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/aaa.ts": CLAMP,
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": adultOracle(),
      });
      const first = await run(root, { cwd: pkg, io: capture().io, engine: "node" });
      expect(first.exitCode).toBe(0);
      writeFileSync(join(pkg, "src/aaa.ts"), `${CLAMP}${ADULT}`);
      const second = await run(root, { cwd: pkg, io: capture().io, engine: "node" });
      expect(second.packages[0]?.unowned).toBeGreaterThan(first.packages[0]?.unowned ?? 0);
      const results: unknown = JSON.parse(
        readFileSync(join(second.packages[0]?.report ?? "", "..", "results.json"), "utf8"),
      );
      expect(results).toMatchObject({ evidence: { computed: 0 } });
    },
    E2E_TIMEOUT_MS,
  );
});
