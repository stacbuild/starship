import { Array, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  E2E_TIMEOUT_MS,
  capture,
  fixturePackage,
  lines,
  run,
  scratchDirs,
} from "./runner.testkit.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const EFFECT = dirname(fileURLToPath(import.meta.resolve("effect/package.json")));

const TSCONFIG = Result.getOrThrow(
  Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
    compilerOptions: {
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      module: "esnext",
      moduleResolution: "bundler",
      allowImportingTsExtensions: true,
      types: [],
    },
    include: ["src"],
  }),
);

const CARD = lines(
  'import { Schema } from "effect";',
  "export const Card = Schema.Struct({",
  globalThis.String.raw`  last4: Schema.String.check(Schema.isPattern(/^\d{4}$/)),`,
  '  city: Schema.Literals(["Forlì", "Łódź", "Zürich"]),',
  "  tags: Schema.Array(Schema.String),",
  "});",
  "export const isCard = (value: unknown): boolean => Schema.is(Card)(value);",
  "export const tagLengths = (card: typeof Card.Type): ReadonlyArray<number> =>",
  "  card.tags.map((tag) => tag.length);",
);

const CARD_ORACLE = lines(
  'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
  'import { isCard, tagLengths } from "./card.ts";',
  "",
  "const card = (last4: string, city: string) => () => ({ last4, city });",
  'const isGood = (last4: string) => last4 === "1234";',
  "",
  "oracleProperty({",
  '  id: "card-digits",',
  "  law: {",
  '    statement: "A card has exactly four digits, and each tag has a length.",',
  '    authority: "Fixture contract.",',
  '    limits: "Three numbers and two of three cities.",',
  "  },",
  '  owns: ["src/card.ts"],',
  "  model: ({ last4 }: { last4: string; city: string }) => ({ isCard: isGood(last4), lengths: [2] }),",
  '  reached: ({ last4 }) => [isGood(last4) ? "good" : "bad"],',
  "  histories: {",
  "    arbitrary: fc.record({",
  '      last4: fc.constantFrom("1234", "12345", "123"),',
  '      city: fc.constantFrom("Forlì", "Łódź"),',
  "    }),",
  "    runs: 10,",
  "    fixedSeeds: [1],",
  '    states: ["good", "bad"],',
  "    constructed: [",
  '      { name: "four digits", enters: ["good"], build: card("1234", "Łódź") },',
  '      { name: "five digits", enters: ["bad"], build: card("12345", "Forlì") },',
  "    ],",
  "  },",
  "  driver: ({ last4, city }, observe) => {",
  '    const tags = ["ab"];',
  '    const lengths = tagLengths({ last4, city: "Forlì", tags });',
  '    observe("card", { isCard: isCard({ last4, city, tags }), lengths });',
  "  },",
  "  check: (_card, observations, expected) =>",
  '    differs("card", "card-digits", observations[0]?.value, expected) ?? pass,',
  "  calibrations: [",
  "    {",
  '      name: "no answer",',
  '      law: "card-digits",',
  '      history: { constructed: "four digits" },',
  "      corrupt: (trace) => trace.map((o) => ({ ...o, value: null })),",
  "    },",
  "  ],",
  "});",
);

const NAMES = lines(
  'import { Effect, Schema } from "effect";',
  'import { Tag } from "./tag.ts";',
  "const Name = Schema.fromJsonString(Schema.String);",
  "const readJson = Schema.decodeUnknownEffect(Name);",
  "export const readName = (raw: string) => Schema.decodeUnknownEffect(Name)(raw).pipe(Effect.orDie);",
  "export const readAgain = (raw: string) => readJson(raw).pipe(Effect.orDie);",
  "export const visit = (raws: ReadonlyArray<string>) =>",
  "  Effect.forEach(raws, readName, { concurrency: 1, discard: true });",
  "export const readAll = (raws: ReadonlyArray<string>) =>",
  '  Effect.forEach(raws, readAgain, { concurrency: "unbounded" });',
  "export const Told = Schema.String.annotate({",
  '  description: "A name",',
  "  examples: [`${1 + 1}`, String({ a: 1, ok: true })],",
  '  message: "bad",',
  "});",
  "export class Row extends Schema.Opaque<Row>()(Schema.Struct({})) {}",
  "export const tagged = (description: string) => Tag.annotate({ description });",
  "export const listed = (what: string) => Row.annotate({ description: what });",
);

const NAMES_ORACLE = lines(
  'import { Effect, Exit } from "effect";',
  'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
  'import { readAll, visit } from "./names.ts";',
  "",
  "const told = (run: () => Effect.Effect<unknown>): unknown => {",
  "  const exit = Effect.runSyncExit(Effect.suspend(run));",
  '  return Exit.isSuccess(exit) ? (exit.value ?? "nothing") : "crash";',
  "};",
  "",
  "oracleProperty({",
  '  id: "names-read",',
  "  law: {",
  '    statement: "Every name is read in order, and a visit returns nothing.",',
  '    authority: "Fixture contract.",',
  '    limits: "One or two names.",',
  "  },",
  '  owns: ["src/names.ts"],',
  '  model: (names: ReadonlyArray<string>) => ({ names, visited: "nothing" }),',
  '  reached: (names) => [names.length === 1 ? "one" : "two"],',
  "  histories: {",
  '    arbitrary: fc.array(fc.constantFrom("Ada", "Lin"), { minLength: 1, maxLength: 2 }),',
  "    runs: 5,",
  "    fixedSeeds: [1],",
  '    states: ["one", "two"],',
  "    constructed: [",
  '      { name: "one name", enters: ["one"], build: () => ["Ada"] },',
  '      { name: "two names", enters: ["two"], build: () => ["Ada", "Lin"] },',
  "    ],",
  "  },",
  "  driver: (names, observe) => {",
  "    const raws = names.map((name) => JSON.stringify(name));",
  '    observe("names", { names: told(() => readAll(raws)), visited: told(() => visit(raws)) });',
  "  },",
  "  check: (_names, observations, expected) =>",
  '    differs("names", "names-read", observations[0]?.value, expected) ?? pass,',
  "  calibrations: [",
  "    {",
  '      name: "no answer",',
  '      law: "names-read",',
  '      history: { constructed: "one name" },',
  "      corrupt: (trace) => trace.map((o) => ({ ...o, value: null })),",
  "    },",
  "  ],",
  "});",
);

const Results = Schema.fromJsonString(
  Schema.Struct({
    results: Schema.Array(
      Schema.Struct({
        operator: Schema.String,
        original: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
);

const effectPackage = (dir: string, name: string, files: Readonly<Record<string, string>>) => {
  const pkg = fixturePackage(dir, name, { "tsconfig.json": TSCONFIG, ...files });
  mkdirSync(join(pkg, "node_modules"), { recursive: true });
  symlinkSync(EFFECT, join(pkg, "node_modules/effect"), "dir");
  return pkg;
};

describe("the schema mistakes of starship oracle", () => {
  test(
    "are killed, rejected by TypeScript, or a gap",
    async () => {
      const root = scratch.make();
      const pkg = effectPackage(join(root, "card"), "@fixture/card", {
        "src/card.ts": CARD,
        "src/card.oracle.test.ts": CARD_ORACLE,
      });
      const { io, stdout } = capture();
      const [report] = (await run(root, { cwd: pkg, io, seed: "1" })).packages;

      expect(report?.gaps).toMatchObject([
        {
          id: "card.ts:M5",
          outcome: "survived",
          source: "src/card.ts",
          line: 4,
          original: 'Schema.Literals(["Forlì", "Łódź", "Zürich"])',
          replacement: 'Schema.Literals(["Forlì", "Łódź"])',
        },
      ]);
      expect(report?.typeErrors).toBe(3);
      expect(report?.exitCode).toBe(1);
      expect(stdout()).toContain(" killed, 3 rejected by TypeScript, 1 gap(s), 0 unowned");
    },
    E2E_TIMEOUT_MS,
  );

  test.each([false, true])(
    "leave the steps after a decoder, a concurrency, and documentation alone (exhaustive: %p)",
    async (exhaustive) => {
      const root = scratch.make();
      const pkg = effectPackage(join(root, "names"), "@fixture/names", {
        "src/names.ts": NAMES,
        "src/tag.ts": 'import { Schema } from "effect";\nexport const Tag = Schema.String;\n',
        "src/names.oracle.test.ts": NAMES_ORACLE,
      });
      const [report] = (
        await run(root, { cwd: pkg, io: capture().io, seed: "1", cache: false, exhaustive })
      ).packages;
      const { results } = Result.getOrThrow(
        Schema.decodeResult(Results)(readFileSync(join(report?.out ?? "", "results.json"), "utf8")),
      );
      const originalsOf = (operator: string) =>
        Array.flatMap(results, (mutant) => (mutant.operator === operator ? [mutant.original] : []));

      expect(originalsOf("schema-step-gone")).toEqual([]);
      expect(originalsOf("value-undefined")).toContain(
        "Schema.decodeUnknownEffect(Name)(raw).pipe(Effect.orDie)",
      );
      expect(originalsOf("value-undefined")).toContain("readJson(raw).pipe(Effect.orDie)");
      expect(originalsOf("field-drop")).toEqual(["discard: true", 'message: "bad"']);
      expect(originalsOf("arithmetic-swap")).toEqual([]);
      expect(originalsOf("bool-flip")).toEqual(["true"]);
      expect(originalsOf("value-undefined")).not.toContain("String({ a: 1, ok: true })");
      expect(
        Array.filter(originalsOf("value-undefined"), (original) =>
          String.includes(".annotate(")(original ?? ""),
        ),
      ).toEqual([]);
      expect(Array.map(report?.gaps ?? [], ({ original }) => original)).toEqual(['message: "bad"']);
      expect(report?.unowned).toBe(0);
    },
    E2E_TIMEOUT_MS,
  );
});
