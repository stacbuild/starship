import { Array, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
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
} from "./runner.testkit.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const both = async (files: Readonly<Record<string, string>>) => {
  const root = scratch.make();
  const pkg = fixturePackage(join(root, "riders"), "@fixture/riders", files);
  const settings = { cwd: pkg, io: capture().io, cache: false };
  const searched = await run(root, settings);
  const exhaustive = await run(root, { ...settings, exhaustive: true });
  return Array.map([searched, exhaustive], ({ exitCode, packages: [report] }) => ({
    exitCode,
    failures: report?.failures,
    mutants: report?.mutants,
    killed: report?.killed,
    gaps: Array.map(report?.gaps ?? [], ({ outcome, id }) => `${outcome} ${id}`),
    problems: report?.problems,
  }));
};

const own = (oracle: string, entry: string, ...more: ReadonlyArray<string>): string =>
  String.replace(
    `owns: ["${entry}"]`,
    `owns: [${Array.join(
      Array.map([entry, ...more], (each) => `"${each}"`),
      ", ",
    )}]`,
  )(oracle);

const LABEL = lines(
  "export const labelOf = (age: number): string => {",
  '  return age > 0 ? "aged" : "new";',
  "};",
);

const labelOracle = (check: string, owns = '"src/label.ts", "src/adult.ts"'): string =>
  lines(
    'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
    'import { labelOf } from "./label.ts";',
    'import { isAdult } from "./adult.ts";',
    "oracleProperty({",
    '  id: "label",',
    '  law: { statement: "For every age, the label is aged exactly above zero.", authority: "Fixture.", limits: "Ages 0 to 40." },',
    `  owns: [${owns}],`,
    '  model: (age: number) => (age > 0 ? "aged" : "new"),',
    '  reached: (age: number) => [age > 0 ? "aged" : "new"],',
    "  histories: {",
    "    arbitrary: fc.integer({ min: 0, max: 40 }),",
    "    runs: 20,",
    "    fixedSeeds: [1],",
    '    states: ["aged", "new"],',
    "    constructed: [",
    '      { name: "zero", enters: ["new"], build: () => 0 },',
    '      { name: "one", enters: ["aged"], build: () => 1 },',
    "    ],",
    "  },",
    "  driver: (age, observe) => {",
    '    observe("label", labelOf(age));',
    '    observe("adult", isAdult(age));',
    "  },",
    `  check: (age, observations, expected) => ${check},`,
    "  calibrations: [",
    "    {",
    '      name: "wrong label",',
    '      law: "label",',
    '      history: { constructed: "one" },',
    '      corrupt: (trace) => trace.map((o) => ({ ...o, value: "none" })),',
    "    },",
    "  ],",
    "});",
  );

const LABEL_ONLY = 'differs("label", "label", observations[0]?.value, expected) ?? pass';

const LABEL_AND_ADULT = `differs("label", "label", observations[0]?.value, expected) ?? differs("adult", "label", observations[1]?.value, age >= 18) ?? pass`;

describe("starship oracle checks that a law earns each owns entry", () => {
  test(
    "reports an owned file whose mutants the law never reaches, by default and with --exhaustive",
    async () => {
      const [searched, exhaustive] = await both({
        "src/adult.ts": ADULT,
        "src/label.ts": LABEL,
        "src/adult.oracle.test.ts": own(adultOracle(), "src/adult.ts#isAdult", "src/label.ts"),
        "src/label.oracle.test.ts": labelOracle(LABEL_ONLY, '"src/label.ts"'),
      });
      expect(searched?.failures).toEqual([]);
      expect(searched?.gaps).toEqual([
        "free-rider src/adult.oracle.test.ts#adult-at-eighteen:src/label.ts",
      ]);
      expect(Array.join(searched?.problems ?? [], "\n")).toContain(
        'law "adult-at-eighteen" in src/adult.oracle.test.ts claims src/label.ts but reaches 0 mutants in it',
      );
      expect(searched?.exitCode).toBe(1);
      expect(exhaustive).toEqual(searched);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "probes a law whose reached mutants other laws killed, and reports it when it kills none of them",
    async () => {
      const files = {
        "src/adult.ts": ADULT,
        "src/label.ts": LABEL,
        "src/adult.oracle.test.ts": adultOracle({ owns: "src/adult.ts" }),
      };
      const [searched, exhaustive] = await both({
        ...files,
        "src/label.oracle.test.ts": labelOracle(LABEL_ONLY),
      });
      expect(searched?.failures).toEqual([]);
      expect(searched?.gaps).toEqual(["free-rider src/label.oracle.test.ts#label:src/adult.ts"]);
      expect(Array.join(searched?.problems ?? [], "\n")).toMatch(
        /law "label" in src\/label\.oracle\.test\.ts reaches [1-9]\d* mutant\(s\) in src\/adult\.ts but kills 0/,
      );
      expect(searched?.exitCode).toBe(1);
      expect(exhaustive).toEqual(searched);

      const earned = await both({
        ...files,
        "src/label.oracle.test.ts": labelOracle(LABEL_AND_ADULT),
      });
      for (const { exitCode, gaps, problems } of earned) {
        expect(gaps).toEqual([]);
        expect(problems).toEqual([]);
        expect(exitCode).toBe(0);
      }
    },
    E2E_TIMEOUT_MS,
  );
});
