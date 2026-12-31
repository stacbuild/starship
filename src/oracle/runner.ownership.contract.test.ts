import { Array, Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checksAsked } from "./engine/engine.testkit.ts";
import {
  ADULT,
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  clampOracle,
  fixturePackage,
  lines,
  run,
  scratchDirs,
  writeFiles,
} from "./runner.testkit.ts";
import { ownedSources, ownsDeclared } from "./owns.ts";
import type { StrictOwnership } from "./runner.ts";
import { defaultSources } from "./runner.ts";

const EFFECT = dirname(fileURLToPath(import.meta.resolve("effect/package.json")));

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
        Array.map(report?.gaps ?? [], (gap) => [
          gap.source,
          gap.outcome,
          gap.original,
          gap.replacement,
        ]),
      ).toContainEqual(["src/bounds.ts", "survived", "<", "<="]);
      expect(report?.unowned).toBe(0);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "follows helpers called inside Effect.fn(...) while preserving object-literal method isolation",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "effect-fn"), "@fixture/effect-fn", {
        "src/helpers.ts": lines(
          "export function prepareCapture(raw: string): string {",
          '  return raw.startsWith("!") ? raw.slice(1) : raw;',
          "}",
        ),
        "src/inbox.ts": lines(
          'import { Effect } from "effect";',
          'import { prepareCapture } from "./helpers.ts";',
          "",
          "function formatTag(value: string): string {",
          "  return `[${value}]`;",
          "}",
          "",
          'export const capture = Effect.fn("library.capture")(function* (input: string) {',
          "  const prepared = prepareCapture(input);",
          "  return yield* Effect.succeed(formatTag(prepared));",
          "});",
        ),
        "src/inbox.oracle.test.ts": lines(
          'import { Effect, Exit } from "effect";',
          'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
          'import { capture } from "./inbox.ts";',
          "",
          "oracleProperty({",
          '  id: "capture-format",',
          "  law: {",
          '    statement: "Capture strips one leading bang and wraps the text in brackets.",',
          '    authority: "Fixture contract.",',
          '    limits: "Short ASCII strings.",',
          "  },",
          '  owns: ["src/inbox.ts#capture"],',
          '  model: (input: string) => `[${input.startsWith("!") ? input.slice(1) : input}]`,',
          '  reached: (input: string) => [input.startsWith("!") ? "prefixed" : "plain"],',
          "  histories: {",
          '    arbitrary: fc.constantFrom("hi", "!hi", "!!"),',
          "    runs: 15,",
          "    fixedSeeds: [1],",
          '    states: ["prefixed", "plain"],',
          "    constructed: [",
          '      { name: "prefixed", enters: ["prefixed"], build: () => "!hi" },',
          '      { name: "plain", enters: ["plain"], build: () => "hi" },',
          "    ],",
          "  },",
          "  driver: (input, observe) => {",
          "    const exit = Effect.runSyncExit(",
          "      Effect.gen(function* () {",
          "        return yield* capture(input);",
          "      }),",
          "    );",
          '    observe("formatted", Exit.isSuccess(exit) ? exit.value : "failed");',
          "  },",
          "  check: (_input, observations, expected) =>",
          '    differs("formatted", "capture-format", observations[0]?.value, expected) ?? pass,',
          "  calibrations: [",
          "    {",
          '      name: "dropped brackets",',
          '      law: "capture-format",',
          '      history: { constructed: "plain" },',
          '      corrupt: (trace) => trace.map((o) => ({ ...o, value: "hi" })),',
          "    },",
          "  ],",
          "});",
        ),
      });
      mkdirSync(join(pkg, "node_modules"), { recursive: true });
      symlinkSync(EFFECT, join(pkg, "node_modules/effect"), "dir");

      const strict = await run(root, {
        cwd: pkg,
        io: capture().io,
        strictOwnership: true,
        seed: "1",
      });
      const [inboxReport] = strict.packages;
      expect(strict.exitCode).toBe(0);
      expect(inboxReport?.sources).toEqual(["src/helpers.ts", "src/inbox.ts"]);
      expect(inboxReport?.gaps).toEqual([]);
      expect(inboxReport?.unowned).toBe(0);
      expect(inboxReport?.unownedFunctions).toEqual([]);

      const tableRoot = scratch.make();
      const tablePkg = fixturePackage(join(tableRoot, "table"), "@fixture/table", {
        "src/table.ts": lines(
          "function helperA(n: number): number { return n + 1; }",
          "function helperB(n: number): number { return n + 2; }",
          "export const TABLE = {",
          "  a: (n: number): number => helperA(n),",
          "  b(n: number): number { return helperB(n); },",
          "};",
          "export function useA(n: number): number { return TABLE.a(n); }",
        ),
        "src/table.oracle.test.ts": lines(
          'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
          'import { useA } from "./table.ts";',
          "",
          "oracleProperty({",
          '  id: "use-a",',
          "  law: {",
          '    statement: "Calling useA adds one to the input.",',
          '    authority: "Fixture contract.",',
          '    limits: "Small integers.",',
          "  },",
          '  owns: ["src/table.ts#useA"],',
          "  model: (n: number) => n + 1,",
          '  reached: () => ["ran"],',
          "  histories: {",
          "    arbitrary: fc.integer({ min: 0, max: 10 }),",
          "    runs: 10,",
          "    fixedSeeds: [1],",
          '    states: ["ran"],',
          '    constructed: [{ name: "zero", enters: ["ran"], build: () => 0 }],',
          "  },",
          "  driver: (n, observe) => {",
          "    try {",
          '      observe("out", useA(n));',
          "    } catch {",
          '      observe("out", "threw");',
          "    }",
          "  },",
          "  check: (_n, observations, expected) =>",
          '    differs("out", "use-a", observations[0]?.value, expected) ?? pass,',
          "  calibrations: [",
          "    {",
          '      name: "wrong sum",',
          '      law: "use-a",',
          '      history: { constructed: "zero" },',
          "      corrupt: (trace) => trace.map((o) => ({ ...o, value: 99 })),",
          "    },",
          "  ],",
          "});",
        ),
      });

      const tableResult = await run(tableRoot, { cwd: tablePkg, io: capture().io, seed: "1" });
      const [tableReport] = tableResult.packages;
      expect(tableResult.exitCode).toBe(0);
      expect(tableReport?.gaps).toEqual([]);
      expect(tableReport?.unownedFunctions).toEqual(["src/table.ts#b", "src/table.ts#helperB"]);
    },
    E2E_TIMEOUT_MS,
  );
});

const FORMAT_ORACLE = lines(
  'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
  'import { formatBadge } from "./use.ts";',
  "",
  "oracleProperty({",
  '  id: "format-badge",',
  "  law: {",
  '    statement: "A badge is shown as its label without the spaces around it.",',
  '    authority: "Fixture contract.",',
  '    limits: "Two short labels.",',
  "  },",
  '  owns: ["src/use.ts#formatBadge"],',
  "  model: (label: string) => label.trim(),",
  '  reached: (label: string) => [label === label.trim() ? "bare" : "padded"],',
  "  histories: {",
  '    arbitrary: fc.constantFrom("ada", " ada "),',
  "    runs: 10,",
  "    fixedSeeds: [1],",
  '    states: ["bare", "padded"],',
  "    constructed: [",
  '      { name: "bare", enters: ["bare"], build: () => "ada" },',
  '      { name: "padded", enters: ["padded"], build: () => " ada " },',
  "    ],",
  "  },",
  "  driver: (label, observe) => {",
  '    observe("shown", formatBadge({ label }));',
  "  },",
  "  check: (_label, observations, expected) =>",
  '    differs("shown", "format-badge", observations[0]?.value, expected) ?? pass,',
  "  calibrations: [",
  "    {",
  '      name: "padded answer",',
  '      law: "format-badge",',
  '      history: { constructed: "bare" },',
  '      corrupt: (trace) => trace.map((o) => ({ ...o, value: "other" })),',
  "    },",
  "  ],",
  "});",
);

const BADGE = lines(
  'import { Schema } from "effect";',
  "export const Badge = Schema.Struct({ label: Schema.String.check(Schema.isMinLength(2 + 1)) });",
  "export type Badge = typeof Badge.Type;",
);

const badgePackage = (files: Readonly<Record<string, string>>): string => {
  const pkg = fixturePackage(scratch.make(), "@fixture/badge", {
    "src/other.ts": BADGE,
    "src/use.oracle.test.ts": FORMAT_ORACLE,
    ...files,
  });
  symlinkSync(EFFECT, join(pkg, "node_modules/effect"), "dir");
  return pkg;
};

const unownedIn = async (pkg: string): Promise<ReadonlyArray<string> | undefined> => {
  const { packages } = await run(pkg, {
    cwd: pkg,
    io: capture().io,
    ownershipOnly: true,
    strictPackages: new Map([["@fixture/badge", { exclude: [] }]]),
  });
  expect(packages[0]?.problems).not.toContainEqual(expect.stringContaining("refused"));
  return packages[0]?.unownedFunctions;
};

describe("the owned call tree and TypeScript types", () => {
  test(
    "a type that shares its name with a schema brings no mutant of the schema into the tree of a function that only names the type",
    async () => {
      const pkg = badgePackage({
        "src/use.ts": lines(
          'import type { Badge } from "./other.ts";',
          "export function formatBadge(b: Badge): string {",
          "  const copy: Badge = b;",
          "  return copy.label.trim();",
          "}",
        ),
      });
      const { exitCode, packages } = await run(pkg, {
        cwd: pkg,
        io: capture().io,
        strictOwnership: true,
      });
      expect(packages[0]?.failures).toEqual([]);
      expect(packages[0]?.gaps).toEqual([]);
      expect(packages[0]?.unownedFunctions).toEqual(["src/other.ts#Badge"]);
      expect(exitCode).toBe(1);
    },
    E2E_TIMEOUT_MS,
  );

  test.each([
    ["a variable's type", "const copy: Badge = b; return copy.label.trim();"],
    ["as", "return (b as Badge).label.trim();"],
    ["satisfies", "return (b satisfies Badge).label.trim();"],
    ["a type argument", "return new Set<Badge>([b]).size > 0 ? b.label.trim() : b.label;"],
    ["typeof in a type", "const copy: typeof Badge.Type = b; return copy.label.trim();"],
    ["a local type alias", "type Shown = Badge; const copy: Shown = b; return copy.label.trim();"],
    [
      "a local interface",
      "interface Shown extends Badge { readonly next?: Badge } const copy: Shown = b; return copy.label.trim();",
    ],
    [
      "the signature of a nested function",
      "const show = <T extends Badge>(shown: T): Badge => shown; return show(b).label.trim();",
    ],
    [
      "implements",
      "class Shown implements Badge { readonly label = b.label; } return new Shown().label.trim();",
    ],
  ])("%s does not own the value of the same name, however it is imported", async (_, body) => {
    for (const keyword of ["import type", "import"]) {
      const pkg = badgePackage({
        "src/use.ts": lines(
          `${keyword} { Badge } from "./other.ts";`,
          `export function formatBadge(b: Badge): string { ${body} }`,
        ),
      });
      expect(await unownedIn(pkg)).toEqual(["src/other.ts#Badge"]);
    }
  });

  test.each([
    ["a call", "return Schema.decodeUnknownSync(Badge)(b).label.trim();"],
    [
      "a value beside as",
      "return Schema.decodeUnknownSync(Badge as typeof Badge)(b).label.trim();",
    ],
    ["typeof at run time", 'return typeof Badge === "string" ? b.label : b.label.trim();'],
    ["a class it extends", "class Shown extends Badge<Badge> {} return new Shown(b).label.trim();"],
    ["a function with type arguments", "const make = Badge<Badge>; return make(b).label.trim();"],
  ])("%s still owns the value it uses", async (_, body) => {
    const pkg = badgePackage({
      "src/use.ts": lines(
        'import { Schema } from "effect";',
        'import { Badge } from "./other.ts";',
        `export function formatBadge(b: Badge): string { ${body} }`,
      ),
    });
    expect(await unownedIn(pkg)).toEqual([]);
  });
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
      expect(Array.join(strict.packages[0]?.problems ?? [], "\n")).toContain(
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
        "mutants/orphan.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            id: "double-to-triple",
            source: "src/orphan.ts",
            find: "value * 2",
            replace: "value * 3",
            intent: "triple instead of double",
            author: "fixture",
          }),
        ),
      });
      const result = await run(root, {
        cwd: pkg,
        io: capture().io,
        authored: join(root, "mutants"),
      });
      expect(result.exitCode).toBe(1);
      expect(
        Array.map(result.packages[0]?.gaps ?? [], (gap) => [gap.id, gap.outcome]),
      ).toContainEqual(["authored:double-to-triple", "unowned"]);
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
  const output = capture();
  const report = { baseline: [{ file: "src/adult.oracle.test.ts", passed: 3 }], results };
  return run(root, {
    cwd: pkg,
    io: output.io,
    fake: {
      results: Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(report),
      ),
    },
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
    expect(Array.join(strict.report?.problems ?? [], "\n")).toContain(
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
    expect(Array.map(survived.report?.gaps ?? [], (gap) => gap.id)).toEqual(["http.ts:M2"]);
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
    expect(Array.join(flagged.report?.problems ?? [], "\n")).toContain(
      "--strict-ownership: 4 mutant(s)",
    );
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
    const parsed: unknown = Result.getOrThrow(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(json.stdout()),
    );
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

  test("points a package that its kind makes strict at a sunset waiver, never at an exclude its config rejects", async () => {
    const root = scratch.make();
    const pkg = oracleless(root);
    const byKind = new Map([["@fixture/adult", { exclude: ["src/adapters"], isStrictKind: true }]]);
    const { packages } = await run(root, { cwd: pkg, io: capture().io, strictPackages: byKind });
    const owned = await strictRun(
      scratch.make(),
      adaptersPackage(scratch.make()),
      OWNED_AND_ORPHANED,
      byKind,
    );
    for (const report of [packages[0], owned.report]) {
      expect(report?.status).toBe("failed");
      const problems = Array.join(report?.problems ?? [], "\n");
      expect(problems).toContain("to the waiveOwnership of a temporary sunsets.yaml entry");
      expect(problems).not.toContain("the rule's exclude");
    }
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
    expect(Array.join(checksAsked(pkg)[0]?.args ?? [], "\n")).not.toContain("ages.testkit.ts");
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
