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
} from "./runner-fixtures.ts";

const scratch = scratchDirs();

const withoutEsbuild = (name: string): boolean => name !== "esbuild";

afterEach(() => {
  scratch.dispose();
});

describe("runOracle refuses a package or fails its oracle before judging mutants", () => {
  test(
    "fails when a calibration's wrong answer passes the check",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": adultOracle({ corrupt: "o.value" }),
      });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(1);
      expect(result.packages[0]?.provisional).toBe(true);
      expect(result.packages[0]?.failures.map((failure) => [failure.kind, failure.test])).toEqual([
        ["calibration", "adult-at-eighteen > calibration: flipped answer"],
      ]);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "does not resolve a package the host left undeclared for production code, only the oracle toolchain",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": lines(
          'import { createRequire } from "node:module";',
          "const load = createRequire(import.meta.url);",
          'export const bench: unknown = load("tinybench");',
          ADULT,
        ),
        "src/adult.oracle.test.ts": adultOracle(),
      });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(1);
      expect(result.packages[0]?.failures).toMatchObject([
        { file: "src/adult.oracle.test.ts", kind: "load" },
      ]);
      expect(result.packages[0]?.failures[0]?.detail).toContain("Cannot find module 'tinybench'");
    },
    E2E_TIMEOUT_MS,
  );

  test("refuses a package with no source to mutate, before starting oracle-gaps", async () => {
    const root = scratch.make();
    const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
      "lib/adult.oracle.test.ts": adultOracle({ owns: "lib/missing.ts#isAdult" }),
    });
    const result = await run(root, {
      cwd: pkg,
      io: capture().io,
      node: join(root, "no-such-node"),
    });
    expect(result.exitCode).toBe(2);
    expect(result.packages[0]?.status).toBe("refused");
    expect(result.packages[0]?.problems[0]).toContain("no source to mutate");
  });

  test("refuses to run oracle files without the oracle peers, naming the install command, and checks a package without oracle files anyway", async () => {
    const root = scratch.make();
    const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
      "src/adult.ts": ADULT,
      "src/adult.oracle.test.ts": adultOracle(),
    });
    const said: Array<string> = [];
    const refused = await run(root, {
      cwd: pkg,
      io: capture((text) => said.push(text)).io,
      peerInstalled: withoutEsbuild,
    });
    expect(refused).toEqual({ exitCode: 2, packages: [] });
    expect(said.join("")).toContain("starship oracle: esbuild is not installed.");
    expect(said.join("")).toContain("  bun add --dev --exact @tanstack/oracles@");

    const plain = fixturePackage(join(root, "plain"), "@fixture/plain", { "src/adult.ts": ADULT });
    const captured = capture();
    const skipped = await run(root, { cwd: plain, io: captured.io, peerInstalled: () => false });
    expect(skipped.exitCode).toBe(0);
    expect(captured.stdout()).toContain("no *.oracle.test.ts files found, nothing to check");
  });

  test("refuses a target that is neither a package directory nor a workspace package name", async () => {
    const root = scratch.make();
    const result = await run(root, { cwd: root, targets: ["@fixture/unknown"], io: capture().io });
    expect(result.exitCode).toBe(2);
    expect(result.packages[0]?.problems[0]).toContain("@fixture/unknown");
  });
});
