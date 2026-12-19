import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ADULT,
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  fakeNode,
  fixturePackage,
  run,
  scratchDirs,
  writeFiles,
} from "./runner-fixtures.ts";
import { workspacePackageDirs } from "./runner.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const manifest = (name: string): string => JSON.stringify({ name, private: true });

describe("workspacePackageDirs", () => {
  test("reads { packages }, trims patterns, drops negated directories with their subtrees, and names a symlinked member once", () => {
    const root = scratch.make();
    writeFiles(root, {
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: {
          packages: [" ./packages/** ", "!packages/excluded/", "elsewhere/*", "linked/*"],
        },
      }),
      "packages/a/package.json": manifest("a"),
      "packages/excluded/package.json": manifest("excluded"),
      "packages/excluded/nested/package.json": manifest("nested"),
      "packages/a/node_modules/dep/package.json": manifest("dep"),
      "elsewhere/real/package.json": manifest("real"),
    });
    mkdirSync(join(root, "linked"));
    symlinkSync(join(root, "elsewhere", "real"), join(root, "linked", "real"), "dir");
    symlinkSync(join(root, "elsewhere", "real"), join(root, "packages", "alias"), "dir");
    expect(workspacePackageDirs(root)).toEqual([
      join(root, "elsewhere", "real"),
      join(root, "packages", "a"),
    ]);
  });

  test("finds a member reached only through a symlink", () => {
    const root = scratch.make();
    writeFiles(root, {
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
      "outside/real/package.json": manifest("real"),
    });
    mkdirSync(join(root, "packages"));
    symlinkSync(join(root, "outside", "real"), join(root, "packages", "real"), "dir");
    expect(workspacePackageDirs(root)).toEqual([join(root, "packages", "real")]);
  });

  test('never names the workspace root, even for ["**"]', () => {
    const root = scratch.make();
    writeFiles(root, {
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["**"] }),
      "a/package.json": manifest("a"),
      "node_modules/dep/package.json": manifest("dep"),
    });
    expect(workspacePackageDirs(root)).toEqual([join(root, "a")]);
  });
});

describe("starship oracle across packages", () => {
  test(
    "runs only a parent package's own oracle files, never those of a nested child package",
    async () => {
      const root = scratch.make();
      const parent = fixturePackage(join(root, "parent"), "@fixture/parent", {
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": adultOracle(),
      });
      fixturePackage(join(parent, "packages", "child"), "@fixture/child", {
        "src/adult.ts": ADULT,
        "src/child.oracle.test.ts": adultOracle({ id: "child-law", corrupt: "o.value" }),
      });
      const result = await run(root, { cwd: parent, io: capture().io });
      expect(result.exitCode).toBe(0);
      expect(result.packages[0]?.oracleFiles).toEqual(["src/adult.oracle.test.ts"]);
    },
    E2E_TIMEOUT_MS,
  );

  test("finds a single-package repository's root package by its name from a directory inside it", async () => {
    const root = scratch.make();
    const solo = fixturePackage(join(root, "solo"), "@x/solo", {
      "src/adult.ts": ADULT,
      "src/adult.oracle.test.ts": adultOracle(),
    });
    writeFileSync(
      join(root, "results.json"),
      JSON.stringify({
        baseline: [{ file: "src/adult.oracle.test.ts", passed: 3 }],
        results: [{ id: "adult.ts:M1", outcome: "killed" }],
      }),
    );
    const result = await run(root, {
      cwd: join(solo, "src"),
      targets: ["@x/solo"],
      io: capture().io,
      node: fakeNode(root),
      env: { FAKE_ARGS: join(root, "args.txt"), FAKE_RESULTS: join(root, "results.json") },
    });
    expect(result.exitCode).toBe(0);
    expect(result.packages.map((report) => [report.name, report.package])).toEqual([
      ["@x/solo", solo],
    ]);
  });

  test("gives packages whose names make the same slug, and an unnamed package, report directories of their own", async () => {
    const root = scratch.make();
    const workspace = join(root, "repo");
    writeFiles(workspace, {
      "package.json": JSON.stringify({ name: "repo", private: true, workspaces: ["packages/*"] }),
    });
    const files = { "src/adult.ts": ADULT, "src/adult.oracle.test.ts": adultOracle() };
    fixturePackage(join(workspace, "packages", "one"), "@x/same", files);
    fixturePackage(join(workspace, "packages", "two"), "x+same", files);
    writeFileSync(
      join(root, "results.json"),
      JSON.stringify({
        baseline: [{ file: "src/adult.oracle.test.ts", passed: 3 }],
        results: [{ id: "adult.ts:M1", outcome: "killed" }],
      }),
    );
    const env = { FAKE_ARGS: join(root, "args.txt"), FAKE_RESULTS: join(root, "results.json") };
    const result = await run(root, {
      cwd: workspace,
      io: capture().io,
      node: fakeNode(root),
      env,
    });
    expect(result.exitCode).toBe(0);
    expect(result.packages.map((report) => report.out)).toEqual([
      join(root, "out", "x+same"),
      join(root, "out", "x+same-2"),
    ]);

    const unnamed = join(root, "unnamed");
    fixturePackage(unnamed, "placeholder", files);
    writeFileSync(join(unnamed, "package.json"), JSON.stringify({ private: true }));
    const alone = await run(root, { cwd: unnamed, io: capture().io, node: fakeNode(root), env });
    expect(alone.packages[0]?.out).toBe(join(root, "out", "package"));
  });
});
