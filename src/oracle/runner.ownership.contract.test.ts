import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ADULT,
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  clampOracle,
  fakeNode,
  fixturePackage,
  lines,
  run,
  scratchDirs,
  writeFiles,
} from "./runner.testkit.ts";
import { ownedSources, ownsDeclared } from "./owns.ts";
import type { StrictOwnership } from "./runner.ts";
import { defaultSources } from "./runner.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const CLAMP_THROUGH_HELPER = lines(
  'import { lowest } from "./bounds.ts";',
  "",
  "export function clamp(value: number, low: number, high: number): number {",
  "  if (value > high) {",
  "    return high;",
  "  }",
  "  return lowest(value, low);",
  "}",
);

const BOUNDS = lines(
  "export function lowest(value: number, low: number): number {",
  "  if (value < low) {",
  "    return low;",
  "  }",
  "  return value;",
  "}",
);

const SENIOR = lines(
  "export function isSenior(age: number): boolean {",
  "  return age >= 65;",
  "}",
);

const ORPHAN = lines("export function double(value: number): number {", "  return value * 2;", "}");

function partlyOwned(root: string): string {
  return fixturePackage(join(root, "adult"), "@fixture/adult", {
    "src/adult.ts": `${ADULT}\n${SENIOR}`,
    "src/orphan.ts": ORPHAN,
    "src/adult.oracle.test.ts": adultOracle(),
  });
}

describe("starship oracle mutates the owned call tree across files", () => {
  test(
    "finds a surviving mutant in a helper file that the owned function calls, without --source",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "clamp"), "@fixture/clamp", {
        "src/clamp.ts": CLAMP_THROUGH_HELPER,
        "src/bounds.ts": BOUNDS,
        "src/clamp.oracle.test.ts": clampOracle(),
      });
      const result = await run(root, { cwd: pkg, io: capture().io });
      const report = result.packages[0];
      expect(result.exitCode).toBe(1);
      expect(report?.sources).toEqual(["src/bounds.ts", "src/clamp.ts"]);
      expect(
        report?.gaps.map((gap) => [gap.source, gap.outcome, gap.original, gap.replacement]),
      ).toContainEqual(["src/bounds.ts", "survived", "<", "<="]);
      expect(report?.unowned).toBe(0);
    },
    E2E_TIMEOUT_MS,
  );
});

describe("starship oracle --source", () => {
  test(
    "judges the named source with its own oracle files and does not ask for the others",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "both"), "@fixture/both", {
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": adultOracle(),
        "src/clamp.ts": CLAMP_THROUGH_HELPER,
        "src/bounds.ts": BOUNDS,
        "src/clamp.oracle.test.ts": clampOracle(),
      });
      const result = await run(root, { cwd: pkg, io: capture().io, sources: ["./src/adult.ts"] });
      expect(result.packages[0]?.failures).toEqual([]);
      expect(result.exitCode).toBe(0);
    },
    E2E_TIMEOUT_MS,
  );
});

describe("--strict-ownership", () => {
  test(
    "warns about unowned functions and orphan files by default, and fails on them when strict",
    async () => {
      const root = scratch.make();
      const pkg = partlyOwned(root);

      const output = capture();
      const lenient = await run(root, { cwd: pkg, io: output.io });
      const report = lenient.packages[0];
      expect(lenient.exitCode).toBe(0);
      expect(report?.status).toBe("passed");
      expect(report?.unowned).toBeGreaterThan(0);
      expect(report?.unownedFunctions).toEqual(["src/adult.ts#isSenior", "src/orphan.ts#double"]);
      expect((report?.killed ?? 0) + (report?.gaps.length ?? 0) + (report?.unowned ?? 0)).toBe(
        report?.mutants ?? -1,
      );
      expect(output.stdout()).toContain("warning:");

      const strict = await run(root, { cwd: pkg, io: capture().io, strictOwnership: true });
      expect(strict.exitCode).toBe(1);
      expect(strict.packages[0]?.status).toBe("failed");
      expect(strict.packages[0]?.unowned).toBe(report?.unowned);
      expect(strict.packages[0]?.problems.join("\n")).toContain(
        `--strict-ownership: ${report?.unowned ?? 0} mutant(s)`,
      );
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "counts an authored mutant that lands in unowned code as a gap, not a warning",
    async () => {
      const root = scratch.make();
      const pkg = partlyOwned(root);
      writeFiles(root, {
        "mutants/orphan.json": JSON.stringify({
          id: "double-to-triple",
          source: "src/orphan.ts",
          find: "value * 2",
          replace: "value * 3",
          intent: "triple instead of double",
          author: "fixture",
        }),
      });
      const result = await run(root, {
        cwd: pkg,
        io: capture().io,
        authored: join(root, "mutants"),
      });
      expect(result.exitCode).toBe(1);
      expect(result.packages[0]?.gaps.map((gap) => [gap.id, gap.outcome])).toContainEqual([
        "authored:double-to-triple",
        "unowned",
      ]);
    },
    E2E_TIMEOUT_MS,
  );
});

const HTTP = lines("export function get(url: string): string {", "  return url;", "}");

function adaptersPackage(root: string): string {
  return fixturePackage(join(root, "adult"), "@fixture/adult", {
    "src/adult.ts": `${ADULT}\n${SENIOR}`,
    "src/orphan.ts": ORPHAN,
    "src/adapters/http.ts": HTTP,
    "src/adult.oracle.test.ts": adultOracle(),
  });
}

function mutant(id: string, outcome: string, source: string, fn: string) {
  return { id, outcome, source, function: fn };
}

const OWNED_AND_ORPHANED = [
  mutant("adult.ts:M1", "killed", "src/adult.ts", "isAdult"),
  mutant("adult.ts:M2", "uncovered", "src/adult.ts", "isSenior"),
  mutant("adult.ts:M3", "uncovered", "src/adult.ts", "isSenior"),
  mutant("orphan.ts:M1", "uncovered", "src/orphan.ts", "double"),
  mutant("http.ts:M1", "uncovered", "src/adapters/http.ts", "get"),
];

function strictRun(
  root: string,
  pkg: string,
  results: ReadonlyArray<object>,
  strictPackages: ReadonlyMap<string, StrictOwnership>,
  strictOwnership = false,
) {
  const report = join(root, "results.json");
  writeFileSync(
    report,
    JSON.stringify({ baseline: [{ file: "src/adult.oracle.test.ts", passed: 3 }], results }),
  );
  const output = capture();
  return run(root, {
    cwd: pkg,
    io: output.io,
    node: fakeNode(root),
    env: { ORACLE_FAKE_ARGS: join(root, "args.txt"), ORACLE_FAKE_RESULTS: report },
    strictPackages,
    strictOwnership,
  }).then((result) => ({
    report: result.packages[0],
    exitCode: result.exitCode,
    stdout: output.stdout(),
  }));
}

describe("strict ownership a Starship.oracle strict rule turns on", () => {
  test("fails a selected package on unowned mutants outside its exclude globs, and counts the excluded ones apart", async () => {
    const root = scratch.make();
    const pkg = adaptersPackage(root);
    const strict = await strictRun(
      root,
      pkg,
      OWNED_AND_ORPHANED,
      new Map([["@fixture/adult", { exclude: ["src/adapters", "./src/orphan.ts"] }]]),
    );
    expect(strict.exitCode).toBe(1);
    expect(strict.report).toMatchObject({
      status: "failed",
      strictOwnership: true,
      strictExclude: ["src/adapters", "./src/orphan.ts"],
      unowned: 2,
      excludedUnowned: 2,
      unownedFunctions: ["src/adult.ts#isSenior"],
      gaps: [],
    });
    expect(strict.report?.problems.join("\n")).toContain(
      "strict ownership (Starship.oracle strict in starship.config.ts): 2 mutant(s) in functions no oracle owns: src/adult.ts#isSenior",
    );
    expect(strict.stdout).toContain(
      "0 gap(s), 2 unowned (2 more in excluded files); strict ownership",
    );
  });

  test("passes when every unowned mutant sits in an excluded file, yet still fails on a gap there", async () => {
    const root = scratch.make();
    const pkg = adaptersPackage(root);
    const everything = new Map([["@fixture/adult", { exclude: ["src/**"] }]]);
    const excluded = await strictRun(root, pkg, OWNED_AND_ORPHANED, everything);
    expect(excluded.exitCode).toBe(0);
    expect(excluded.report).toMatchObject({
      unowned: 0,
      excludedUnowned: 4,
      strictOwnership: true,
    });
    expect(excluded.stdout).not.toContain("warning:");

    const survived = await strictRun(
      root,
      pkg,
      [...OWNED_AND_ORPHANED, mutant("http.ts:M2", "survived", "src/adapters/http.ts", "get")],
      everything,
    );
    expect(survived.exitCode).toBe(1);
    expect(survived.report?.gaps.map((gap) => gap.id)).toEqual(["http.ts:M2"]);
  });

  test("leaves a package no rule selects lenient, and lets --strict-ownership add every package", async () => {
    const root = scratch.make();
    const pkg = adaptersPackage(root);
    const other = new Map([["@fixture/other", { exclude: [] }]]);
    const lenient = await strictRun(root, pkg, OWNED_AND_ORPHANED, other);
    expect(lenient.exitCode).toBe(0);
    expect(lenient.report).toMatchObject({
      strictOwnership: false,
      unowned: 4,
      excludedUnowned: 0,
    });
    expect(lenient.stdout).toContain("warning: 4 mutant(s) in functions no oracle owns");

    const flagged = await strictRun(root, pkg, OWNED_AND_ORPHANED, other, true);
    expect(flagged.exitCode).toBe(1);
    expect(flagged.report).toMatchObject({ strictOwnership: true, strictExclude: [], unowned: 4 });
    expect(flagged.report?.problems.join("\n")).toContain("--strict-ownership: 4 mutant(s)");
  });
});

function oracleless(root: string): string {
  return fixturePackage(join(root, "adult"), "@fixture/adult", {
    "src/adult.ts": ADULT,
    "src/adapters/http.ts": HTTP,
    "src/adult.contract.test.ts": "export {};\n",
    "src/ages.testkit.ts": "export const AGES = [0, 18];\n",
    "src/types.d.ts": "export type Age = number;\n",
  });
}

describe("strict ownership of a package with no oracle files", () => {
  test("fails a strict package whose production files no oracle file owns, in JSON and in text", async () => {
    const root = scratch.make();
    const pkg = oracleless(root);
    const strictPackages = new Map([["@fixture/adult", { exclude: ["src/adapters"] }]]);

    const json = capture();
    const result = await run(root, { cwd: pkg, io: json.io, json: true, strictPackages });
    expect(result.exitCode).toBe(1);
    const parsed: unknown = JSON.parse(json.stdout());
    expect(parsed).toMatchObject({
      exitCode: 1,
      packages: [
        {
          name: "@fixture/adult",
          status: "failed",
          exitCode: 1,
          oracleFiles: [],
          sources: ["src/adult.ts"],
          strictOwnership: true,
          strictExclude: ["src/adapters"],
          problems: [
            "strict ownership (Starship.oracle strict in starship.config.ts): 1 production file(s) and no *.oracle.test.ts file, so no oracle owns src/adult.ts. Write an oracle file that owns them, remove the dead code, or add the files to the rule's exclude",
          ],
        },
      ],
    });

    const text = capture();
    const flagged = await run(root, { cwd: pkg, io: text.io, strictOwnership: true });
    expect(flagged.exitCode).toBe(1);
    expect(text.stdout()).toBe(
      lines(
        "✗ starship oracle @fixture/adult: failed, no *.oracle.test.ts files, 2 production file(s) no oracle owns; strict ownership",
        "    --strict-ownership: 2 production file(s) and no *.oracle.test.ts file, so no oracle owns src/adapters/http.ts, src/adult.ts. Write an oracle file that owns them, or remove the dead code",
      ),
    );
  });

  test("skips a strict package once its exclude covers every production file, and a lenient one always", async () => {
    const root = scratch.make();
    const pkg = oracleless(root);
    const covered = new Map([["@fixture/adult", { exclude: ["src/adapters", "./src/adult.ts"] }]]);
    const output = capture();
    const excluded = await run(root, { cwd: pkg, io: output.io, strictPackages: covered });
    expect(excluded.exitCode).toBe(0);
    expect(excluded.packages[0]).toMatchObject({
      status: "skipped",
      strictOwnership: true,
      strictExclude: ["src/adapters", "./src/adult.ts"],
      problems: [],
    });
    expect(output.stdout()).toBe(
      lines(
        "- starship oracle @fixture/adult: no *.oracle.test.ts files, nothing to check",
        "starship oracle: no *.oracle.test.ts files found, nothing to check",
      ),
    );

    const lenient = await run(root, { cwd: pkg, io: capture().io });
    expect(lenient.exitCode).toBe(0);
    expect(lenient.packages[0]).toMatchObject({ status: "skipped", strictOwnership: false });
  });

  test("skips a strict package with no oracle files when every production file is purely declarative, and flags any file that adds runtime logic", async () => {
    const root = scratch.make();
    const wire = fixturePackage(join(root, "wire"), "@fixture/wire", {
      "src/helpers.ts": lines(
        'import { Schema } from "effect";',
        "export const between = (minimum: number, maximum: number) =>",
        "  Schema.Int.check(Schema.isBetween({ minimum, maximum }));",
      ),
      "src/api.ts": lines(
        'import { ErrorReporter, Schema } from "effect";',
        'import { HttpApi, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";',
        'import { between } from "./helpers.ts";',
        'export class Missing extends Schema.TaggedError<Missing>()("Missing", {}, { httpApiStatus: 404 }) {',
        "  override readonly [ErrorReporter.ignore] = true;",
        "}",
        "export const Price = between(1, 100);",
        'export class Group extends HttpApiGroup.make("items").add(HttpApiEndpoint.get("get", "/items", { success: Price, error: [Missing] })) {}',
        'export class Api extends HttpApi.make("app").add(Group) {}',
      ),
      "src/index.ts":
        'export * from "./api.ts";\nexport type { Price as PriceType } from "./api.ts";\n',
    });
    const strict = new Map([["@fixture/wire", { exclude: [] }]]);
    const clean = await run(root, { cwd: wire, io: capture().io, strictPackages: strict });
    expect(clean.exitCode).toBe(0);
    expect(clean.packages[0]).toMatchObject({
      status: "skipped",
      strictOwnership: true,
      problems: [],
    });

    const mixed = fixturePackage(join(root, "mixed"), "@fixture/mixed", {
      "src/schema.ts": lines(
        'import { Schema } from "effect";',
        "export const Id = Schema.String;",
      ),
      "src/logic.ts": lines(
        'import { Schema } from "effect";',
        "export const Id = Schema.String;",
        "export const parse = (text: string) => text.trim();",
      ),
    });
    const flagged = await run(root, {
      cwd: mixed,
      io: capture().io,
      strictPackages: new Map([["@fixture/mixed", { exclude: [] }]]),
    });
    expect(flagged.exitCode).toBe(1);
    expect(flagged.packages[0]).toMatchObject({
      status: "failed",
      sources: ["src/logic.ts"],
    });
  });
});

describe("starship oracle mutates production files only", () => {
  test("hands the gap check no testkit, contract test, or e2e test, even a testkit the oracle file imports", async () => {
    const root = scratch.make();
    const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
      "src/adult.ts": ADULT,
      "src/ages.testkit.ts": lines(
        'import { expect } from "bun:test";',
        "export const AGES = [0, 17, 18, 120];",
        "export const same = (a: number, b: number): void => expect(a).toBe(b);",
      ),
      "src/adult.contract.test.ts": "export {};\n",
      "src/adult.e2e.test.ts": "export {};\n",
      "src/adult.oracle.test.ts": `import { AGES } from "./ages.testkit.ts";\nvoid AGES;\n${adultOracle()}`,
    });
    const killed = [mutant("adult.ts:M1", "killed", "src/adult.ts", "isAdult")];
    const result = await strictRun(root, pkg, killed, new Map());
    expect(result.exitCode).toBe(0);
    expect(result.report?.sources).toEqual(["src/adult.ts"]);
    expect(readFileSync(join(root, "args.txt"), "utf8")).not.toContain("ages.testkit.ts");
  });
});

describe("owns entries", () => {
  test("reads owns lists from the syntax tree, skipping comments, strings, and assertion arguments", () => {
    const entries = ownsDeclared(
      "src/a.oracle.test.ts",
      lines(
        'import { expect as check } from "vitest";',
        'import * as nodeAssert from "node:assert";',
        '// oracleProperty({ owns: ["src/comment.ts"] })',
        String.raw`const text = "owns: [\"src/string.ts\"]";`,
        'check({ owns: ["src/compared.ts"] }).toEqual({ owns: ["src/also-compared.ts"] });',
        'nodeAssert.deepEqual({ owns: ["src/asserted.ts"] }, {});',
        "oracleProperty({",
        '  owns /* the owned code */ : ["src/a.ts#run", `src/b.ts`],',
        "});",
        'register("x", { owns: ["./src/c.ts"] });',
        "void text;",
      ),
    );
    expect(entries).toEqual(["src/a.ts#run", "src/b.ts", "./src/c.ts"]);
  });

  test("keeps owned files that exist, and adds every production file under src/ by default", () => {
    const root = scratch.make();
    writeFiles(root, {
      "package.json": "{}",
      "src/a.ts": "export const a = 1;\n",
      "src/b.ts": "export const b = 1;\n",
      "src/types.d.ts": "export type T = number;\n",
      "src/b.test.ts": "export {};\n",
      "src/b.contract.test.ts": "export {};\n",
      "src/b.e2e.test.ts": "export {};\n",
      "src/b.testkit.ts": "export const ages = [0, 18];\n",
      "src/nested/c.tsx": "export const c = 1;\n",
      "src/child/package.json": "{}",
      "src/child/d.ts": "export const d = 1;\n",
      "lib/e.ts": "export const e = 1;\n",
      "src/a.oracle.test.ts": lines(
        'oracleProperty({ owns: ["src/a.ts#a", "src/missing.ts", "./lib/e.ts"] });',
      ),
    });
    expect(ownedSources(root, ["src/a.oracle.test.ts"])).toEqual(["lib/e.ts", "src/a.ts"]);
    expect(defaultSources(root, ["src/a.oracle.test.ts"])).toEqual([
      "lib/e.ts",
      "src/a.ts",
      "src/b.ts",
      "src/nested/c.tsx",
    ]);
  });
});
