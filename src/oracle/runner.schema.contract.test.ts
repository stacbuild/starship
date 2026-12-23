import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { EngineKind } from "./engine/build.ts";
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

const TSCONFIG = JSON.stringify({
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
});

const CARD = lines(
  'import { Schema } from "effect";',
  "export const Card = Schema.Struct({",
  String.raw`  last4: Schema.String.check(Schema.isPattern(/^\d{4}$/)),`,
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

describe("the schema mistakes of starship oracle", () => {
  test(
    "are killed, rejected by TypeScript, or a gap, and both engines agree on each",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "card"), "@fixture/card", {
        "tsconfig.json": TSCONFIG,
        "src/card.ts": CARD,
        "src/card.oracle.test.ts": CARD_ORACLE,
      });
      mkdirSync(join(pkg, "node_modules"), { recursive: true });
      symlinkSync(EFFECT, join(pkg, "node_modules/effect"), "dir");
      const runOn = async (engine: EngineKind) => {
        const { io, stdout } = capture();
        const { packages } = await run(root, { cwd: pkg, io, seed: "1", engine });
        return { report: packages[0], stdout: stdout() };
      };

      const bun = await runOn("bun");
      const node = await runOn("node");

      expect(bun.report?.gaps).toEqual([
        {
          id: "card.ts:M5",
          key: expect.any(String),
          outcome: "survived",
          source: "src/card.ts",
          line: 4,
          original: 'Schema.Literals(["Forlì", "Łódź", "Zürich"])',
          replacement: 'Schema.Literals(["Forlì", "Łódź"])',
        },
      ]);
      expect(bun.report?.typeErrors).toBe(3);
      expect(bun.report?.exitCode).toBe(1);
      expect(node.report).toEqual(bun.report);
      for (const { stdout } of [bun, node]) {
        expect(stdout).toContain(" killed, 3 rejected by TypeScript, 1 gap(s), 0 unowned");
      }
    },
    E2E_TIMEOUT_MS,
  );
});
