import { Array, Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { GapResults, StrictOwnership } from "./runner.ts";
import { resultGaps, runOracle } from "./runner.ts";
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

const EFFECT = dirname(fileURLToPath(import.meta.resolve("effect/package.json")));

const NAME = "@fixture/layout";
const EXCLUDED = "src/schemas/widget.ts";
const HELPER = "src/helper.ts";
const SCHEMAS: ReadonlyMap<string, StrictOwnership> = new Map([
  [NAME, { exclude: ["src/schemas/**"], isStrictKind: true }],
]);
const EVERYTHING: ReadonlyMap<string, StrictOwnership> = new Map([
  [NAME, { exclude: [], isStrictKind: true }],
]);

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

type Judged = Omit<GapResults["results"][number], "id" | "source" | "function">;

const UNDECIDED_OR_ALIVE: ReadonlyArray<readonly [name: string, judged: Judged, reported: string]> =
  [
    [
      "not observed",
      { outcome: "uncovered", class: "not-observed", detectedOutcome: "not-observed" },
      "survived",
    ],
    [
      "a branch never taken",
      { outcome: "uncovered", class: "branch-never-taken", detectedOutcome: "branch-never-taken" },
      "survived",
    ],
    ["unreached", { outcome: "uncovered", detectedOutcome: "unreached" }, "unreached"],
    ["timeout", { outcome: "uncovered", detectedOutcome: "timeout" }, "timeout"],
    [
      "indeterminate",
      { outcome: "uncovered", class: "indeterminate", detectedOutcome: "indeterminate" },
      "indeterminate",
    ],
  ];

const at = (source: string, judged: Judged): GapResults["results"][number] => ({
  id: `${source}:M1`,
  source,
  function: "widthOf",
  ...judged,
});

const judge = async (
  result: GapResults["results"][number],
  strictPackages: ReadonlyMap<string, StrictOwnership> = SCHEMAS,
) => {
  const root = scratch.make();
  const cwd = fixturePackage(join(root, "layout"), NAME, {
    "src/adult.ts": ADULT,
    "src/adult.oracle.test.ts": adultOracle(),
  });
  const report: GapResults = {
    baseline: [{ file: "src/adult.oracle.test.ts", passed: 3 }],
    results: [result],
  };
  const { exitCode, packages } = await run(root, {
    cwd,
    io: capture().io,
    strictPackages,
    fake: {
      results: Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(report),
      ),
    },
  });
  const [judged] = packages;
  return {
    exitCode,
    gaps: Array.map(judged?.gaps ?? [], ({ id, outcome }) => [id, outcome]),
    unowned: judged?.unowned,
    excludedUnowned: judged?.excludedUnowned,
    problems: judged?.problems,
  };
};

describe("a mutant that an owned function reaches and no law kills", () => {
  for (const [name, judged, reported] of UNDECIDED_OR_ALIVE) {
    test(`is unowned and no gap in an excluded file: ${name}`, async () => {
      expect(await judge(at(EXCLUDED, judged))).toEqual({
        exitCode: 0,
        gaps: [],
        unowned: 0,
        excludedUnowned: 1,
        problems: [],
      });
    });

    test(`is a gap in a file outside the exclusions: ${name}`, async () => {
      const gap = { exitCode: 1, unowned: 0, excludedUnowned: 0 };
      expect(await judge(at(HELPER, judged))).toMatchObject({
        ...gap,
        gaps: [[`${HELPER}:M1`, reported]],
      });
      expect(await judge(at(EXCLUDED, judged), EVERYTHING)).toMatchObject({
        ...gap,
        gaps: [[`${EXCLUDED}:M1`, reported]],
      });
    });

    test(`is a gap in an excluded file when a person wrote it: ${name}`, async () => {
      expect(await judge(at(EXCLUDED, { ...judged, authored: true }))).toMatchObject({
        exitCode: 1,
        gaps: [[`${EXCLUDED}:M1`, reported]],
        excludedUnowned: 0,
      });
    });
  }

  test("is a gap in an excluded file when an owns entry names its code, decided or not", async () => {
    for (const [judged, reported] of [
      [{ outcome: "survived", class: "not-observed" }, "survived"],
      [{ outcome: "survived", class: "indeterminate" }, "indeterminate"],
      [{ outcome: "unreached" }, "unreached"],
      [{ outcome: "timeout" }, "timeout"],
    ] as const) {
      expect(await judge(at(EXCLUDED, judged))).toMatchObject({
        exitCode: 1,
        gaps: [[`${EXCLUDED}:M1`, reported]],
        excludedUnowned: 0,
      });
    }
  });
});

const ids = (gaps: ReturnType<typeof resultGaps>) => Array.map(gaps, ({ id }) => id);

describe("resultGaps of a raw gap report", () => {
  const uncovered: Judged = { outcome: "uncovered", detectedOutcome: "not-observed" };
  const raw: GapResults = {
    baseline: [],
    results: [
      { ...at(EXCLUDED, uncovered), id: "excluded" },
      { ...at(EXCLUDED, { ...uncovered, authored: true }), id: "authored" },
      { ...at(EXCLUDED, { outcome: "survived" }), id: "listed" },
      { ...at(HELPER, uncovered), id: "helper" },
    ],
  };

  test("leaves out only the uncovered mutants of excluded files that no person wrote", () => {
    expect(ids(resultGaps(raw, ["src/schemas/**"]))).toEqual(["authored", "listed", "helper"]);
    expect(ids(resultGaps(["src/schemas/**"])(raw))).toEqual(["authored", "listed", "helper"]);
  });

  test("leaves out none without exclusions", () => {
    expect(ids(resultGaps(raw))).toEqual(["excluded", "authored", "listed", "helper"]);
  });
});

const TSCONFIG = Result.getOrThrow(
  Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
    compilerOptions: {
      allowImportingTsExtensions: true,
      module: "preserve",
      moduleResolution: "bundler",
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      types: [],
    },
    include: ["src"],
  }),
);

const WIDGET = lines(
  'import { Schema } from "effect";',
  "",
  "export const Width = Schema.Int.check(",
  "  Schema.makeFilter((width: number) => {",
  "    if (width < 0) {",
  '      return "negative";',
  "    }",
  '    return width > 1000 ? "too wide" : undefined;',
  "  }),",
  ");",
  "",
  "export function widthOf(raw: number): number {",
  "  if (raw > 500) {",
  "    return 500;",
  "  }",
  "  return Schema.decodeUnknownSync(Width)(raw);",
  "}",
);

const LAYOUT = lines(
  'import { widthOf } from "./schemas/widget.ts";',
  "",
  "export function doubled(raw: number): number {",
  "  return widthOf(raw) * 2;",
  "}",
);

const LAYOUT_ORACLE = lines(
  'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
  'import { doubled } from "./layout.ts";',
  "",
  "oracleProperty({",
  '  id: "layout-doubles",',
  "  law: {",
  '    statement: "For every small width, the layout is twice as wide.",',
  '    authority: "Fixture contract.",',
  '    limits: "Whole widths from 1 to 50.",',
  "  },",
  '  owns: ["src/layout.ts#doubled"],',
  "  model: (raw: number) => raw + raw,",
  '  reached: () => ["small"],',
  "  histories: {",
  "    arbitrary: fc.integer({ min: 1, max: 50 }),",
  "    runs: 20,",
  "    fixedSeeds: [1],",
  '    states: ["small"],',
  '    constructed: [{ name: "seven", enters: ["small"], build: () => 7 }],',
  "  },",
  "  driver: (raw, observe) => {",
  '    observe("width", doubled(raw));',
  "  },",
  "  check: (_raw, observations, expected) =>",
  '    differs("width", "layout-doubles", observations[0]?.value, expected) ?? pass,',
  "  calibrations: [",
  "    {",
  '      name: "one too wide",',
  '      law: "layout-doubles",',
  '      history: { constructed: "seven" },',
  "      corrupt: (trace) => trace.map((o) => ({ ...o, value: Number(o.value) + 1 })),",
  "    },",
  "  ],",
  "});",
);

describe("starship oracle on a core module that calls an excluded schema file", () => {
  test(
    "fails on the schema branches no law takes until the file is excluded, and then passes",
    async () => {
      const root = scratch.make();
      const cwd = fixturePackage(join(root, "layout"), NAME, {
        "tsconfig.json": TSCONFIG,
        [EXCLUDED]: WIDGET,
        "src/layout.ts": LAYOUT,
        "src/layout.oracle.test.ts": LAYOUT_ORACLE,
      });
      symlinkSync(EFFECT, join(cwd, "node_modules/effect"), "dir");

      const owed = await run(root, {
        cwd,
        io: capture().io,
        strictPackages: EVERYTHING,
        cache: false,
      });
      const gaps = owed.packages[0]?.gaps ?? [];
      expect(owed.exitCode).toBe(1);
      expect(owed.packages[0]).toMatchObject({ failures: [], unowned: 0, excludedUnowned: 0 });
      expect(gaps.length).toBeGreaterThan(0);
      expect(new Set(Array.map(gaps, ({ source }) => source))).toEqual(new Set([EXCLUDED]));

      const output = capture();
      const excluded = await run(root, {
        cwd,
        io: output.io,
        strictPackages: SCHEMAS,
        timings: true,
      });
      const report = excluded.packages[0];
      expect(excluded.exitCode).toBe(0);
      expect(report).toMatchObject({ status: "passed", gaps: [], failures: [], unowned: 0 });
      expect(report?.sources).toContain(EXCLUDED);
      expect(report?.mutants).toBe(owed.packages[0]?.mutants);
      expect(report?.killed).toBe(owed.packages[0]?.killed);
      expect(report?.excludedUnowned).toBe(gaps.length);
      expect(output.stdout()).toContain(`0 unowned (${gaps.length} more in excluded files)`);
      const timed = Array.filter(
        report?.timings?.slowestMutants ?? [],
        ({ source }) => source === EXCLUDED,
      );
      expect(timed.length).toBeGreaterThan(0);
      expect(
        Array.every(timed, ({ outcome }) => outcome === "killed" || outcome === "unowned"),
      ).toBe(true);

      const ownership = await runOracle({
        cwd,
        io: capture().io,
        strictPackages: SCHEMAS,
        ownershipOnly: true,
      });
      expect(ownership.exitCode).toBe(0);
      expect(ownership.packages[0]).toMatchObject({ unowned: 0, unownedFunctions: [] });

      const again = await run(root, { cwd, io: capture().io, strictPackages: EVERYTHING });
      expect(again.packages[0]?.reused).toBe(true);
      expect(again.exitCode).toBe(1);
      expect(again.packages[0]?.gaps).toEqual(gaps);
    },
    E2E_TIMEOUT_MS,
  );
});
