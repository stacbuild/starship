import { Array, Order, Result, Schema, String } from "effect";
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { KeptFile } from "./engine/kept-file-schema.ts";
import { KeptFilesText } from "./engine/kept-file-schema.ts";
import { fileResultsText } from "./engine/kept-files.ts";
import { TYPE_ERROR } from "./engine/type-rejections.ts";
import { remoteEnv, startRemoteCache } from "./remote-cache.testkit.ts";
import {
  ADULT,
  CLAMP,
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

const scratch = scratchDirs();
afterAll(scratch.dispose);

const ADULT_FILE = "src/adult.oracle.test.ts";
const SENIOR_FILE = "src/senior.oracle.test.ts";
const BOTH = [ADULT_FILE, SENIOR_FILE];

const ADULT_BY_LIMIT = lines(
  'import { atLeast } from "./limit.ts";',
  "export function isAdult(age: number): boolean {",
  "  return atLeast(age, 18);",
  "}",
);
const LIMIT = lines(
  "export function atLeast(value: number, limit: number): boolean {",
  "  return value >= limit;",
  "}",
);

const seniorFrom = (text: string): string =>
  String.replaceAll("adult.ts", "senior.ts")(String.replaceAll("isAdult", "isSenior")(text));
const SENIOR = seniorFrom(ADULT);
const SENIOR_ORACLE = seniorFrom(adultOracle({ id: "senior" }));

const FILES = {
  "tsconfig.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      compilerOptions: {
        allowImportingTsExtensions: true,
        lib: ["es2024"],
        module: "preserve",
        moduleResolution: "bundler",
        noEmit: true,
        skipLibCheck: true,
        strict: true,
        types: [],
      },
      include: ["src"],
    }),
  ),
  "data/limit.txt": "18",
  "src/adult.ts": ADULT_BY_LIMIT,
  "src/limit.ts": LIMIT,
  "src/senior.ts": SENIOR,
  [ADULT_FILE]: lines(
    'import { readFileSync } from "node:fs";',
    'export const limit = readFileSync("data/limit.txt", "utf8");',
    adultOracle(),
  ),
  [SENIOR_FILE]: SENIOR_ORACLE,
};

type RunSettings = Omit<Parameters<typeof run>[1], "cwd" | "io">;

const packageOf = (files: Readonly<Record<string, string>> = {}): string =>
  fixturePackage(scratch.make(), "@fixture/files", { ...FILES, ...files });

const check = async (root: string, settings: RunSettings = {}) => {
  const { io, stdout } = capture();
  const { exitCode, packages } = await run(root, { timings: true, ...settings, io, cwd: root });
  const [report] = packages;
  return {
    totals: {
      exitCode,
      status: report?.status,
      mutants: report?.mutants,
      killed: report?.killed,
      typeErrors: report?.typeErrors,
      unowned: report?.unowned,
      gaps: Array.map(report?.gaps ?? [], ({ outcome, id }) => `${outcome} ${id}`),
      failures: report?.failures,
      problems: report?.problems,
    },
    ran: Array.sort(
      Array.map(report?.timings?.files ?? [], ({ file }) => file),
      Order.String,
    ),
    reusedFiles: report?.reusedFiles ?? [],
    isWholeReused: report?.reused,
    stdout: stdout(),
  };
};

const afterChange = async (
  files: Readonly<Record<string, string>>,
  before: Readonly<Record<string, string>> = {},
) => {
  const root = packageOf(before);
  const first = await check(root);
  writeFiles(root, files);
  const second = await check(root);
  const whole = await check(root, { cache: false });
  const exhaustive = await check(root, { exhaustive: true });
  expect(first.ran).toEqual(BOTH);
  expect(first.totals.exitCode).toBe(0);
  expect(whole.ran).toEqual(BOTH);
  expect(exhaustive.ran).toEqual(BOTH);
  expect(second.totals).toEqual(whole.totals);
  expect(second.totals).toEqual(exhaustive.totals);
  return second;
};

describe("the results of oracle files kept between runs", () => {
  test(
    "run only the oracle file that changed, with the totals of a whole run",
    async () => {
      const root = packageOf();
      const first = await check(root);
      writeFiles(root, { [SENIOR_FILE]: `${SENIOR_ORACLE}export {};\n` });
      const second = await check(root);
      const third = await check(root);

      expect(first.ran).toEqual(BOTH);
      expect(first.reusedFiles).toEqual([]);
      expect(second.ran).toEqual([SENIOR_FILE]);
      expect(second.reusedFiles).toEqual([ADULT_FILE]);
      expect(second.isWholeReused).toBe(false);
      expect(second.stdout).toContain("1 oracle file(s) unchanged since an earlier run");
      expect(second.totals).toEqual(first.totals);
      expect(first.totals.killed).toBe(first.totals.mutants ?? 0);
      expect(first.totals.gaps).toEqual([]);
      expect(third.isWholeReused).toBe(true);
      expect(third.totals).toEqual(first.totals);
    },
    E2E_TIMEOUT_MS,
  );

  test.each([
    ["an owned file", { "src/senior.ts": `${SENIOR}\n` }, [SENIOR_FILE]],
    ["a file that an owned file imports", { "src/limit.ts": `${LIMIT}\n` }, [ADULT_FILE]],
    ["a file that an oracle file reads", { "data/limit.txt": "21" }, [ADULT_FILE]],
    ["the compiler options", { "tsconfig.json": `${FILES["tsconfig.json"]}\n` }, BOTH],
  ])(
    "run again after a change to %s",
    async (_name, files, ran) => {
      expect((await afterChange(files)).ran).toEqual(ran);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "run again when a changed oracle file no longer kills a mutant that both own",
    async () => {
      const weak = String.replace(
        "min: 0, max: 120",
        "min: 0, max: 17",
      )(adultOracle({ id: "adult-again" }));
      const shared = { [SENIOR_FILE]: adultOracle({ id: "adult-again" }) };
      const second = await afterChange({ [SENIOR_FILE]: weak }, shared);

      expect(second.ran).toContain(SENIOR_FILE);
      expect(second.totals.gaps).toEqual([]);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "still report a gap that a changed oracle file opens",
    async () => {
      const lazy = String.replace(
        "fc.integer({ min: 0, max: 120 })",
        "fc.integer({ min: 0, max: 120 }).filter((age) => age !== 18)",
      )(String.replace("build: () => 18", "build: () => 19")(SENIOR_ORACLE));
      const second = await afterChange({ [SENIOR_FILE]: lazy });

      expect(second.ran).toEqual([SENIOR_FILE]);
      expect(second.totals.exitCode).not.toBe(0);
      expect(second.totals.gaps).toEqual(["survived senior.ts:M2"]);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "are not used by a run without the cache or an exhaustive run",
    async () => {
      const root = packageOf();
      await check(root);
      writeFiles(root, { [SENIOR_FILE]: `${SENIOR_ORACLE}export {};\n` });

      for (const settings of [{ cache: false }, { exhaustive: true }]) {
        const { ran, reusedFiles } = await check(root, settings);
        expect(ran).toEqual(BOTH);
        expect(reusedFiles).toEqual([]);
      }
    },
    E2E_TIMEOUT_MS,
  );

  test.each([
    [
      "imports a computed path",
      ['const name = "node:path";', "export const loaded = await import(name);"],
    ],
    [
      "makes its own require",
      [
        'import { createRequire } from "node:module";',
        'export const load = createRequire(import.meta.url)("node:path");',
      ],
    ],
  ])(
    "are not kept for an oracle file that %s",
    async (_name, loading) => {
      const second = await afterChange(
        { [SENIOR_FILE]: `${SENIOR_ORACLE}export {};\n` },
        { [ADULT_FILE]: lines(...loading, adultOracle()) },
      );

      expect(second.ran).toEqual(BOTH);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "travel from CI to a checkout in another directory",
    async () => {
      const remote = startRemoteCache();
      const env = remoteEnv(remote.url);
      try {
        await check(packageOf(), { env: { ...env, CI: "true", GITHUB_ACTIONS: "true" } });
        const other = packageOf({ [SENIOR_FILE]: `${SENIOR_ORACLE}export {};\n` });
        const taken = await check(other, { env });
        const whole = await check(other, { cache: false });

        expect(taken.ran).toEqual([SENIOR_FILE]);
        expect(taken.totals).toEqual(whole.totals);
        expect(await Bun.file(join(other, "out/fixture+files/results.json")).text()).not.toContain(
          "<starship-oracle-root>",
        );
      } finally {
        await remote.stop();
      }
    },
    E2E_TIMEOUT_MS,
  );
});

const CLAMP_FILE = "src/clamp.oracle.test.ts";
const CLAMP_BY_BOUNDS = lines(
  'import { lowest } from "./bounds.ts";',
  "export function clamp(value: number, low: number, high: number): number {",
  "  return value > high ? high : lowest(value, low);",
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

describe("a run again of a package whose mutants survive", () => {
  test.each([
    ["in listed code", { "src/clamp.ts": CLAMP }, "survived clamp.ts:"],
    [
      "in a helper that an owned function calls",
      { "src/clamp.ts": CLAMP_BY_BOUNDS, "src/bounds.ts": BOUNDS },
      "survived bounds.ts:",
    ],
  ])(
    "finds the same gaps %s, and still reuses the oracle file that kills all its mutants",
    async (_name, files, gap) => {
      const root = packageOf({ ...files, [CLAMP_FILE]: clampOracle() });
      const first = await check(root);
      const second = await check(root);
      const third = await check(root);
      const whole = await check(root, { cache: false });

      expect(first.totals.exitCode).toBe(1);
      expect(Array.some(first.totals.gaps, String.startsWith(gap))).toBe(true);
      expect(first.totals).toEqual(whole.totals);
      for (const again of [second, third]) {
        expect(again.totals).toEqual(first.totals);
        expect(again.ran).toEqual([CLAMP_FILE]);
        expect(again.reusedFiles).toEqual(BOTH);
      }
    },
    E2E_TIMEOUT_MS,
  );
});

const MUTANT = {
  id: "adult.ts:M1",
  number: 1,
  source: "src/adult.ts",
  position: 10,
  operator: "binary-swap",
};
const PLACE = Array.join([MUTANT.source, `${MUTANT.position}`, MUTANT.operator, "0"], "\0");
const OWNED = { owners: new Set(BOTH), listed: new Set(BOTH), name: "isAdult" };

type Judgement = KeptFile["results"][number]["judgement"];

const keptAfter = (
  outcome: string,
  killedIn: string | undefined,
  before?: NonNullable<Judgement>,
): ReadonlyArray<Judgement> => {
  const baseline = { file: ADULT_FILE, replays: true, tests: [] };
  const kept = new Map<string, KeptFile>(
    before === undefined
      ? []
      : [
          [
            ADULT_FILE,
            {
              file: ADULT_FILE,
              baseline,
              results: [{ place: PLACE, isReached: true, judgement: before }],
            },
          ],
        ],
  );
  const text = fileResultsText({
    kept,
    mutants: [MUTANT],
    owners: { at: () => OWNED, ofSources: () => new Set(), ownsFunction: () => true },
    baseline: new Map(
      Array.map(BOTH, (file) => [
        file,
        { ...baseline, file, ordinary: false, failure: undefined, laws: undefined },
      ]),
    ),
    judged: [{ result: { ...MUTANT, outcome, oracleFiles: BOTH }, killedIn }],
  });
  return Array.flatMap(Result.getOrThrow(Schema.decodeResult(KeptFilesText)(text)), ({ results }) =>
    Array.map(results, ({ judgement }) => judgement),
  );
};

describe("the judgement kept for an oracle file", () => {
  test.each([
    "survived",
    "unreached",
    "uncovered",
    "timeout",
    "crashed",
    "random-only-kill",
    "agreement-only-kill",
    "unregistered-kill",
    "setup-error",
    "framework-error",
    "blocked",
  ])("is none for a mutant that ends as %s, whatever file ran last or kept before", (outcome) => {
    expect(keptAfter(outcome, ADULT_FILE)).toEqual([undefined, undefined]);
    for (const before of ["killed", TYPE_ERROR] as const) {
      expect(keptAfter(outcome, ADULT_FILE, { outcome: before })).toEqual([undefined, undefined]);
    }
  });

  test("is a kill only for the file that killed the mutant, now or before", () => {
    const killed = { outcome: "killed" } as const;
    expect(keptAfter("killed", ADULT_FILE)).toEqual([killed, undefined]);
    expect(keptAfter("killed", SENIOR_FILE)).toEqual([undefined, killed]);
    expect(keptAfter("killed", undefined)).toEqual([undefined, undefined]);
    expect(keptAfter("killed", SENIOR_FILE, killed)).toEqual([killed, killed]);
    expect(keptAfter("killed", SENIOR_FILE, { outcome: TYPE_ERROR })).toEqual([undefined, killed]);
  });

  test("is a type error for every owner of a mutant that TypeScript rejects", () => {
    const rejected = { outcome: TYPE_ERROR } as const;
    expect(keptAfter(TYPE_ERROR, undefined)).toEqual([rejected, rejected]);
  });
});
