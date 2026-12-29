import { Array, Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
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
  writeFiles,
} from "./runner.testkit.ts";
import { workspacePackageDirs } from "./runner.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const ADULT_FROM_FILE = lines(
  'import { readFileSync } from "node:fs";',
  "export function isAdult(age: number): boolean {",
  '  return age >= Number(readFileSync("limit.txt", "utf8"));',
  "}",
);

const manifest = (name: string): string =>
  Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name, private: true }),
  );

const PASSING = {
  results: Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      baseline: [{ file: "src/adult.oracle.test.ts", passed: 3 }],
      results: [{ id: "adult.ts:M1", outcome: "killed" }],
    }),
  ),
};

describe("workspacePackageDirs", () => {
  test("reads { packages }, trims patterns, drops negated directories with their subtrees, and names a symlinked member once", () => {
    const root = scratch.make();
    writeFiles(root, {
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "root",
          private: true,
          workspaces: {
            packages: [" ./packages/** ", "!packages/excluded/", "elsewhere/*", "linked/*"],
          },
        }),
      ),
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
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "root",
          private: true,
          workspaces: ["packages/*"],
        }),
      ),
      "outside/real/package.json": manifest("real"),
    });
    mkdirSync(join(root, "packages"));
    symlinkSync(join(root, "outside", "real"), join(root, "packages", "real"), "dir");
    expect(workspacePackageDirs(root)).toEqual([join(root, "packages", "real")]);
  });

  test('never names the workspace root, even for ["**"]', () => {
    const root = scratch.make();
    writeFiles(root, {
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "root",
          private: true,
          workspaces: ["**"],
        }),
      ),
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
    const result = await run(root, {
      cwd: join(solo, "src"),
      targets: ["@x/solo"],
      io: capture().io,
      fake: PASSING,
    });
    expect(result.exitCode).toBe(0);
    expect(Array.map(result.packages, (report) => [report.name, report.package])).toEqual([
      ["@x/solo", solo],
    ]);
  });

  test("gives packages whose names make the same slug, and an unnamed package, report directories of their own", async () => {
    const root = scratch.make();
    const workspace = join(root, "repo");
    writeFiles(workspace, {
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "repo",
          private: true,
          workspaces: ["packages/*"],
        }),
      ),
    });
    const files = { "src/adult.ts": ADULT, "src/adult.oracle.test.ts": adultOracle() };
    fixturePackage(join(workspace, "packages", "one"), "@x/same", files);
    fixturePackage(join(workspace, "packages", "two"), "x+same", files);
    const result = await run(root, {
      cwd: workspace,
      io: capture().io,
      fake: PASSING,
    });
    expect(result.exitCode).toBe(0);
    expect(Array.map(result.packages, (report) => report.out)).toEqual([
      join(root, "out", "x+same"),
      join(root, "out", "x+same-2"),
    ]);

    const unnamed = join(root, "unnamed");
    fixturePackage(unnamed, "placeholder", files);
    writeFileSync(
      join(unnamed, "package.json"),
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ private: true }),
      ),
    );
    const alone = await run(root, { cwd: unnamed, io: capture().io, fake: PASSING });
    expect(alone.packages[0]?.out).toBe(join(root, "out", "package"));
  });

  test(
    "runs each package of a workspace in its own directory",
    async () => {
      const root = scratch.make();
      const workspace = join(root, "repo");
      writeFiles(workspace, {
        "package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "repo",
            private: true,
            workspaces: ["packages/*"],
          }),
        ),
      });
      for (const [name, limit] of [
        ["right", "18"],
        ["wrong", "17"],
      ] as const) {
        fixturePackage(join(workspace, "packages", name), `@fixture/${name}`, {
          "limit.txt": limit,
          "src/adult.ts": ADULT_FROM_FILE,
          "src/adult.oracle.test.ts": adultOracle(),
        });
      }
      const result = await run(root, { cwd: workspace, io: capture().io });
      expect(Array.map(result.packages, ({ name, status }) => [name, status])).toEqual([
        ["@fixture/right", "passed"],
        ["@fixture/wrong", "failed"],
      ]);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "resolves multi-entry workspace dependencies imported by single-entry workspace bundles",
    async () => {
      const root = scratch.make();
      const modelDir = join(root, "packages", "model");
      const wireDir = join(root, "packages", "wire");
      const appDir = join(root, "apps", "app");
      writeFiles(root, {
        "package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "repo",
            private: true,
            workspaces: ["packages/*", "apps/*"],
          }),
        ),
        "packages/model/package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "@fixture/model",
            type: "module",
            exports: {
              ".": "./src/index.ts",
              "./split": "./src/split.ts",
            },
          }),
        ),
        "packages/model/src/index.ts": "export const MIN_AGE = 18;\n",
        "packages/model/src/split.ts": "export const bonus = (n: number): number => n + 0;\n",
        "packages/wire/package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "@fixture/wire",
            type: "module",
            exports: { ".": "./src/index.ts" },
            dependencies: { "@fixture/model": "workspace:*" },
          }),
        ),
        "packages/wire/src/index.ts": Array.join(
          [
            'import { MIN_AGE } from "@fixture/model";',
            'import { bonus } from "@fixture/model/split";',
            "export const threshold = (): number => bonus(MIN_AGE);",
            "",
          ],
          "\n",
        ),
      });
      fixturePackage(appDir, "@fixture/app", {
        "package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "@fixture/app",
            private: true,
            type: "module",
            dependencies: { "@fixture/wire": "workspace:*" },
          }),
        ),
        "src/adult.ts": Array.join(
          [
            'import { threshold } from "@fixture/wire";',
            "export const isAdult = (age: number): boolean => age >= threshold();",
            "",
          ],
          "\n",
        ),
        "src/adult.oracle.test.ts": adultOracle(),
      });
      mkdirSync(join(wireDir, "node_modules", "@fixture"), { recursive: true });
      symlinkSync(modelDir, join(wireDir, "node_modules", "@fixture", "model"), "dir");
      mkdirSync(join(appDir, "node_modules", "@fixture"), { recursive: true });
      symlinkSync(wireDir, join(appDir, "node_modules", "@fixture", "wire"), "dir");

      const output = capture();
      const result = await run(root, { cwd: appDir, io: output.io });
      expect(result.exitCode, output.stdout()).toBe(0);
      expect(result.packages[0]?.gaps).toEqual([]);
    },
    E2E_TIMEOUT_MS,
  );
});
