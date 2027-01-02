import { Array, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { enginePath } from "./engine/build.ts";
import { cacheIn, checksAsked } from "./engine/engine.testkit.ts";
import {
  ADULT,
  BUN_STYLE_TEST,
  CLAMP,
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  clampOracle,
  fixturePackage,
  lines,
  run,
  scratchDirs,
  shareEngine,
} from "./runner.testkit.ts";

const EFFECT = dirname(fileURLToPath(import.meta.resolve("effect/package.json")));

const scratch = scratchDirs();

const GUIDE_LINES = [
  "→ 😀 Verify a webhook:",
  'import { createHmac, timingSafeEqual } from "node:crypto";',
  "export { foo };",
  "const here = import.meta.url;",
];

const GUIDE = lines(
  'import { sep } from "node:path";',
  "export function guide(isPosix: boolean): string {",
  "  const base = isPosix ? sep : import.meta.url;",
  `  return \`${Array.join(GUIDE_LINES, "\n")}`,
  "${base}`;",
  "}",
);

const GUIDE_ORACLE = lines(
  'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
  'import { guide } from "./guide.ts";',
  "",
  `const LINES = [${Array.join(
    Array.map(GUIDE_LINES, (line) => `'${line}'`),
    ", ",
  )}];`,
  "",
  "oracleProperty({",
  '  id: "guide-text",',
  "  law: {",
  '    statement: "The guide holds the sample code line by line and ends with the base.",',
  '    authority: "Fixture contract.",',
  '    limits: "Both bases.",',
  "  },",
  '  owns: ["src/guide.ts#guide"],',
  globalThis.String
    .raw`  model: (isPosix: boolean) => [...LINES, isPosix ? "/" : import.meta.url].join("\n"),`,
  '  reached: (isPosix: boolean) => [isPosix ? "posix" : "url"],',
  "  histories: {",
  "    arbitrary: fc.boolean(),",
  "    runs: 10,",
  "    fixedSeeds: [1],",
  '    states: ["posix", "url"],',
  "    constructed: [",
  '      { name: "posix base", enters: ["posix"], build: () => true },',
  '      { name: "url base", enters: ["url"], build: () => false },',
  "    ],",
  "  },",
  "  driver: (isPosix, observe) => {",
  '    observe("guide", guide(isPosix));',
  "  },",
  "  check: (_isPosix, observations, expected) =>",
  '    differs("guide", "guide-text", observations[0]?.value, expected) ?? pass,',
  "  calibrations: [",
  "    {",
  '      name: "stripped sample",',
  '      law: "guide-text",',
  '      history: { constructed: "posix base" },',
  "      corrupt: (trace) => trace.map((o) => ({ ...o, value: LINES[0] })),",
  "    },",
  "  ],",
  "});",
);

afterEach(() => {
  scratch.dispose();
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
      const manifest: unknown = Result.getOrThrow(
        Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(
          readFileSync(join(pkg, "package.json"), "utf8"),
        ),
      );
      expect(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(manifest).pipe(
          Result.getOrThrow,
        ),
      ).not.toContain("vitest");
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
      expect(output.stdout()).toContain("✓ starship oracle @fixture/adult: passed");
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
      expect(
        Array.map(report?.gaps ?? [], (gap) => [gap.outcome, gap.original, gap.replacement]),
      ).toEqual([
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

  test(
    "keeps the module syntax of a template literal in every mutant, and judges like --exhaustive",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "guide"), "@fixture/guide", {
        "src/guide.ts": GUIDE,
        "src/guide.oracle.test.ts": GUIDE_ORACLE,
      });
      const searched = await run(root, { cwd: pkg, io: capture().io });
      const exhaustive = await run(root, { cwd: pkg, io: capture().io, exhaustive: true });

      for (const { exitCode, packages } of [searched, exhaustive]) {
        const [report] = packages;
        expect(report?.failures).toEqual([]);
        expect(report?.gaps).toEqual([]);
        expect(report?.unowned).toBe(0);
        expect(report?.mutants).toBeGreaterThan(0);
        expect(report?.killed).toBe(report?.mutants);
        expect(exitCode).toBe(0);
      }
      expect(searched.packages[0]?.mutants).toBe(exhaustive.packages[0]?.mutants);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "contains the native binding of its parser, so that it runs from a cache far from node_modules",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", { "src/adult.ts": ADULT });
      await shareEngine(root, pkg);
      const engine = dirname(await enginePath(pkg, cacheIn(root)));
      const files = readdirSync(engine);
      const code = Array.map(Array.filter(files, String.endsWith(".js")), (file) =>
        readFileSync(join(engine, file), "utf8"),
      );
      const bindings = Array.filter(files, String.endsWith(".node"));

      expect(bindings).toHaveLength(1);
      expect(bindings[0]).toStartWith("parser.");
      expect(Array.filter(code, String.includes("@oxc-parser/"))).toEqual([]);
    },
    E2E_TIMEOUT_MS,
  );

  test("exits 0 without asking the engine when the package has no oracle files", async () => {
    const root = scratch.make();
    const pkg = fixturePackage(join(root, "plain"), "@fixture/plain", {
      "src/adult.ts": ADULT,
      "src/adult.test.ts": BUN_STYLE_TEST,
    });
    const output = capture();
    const result = await run(root, { cwd: pkg, io: output.io, fake: {} });
    expect(result.exitCode).toBe(0);
    expect(checksAsked(pkg)).toEqual([]);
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
    const result = await run(root, { cwd: pkg, json: true, io: output.io, fake: {} });
    expect(result.exitCode).toBe(3);
    expect(result.packages[0]?.status).toBe("error");
    expect(result.packages[0]?.problems[0]).toContain("cannot prepare the report directory");
    expect(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(output.stdout()).pipe(
        Result.getOrThrow,
      ),
    ).toMatchObject({ exitCode: 3 });
  });

  test(
    "reaches and kills return-undefined mutants on failing and succeeding return yield* expressions in Effect generators",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "effect-yield"), "@fixture/effect-yield", {
        "src/gate.ts": lines(
          'import { Effect, Schema } from "effect";',
          'export class SignIn extends Schema.TaggedError<SignIn>()("SignIn", {}) {}',
          'export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {}) {}',
          "",
          'export type GateMode = "allow" | "signin" | "forbidden" | "cast";',
          "",
          'export const gate = Effect.fn("fixture.gate")(function* (mode: GateMode) {',
          '  if (mode === "signin") {',
          "    return yield* new SignIn();",
          "  }",
          '  if (mode === "forbidden") {',
          "    return yield* Effect.fail(new Forbidden());",
          "  }",
          '  if (mode === "cast") {',
          "    return (yield* new SignIn()) as never;",
          "  }",
          '  return yield* Effect.succeed("allowed");',
          "});",
        ),
        "src/gate.oracle.test.ts": lines(
          'import { Cause, Effect, Exit } from "effect";',
          'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
          'import type { GateMode } from "./gate.ts";',
          'import { gate } from "./gate.ts";',
          "",
          "const tagOf = (exit: Exit.Exit<string, { readonly _tag: string }>): string => {",
          "  if (Exit.isSuccess(exit)) {",
          "    return `ok:${exit.value}`;",
          "  }",
          "  const error = Cause.squash(exit.cause);",
          '  return typeof error === "object" && error !== null && "_tag" in error',
          "    ? `err:${String(error._tag)}`",
          '    : "defect";',
          "};",
          "",
          "oracleProperty({",
          '  id: "gate-refusals",',
          "  law: {",
          '    statement: "Gate allows only the allow mode and refuses every other mode with its tagged error.",',
          '    authority: "Fixture contract.",',
          '    limits: "Four gate modes.",',
          "  },",
          '  owns: ["src/gate.ts#gate"],',
          "  model: (mode: GateMode): string =>",
          '    mode === "allow" ? "ok:allowed" : mode === "forbidden" ? "err:Forbidden" : "err:SignIn",',
          "  reached: (mode: GateMode) => [mode],",
          "  histories: {",
          '    arbitrary: fc.constantFrom<GateMode>("allow", "signin", "forbidden", "cast"),',
          "    runs: 20,",
          "    fixedSeeds: [1],",
          '    states: ["allow", "signin", "forbidden", "cast"],',
          "    constructed: [",
          '      { name: "allow", enters: ["allow"], build: (): GateMode => "allow" },',
          '      { name: "signin", enters: ["signin"], build: (): GateMode => "signin" },',
          '      { name: "forbidden", enters: ["forbidden"], build: (): GateMode => "forbidden" },',
          '      { name: "cast", enters: ["cast"], build: (): GateMode => "cast" },',
          "    ],",
          "  },",
          "  driver: (mode, observe) => {",
          "    const exit = Effect.runSyncExit(",
          "      Effect.gen(function* () {",
          "        return yield* gate(mode);",
          "      }),",
          "    );",
          '    observe("result", tagOf(exit));',
          "  },",
          "  check: (_mode, observations, expected) =>",
          '    differs("result", "gate-refusals", observations[0]?.value, expected) ?? pass,',
          "  calibrations: [",
          "    {",
          '      name: "wrong outcome",',
          '      law: "gate-refusals",',
          '      history: { constructed: "signin" },',
          '      corrupt: (trace) => trace.map((o) => ({ ...o, value: "ok:undefined" })),',
          "    },",
          "  ],",
          "});",
        ),
      });
      mkdirSync(join(pkg, "node_modules"), { recursive: true });
      symlinkSync(EFFECT, join(pkg, "node_modules/effect"), "dir");

      const result = await run(root, { cwd: pkg, io: capture().io, seed: "1" });
      const [report] = result.packages;
      expect(result.exitCode).toBe(0);
      expect(report?.status).toBe("passed");
      expect(report?.failures).toEqual([]);
      expect(report?.gaps).toEqual([]);
      expect(report?.unowned).toBe(0);
      expect(report?.mutants).toBeGreaterThan(0);
      expect(report?.killed).toBe(report?.mutants);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "matches exhaustive verdicts when a mutant leaks module state across histories",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "leaked"), "@fixture/leaked", {
        "src/state.ts": lines(
          "let stale = false;",
          "export function runStep(mode: 'check' | 'setup', flag: boolean): string {",
          "  if (mode === 'setup') {",
          "    const clean = flag ? true : true;",
          "    stale = !clean;",
          "    return 'setup';",
          "  }",
          "  if (stale) {",
          "    stale = false;",
          "    return 'corrupted';",
          "  }",
          "  return 'clean';",
          "}",
        ),
        "src/state.oracle.test.ts": lines(
          'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
          'import { runStep } from "./state.ts";',
          "",
          "type Input = { readonly mode: 'check' | 'setup'; readonly flag: boolean };",
          "",
          "oracleProperty({",
          '  id: "leaked-state",',
          "  law: {",
          '    statement: "Check returns clean and setup returns setup.",',
          '    authority: "Fixture contract.",',
          '    limits: "Two modes.",',
          "  },",
          '  owns: ["src/state.ts#runStep"],',
          "  model: ({ mode }: Input) => (mode === 'setup' ? 'setup' : 'clean'),",
          "  reached: ({ mode }: Input) => [mode],",
          "  histories: {",
          "    arbitrary: fc.constant<Input>({ mode: 'check', flag: true }),",
          "    runs: 5,",
          "    fixedSeeds: [1],",
          '    states: ["check", "setup"],',
          "    constructed: [",
          '      { name: "check first", enters: ["check"], build: (): Input => ({ mode: "check", flag: true }) },',
          '      { name: "setup second", enters: ["setup"], build: (): Input => ({ mode: "setup", flag: true }) },',
          "    ],",
          "  },",
          "  driver: ({ mode, flag }, observe) => {",
          '    observe("result", runStep(mode, flag));',
          "  },",
          "  check: (_input, observations, expected) =>",
          '    differs("result", "leaked-state", observations[0]?.value, expected) ?? pass,',
          "  calibrations: [",
          "    {",
          '      name: "wrong answer",',
          '      law: "leaked-state",',
          '      history: { constructed: "check first" },',
          '      corrupt: (trace) => trace.map((o) => ({ ...o, value: "corrupted" })),',
          "    },",
          "  ],",
          "});",
        ),
      });

      const normal = await run(root, { cwd: pkg, io: capture().io, seed: "1", cache: false });
      const exhaustive = await run(root, {
        cwd: pkg,
        io: capture().io,
        seed: "1",
        exhaustive: true,
        cache: false,
      });
      const summaryOf = (res: typeof normal) => ({
        exitCode: res.exitCode,
        killed: res.packages[0]?.killed,
        gaps: Array.map(res.packages[0]?.gaps ?? [], ({ id, outcome }) => [id, outcome]),
      });
      expect(summaryOf(normal)).toEqual(summaryOf(exhaustive));
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "runs tight byte loops with JIT active and kills endless-loop mutants by bounded work",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "loops"), "@fixture/loops", {
        "src/checksum.ts": lines(
          "export function checksum(bytes: Uint8Array, table: Uint32Array): number {",
          "  let sum = -1;",
          "  for (const byte of bytes) {",
          "    sum = (table[(sum ^ byte) & 255] ?? 0) ^ (sum >>> 8);",
          "  }",
          "  return ~sum >>> 0;",
          "}",
          "export function advance(limit: number): number {",
          "  let at = 0;",
          "  while (at < limit) {",
          "    at = at + 1;",
          "  }",
          "  return at;",
          "}",
        ),
        "src/checksum.oracle.test.ts": lines(
          'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
          'import { advance, checksum } from "./checksum.ts";',
          "",
          "const TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {",
          "  let value = byte;",
          "  for (let bit = 0; bit < 8; bit += 1) {",
          "    value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;",
          "  }",
          "  return value;",
          "});",
          "const BIG = new Uint8Array(2 * 1024 * 1024);",
          "for (let i = 0; i < BIG.length; i += 1) {",
          "  BIG[i] = i & 255;",
          "}",
          "",
          "const referenceChecksum = (bytes: Uint8Array): number => {",
          "  let crc = 0xffffffff;",
          "  for (let i = 0; i < bytes.length; i += 1) {",
          "    crc ^= bytes[i] ?? 0;",
          "    for (let b = 0; b < 8; b += 1) {",
          "      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));",
          "    }",
          "  }",
          "  return ~crc >>> 0;",
          "};",
          "const EXPECTED_BIG = referenceChecksum(BIG);",
          "",
          "oracleProperty({",
          '  id: "loop-bounds",',
          "  law: {",
          '    statement: "advance counts up to limit and checksum matches CRC32.",',
          '    authority: "Fixture contract.",',
          '    limits: "Small non-negative counts and fixed 2 MiB buffer.",',
          "  },",
          '  owns: ["src/checksum.ts#advance", "src/checksum.ts#checksum"],',
          "  model: (limit: number) => ({ count: limit, big: limit === 0 ? EXPECTED_BIG : 0 }),",
          '  reached: (limit: number) => [limit === 0 ? "zero" : "positive"],',
          "  histories: {",
          "    arbitrary: fc.integer({ min: 0, max: 30 }),",
          "    runs: 60,",
          "    fixedSeeds: [1],",
          '    states: ["zero", "positive"],',
          "    constructed: [",
          '      { name: "zero with big buffer", enters: ["zero"], build: () => 0 },',
          '      { name: "small positive", enters: ["positive"], build: () => 3 },',
          "    ],",
          "  },",
          "  driver: (limit, observe) => {",
          '    observe("count", advance(limit));',
          '    observe("big", limit === 0 ? checksum(BIG, TABLE) : 0);',
          "  },",
          "  check: (_limit, observations, expected) =>",
          '    differs("count", "loop-bounds", observations[0]?.value, expected.count) ??',
          '    differs("big", "loop-bounds", observations[1]?.value, expected.big) ??',
          "    pass,",
          "  calibrations: [",
          "    {",
          '      name: "wrong count",',
          '      law: "loop-bounds",',
          '      history: { constructed: "small positive" },',
          '      corrupt: (trace) => trace.map((o) => (o.checkpoint === "count" ? { ...o, value: -1 } : o)),',
          "    },",
          "  ],",
          "});",
        ),
      });

      const began = performance.now();
      const result = await run(root, { cwd: pkg, io: capture().io, seed: "1", cache: false });
      const elapsedMs = performance.now() - began;
      const [report] = result.packages;
      expect(result.exitCode).toBe(0);
      expect(report?.status).toBe("passed");
      expect(report?.gaps).toEqual([]);
      expect(elapsedMs).toBeLessThan(15_000);
    },
    E2E_TIMEOUT_MS,
  );
});
