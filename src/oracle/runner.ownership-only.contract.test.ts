import { Array, Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  fixturePackage,
  lines,
  run,
  scratchDirs,
  writeFiles,
} from "./runner.testkit.ts";
import type { OraclePackageReport, StrictOwnership } from "./runner.ts";
import { runOracle } from "./runner.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const NAME = "@fixture/adult";

const THROUGH_HELPERS = lines(
  'import { atLeast } from "./limits.ts";',
  "function toYears(age: number): number {",
  "  return age + 0;",
  "}",
  "const LIMIT = 18;",
  "export function isAdult(age: number): boolean {",
  "  return atLeast(toYears(age), LIMIT);",
  "}",
);

const LIMITS = lines(
  "export function atLeast(value: number, limit: number): boolean {",
  "  return value >= limit;",
  "}",
);

const DECLARED = lines(
  'import { Schema } from "effect";',
  "export const Age = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 120 }));",
  "export const Person = Schema.Struct({ age: Age });",
);

const SENIOR = lines(
  "export function isSenior(age: number): boolean {",
  "  return age >= 65;",
  "}",
);

const ORPHAN = lines("export function double(value: number): number {", "  return value * 2;", "}");

const FILES = {
  "src/adult.ts": THROUGH_HELPERS,
  "src/limits.ts": LIMITS,
  "src/person.ts": DECLARED,
  "src/adult.oracle.test.ts": adultOracle(),
};

const packageOf = (files: Readonly<Record<string, string>> = {}): string =>
  fixturePackage(scratch.make(), NAME, { ...FILES, ...files });

const strictly = (strictness: StrictOwnership): ReadonlyMap<string, StrictOwnership> =>
  new Map([[NAME, strictness]]);

const EVERYTHING = strictly({ exclude: [], isStrictKind: true });

const ownershipOf = async (cwd: string, strictPackages = EVERYTHING) => {
  const { io, stdout } = capture();
  const { exitCode, packages } = await runOracle({ cwd, io, strictPackages, ownershipOnly: true });
  return { exitCode, packages, report: packages[0], stdout: stdout() };
};

const verdictOf = (report: OraclePackageReport | undefined) => ({
  unowned: report?.unowned,
  excludedUnowned: report?.excludedUnowned,
  unownedFunctions: report?.unownedFunctions,
});

describe("starship oracle --ownership-only", () => {
  test("passes a package whose helpers, constants, and imports an owned function reaches, and whose schemas are declarative", async () => {
    const pkg = packageOf();
    const { exitCode, report, stdout } = await ownershipOf(pkg);
    expect(report?.problems).toEqual([]);
    expect(exitCode).toBe(0);
    expect(report).toMatchObject({
      status: "passed",
      ownershipOnly: true,
      strictOwnership: true,
      unowned: 0,
      report: null,
    });
    expect(stdout).toContain("ownership only, no test or mutant ran");
  });

  test("fails on a function no oracle owns, on a file no oracle owns, and names both", async () => {
    const pkg = packageOf({
      "src/adult.ts": `${THROUGH_HELPERS}\n${SENIOR}`,
      "src/orphan.ts": ORPHAN,
    });
    const { exitCode, report, stdout } = await ownershipOf(pkg);
    expect(exitCode).toBe(1);
    expect(report?.unownedFunctions).toEqual(["src/adult.ts#isSenior", "src/orphan.ts#double"]);
    expect(stdout).toContain("to the waiveOwnership of a temporary sunsets.yaml entry");
    expect(stdout).not.toContain("the rule's exclude");
  });

  test("points a package that a strict rule selects at the rule's exclude, and leaves out what the rule excludes", async () => {
    const pkg = packageOf({ "src/orphan.ts": ORPHAN, "src/http/get.ts": ORPHAN });
    const partly = await ownershipOf(pkg, strictly({ exclude: ["src/http"] }));
    expect(partly.exitCode).toBe(1);
    expect(partly.report?.unownedFunctions).toEqual(["src/orphan.ts#double"]);
    expect(partly.report?.excludedUnowned).toBeGreaterThan(0);
    expect(partly.stdout).toContain("add its file to the rule's exclude");

    const whole = await ownershipOf(pkg, strictly({ exclude: ["src/http", "src/orphan.ts"] }));
    expect(whole.exitCode).toBe(0);
  });

  test("leaves out an excluded path with literal brackets, by file and by directory", async () => {
    const pkg = packageOf({
      "src/users/[userId]/get.ts": ORPHAN,
      "src/users/other/get.ts": ORPHAN,
    });
    for (const path of ["src/users/[userId]/get.ts", "src/users/[userId]"]) {
      const { report } = await ownershipOf(pkg, strictly({ exclude: [path] }));
      expect(report?.unownedFunctions).toEqual(["src/users/other/get.ts#double"]);
    }
  });

  test("runs no oracle file, so a law that fails or throws on load does not change its answer", async () => {
    const marker = "ran.txt";
    const pkg = packageOf({
      "src/adult.oracle.test.ts": lines(
        'import { writeFileSync } from "node:fs";',
        `writeFileSync(${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(marker))}, "");`,
        adultOracle({ minorAge: 40 }),
        'throw new Error("loaded");',
      ),
    });
    expect((await ownershipOf(pkg)).exitCode).toBe(0);
    expect(existsSync(join(pkg, marker))).toBe(false);
  });

  test("answers for strict packages only, and says so when there is none", async () => {
    const pkg = packageOf({ "src/orphan.ts": ORPHAN });
    const lenient = await ownershipOf(pkg, new Map());
    expect(lenient.exitCode).toBe(0);
    expect(lenient.stdout).toBe(
      "starship oracle: no package has strict ownership, nothing to check\n",
    );
  });

  test("refuses an owns entry that names no function, as a full run does", async () => {
    const pkg = packageOf({
      "src/adult.oracle.test.ts": adultOracle({ owns: "src/adult.ts#gone" }),
    });
    const { exitCode, report } = await ownershipOf(pkg);
    expect(exitCode).toBe(2);
    expect(report?.status).toBe("refused");
    expect(Array.join(report?.problems ?? [], "\n")).toContain(
      "owns entry src/adult.ts#gone names no function in src/adult.ts",
    );
  });

  test("answers for every strict package of a workspace, each with its own oracles", async () => {
    const root = scratch.make();
    writeFiles(root, {
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "root",
          private: true,
          workspaces: ["packages/*"],
        }),
      ),
    });
    fixturePackage(join(root, "packages/a"), "@fixture/a", FILES);
    fixturePackage(join(root, "packages/b"), "@fixture/b", { ...FILES, "src/orphan.ts": ORPHAN });
    fixturePackage(join(root, "packages/c"), "@fixture/c", { "src/orphan.ts": ORPHAN });
    fixturePackage(join(root, "packages/d"), "@fixture/d", { "src/orphan.ts": ORPHAN });
    const strict = { exclude: [], isStrictKind: true };
    const { exitCode, packages } = await ownershipOf(
      root,
      new Map(Array.map(["@fixture/a", "@fixture/b", "@fixture/c"], (name) => [name, strict])),
    );
    expect(exitCode).toBe(1);
    expect(
      Array.map(packages, ({ name, status, sources }) => [name, status, sources.length]),
    ).toEqual([
      ["@fixture/a", "passed", 3],
      ["@fixture/b", "failed", 4],
      ["@fixture/c", "failed", 1],
      ["@fixture/d", "skipped", 0],
    ]);
  });

  test(
    "finds exactly the unowned functions and mutants that a full run finds",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), NAME, {
        ...FILES,
        "src/adult.ts": `${THROUGH_HELPERS}\n${SENIOR}`,
        "src/orphan.ts": ORPHAN,
        "src/http/get.ts": ORPHAN,
        "src/checked.ts": lines(
          'import { Schema } from "effect";',
          "export const limited = (maximum: number) => {",
          "  const least = maximum - 1;",
          "  return Schema.Int.check(Schema.isBetween({ minimum: least, maximum }));",
          "};",
        ),
        "src/table.ts": lines(
          "export const TABLE = { a: (n: number): number => n + 1, b: 2 * 3 };",
          "export const pick = (key: 'a'): number => TABLE[key](1);",
        ),
      });
      const strictPackages = strictly({ exclude: ["src/http"], isStrictKind: true });
      const full = await run(root, {
        cwd: pkg,
        io: capture().io,
        strictPackages,
        allowGaps: true,
      });
      const { report } = await ownershipOf(pkg, strictPackages);
      expect(full.packages[0]?.failures).toEqual([]);
      expect(full.packages[0]?.unownedFunctions).toContain("src/checked.ts#limited");
      expect(verdictOf(report)).toEqual(verdictOf(full.packages[0]));
    },
    E2E_TIMEOUT_MS,
  );
});
