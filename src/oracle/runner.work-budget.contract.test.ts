import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Array, Result, Schema } from "effect";
import {
  E2E_TIMEOUT_MS,
  capture,
  fixturePackage,
  lines,
  run,
  scratchDirs,
} from "./runner.testkit.ts";

const PROPERTIES = 12;

const ADVANCE = lines(
  "export function advance(limit: number): number {",
  "  if (limit < 0) {",
  "    return 0;",
  "  }",
  "  let at = 0;",
  "  while (at < limit) {",
  "    at = at + 1;",
  "  }",
  "  return at;",
  "}",
);

const property = (index: number): string =>
  lines(
    "oracleProperty({",
    `  id: "advance-${index}",`,
    "  law: {",
    `    statement: "advance counts up to limit plus ${index}.",`,
    '    authority: "Fixture contract.",',
    '    limits: "Counts from 0 to 220.",',
    "  },",
    '  owns: ["src/advance.ts#advance"],',
    `  model: (limit: number) => limit + ${index},`,
    '  reached: (limit: number) => [limit === 0 ? "zero" : "positive"],',
    "  histories: {",
    "    arbitrary: fc.integer({ min: 0, max: 200 }),",
    "    runs: 60,",
    "    fixedSeeds: [1],",
    '    states: ["zero", "positive"],',
    "    constructed: [",
    '      { name: "zero", enters: ["zero"], build: () => 0 },',
    '      { name: "three", enters: ["positive"], build: () => 3 },',
    "    ],",
    "  },",
    "  driver: (limit, observe) => {",
    `    observe("count", advance(limit) + ${index});`,
    "  },",
    "  check: (_limit, observations, expected) =>",
    `    differs("count", "advance-${index}", observations[0]?.value, expected) ?? pass,`,
    "  calibrations: [",
    "    {",
    '      name: "wrong count",',
    `      law: "advance-${index}",`,
    '      history: { constructed: "three" },',
    "      corrupt: (trace) => trace.map((o) => ({ ...o, value: -1 })),",
    "    },",
    "  ],",
    "});",
  );

const ADVANCE_ORACLE = lines(
  'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
  'import { advance } from "./advance.ts";',
  ...globalThis.Array.from({ length: PROPERTIES }, (_, index) => property(index)),
);

const Results = Schema.fromJsonString(
  Schema.Struct({
    results: Schema.Array(
      Schema.Struct({
        original: Schema.optionalKey(Schema.String),
        replacement: Schema.optionalKey(Schema.String),
        outcome: Schema.String,
        laws: Schema.String.pipe(Schema.Array, Schema.optionalKey),
      }),
    ),
    evidence: Schema.Struct({ budget: Schema.Finite }),
  }),
);

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

describe("the work budget of an oracle file with many tests", () => {
  test.each([false, true])(
    "keeps a surviving mutant as a gap and still kills an endless loop by bounded work (exhaustive: %p)",
    async (exhaustive) => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "advance"), "@fixture/advance", {
        "src/advance.ts": ADVANCE,
        "src/advance.oracle.test.ts": ADVANCE_ORACLE,
      });
      const { packages } = await run(root, {
        cwd: pkg,
        io: capture().io,
        cache: false,
        exhaustive,
      });
      const [report] = packages;
      expect(
        Array.map(report?.gaps ?? [], ({ outcome, original, replacement }) => [
          outcome,
          original,
          replacement,
        ]),
      ).toContainEqual(["survived", "<", "<="]);
      const { results, evidence } = Result.getOrThrow(
        Schema.decodeResult(Results)(readFileSync(join(report?.out ?? "", "results.json"), "utf8")),
      );
      expect(evidence.budget).toBe(0);
      const endless = Array.filter(results, ({ laws }) => laws?.includes("bounded work") === true);
      expect(
        Array.map(endless, ({ outcome, original, replacement }) => [
          outcome,
          original,
          replacement,
        ]),
      ).toEqual([["killed", "+", "-"]]);
    },
    E2E_TIMEOUT_MS,
  );
});
