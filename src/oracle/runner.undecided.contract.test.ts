import { Array, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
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
  writeFiles,
} from "./runner.testkit.ts";

const AGAIN = /progress undecided: \d+ mutants/;

const COUNTS_LOADS = lines(
  'import { appendFileSync, readFileSync } from "node:fs";',
  'appendFileSync("loads.txt", ".");',
  'const load = readFileSync("loads.txt", "utf8").length;',
);

const HANGS_ONCE = lines(
  'import { existsSync, writeFileSync } from "node:fs";',
  "const hangOnce = (): void => {",
  '  if (!existsSync("hung.txt")) {',
  '    writeFileSync("hung.txt", "");',
  "    for (;;) {}",
  "  }",
  "};",
);

const SPINS_ONCE = lines(
  'import { existsSync, writeFileSync } from "node:fs";',
  "const spinOnce = (): void => {",
  '  if (!existsSync("spun.txt")) {',
  '    writeFileSync("spun.txt", "");',
  "    for (let at = Date.now(); ; at += 1) {",
  "      isAdult(at);",
  "    }",
  "  }",
  "};",
);

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const adultWith = (root: string, header: string, driver: string): string =>
  fixturePackage(join(root, "adult"), "@fixture/adult", {
    "src/adult.ts": ADULT,
    "src/adult.oracle.test.ts": `${header}${String.replace('    observe("adult", isAdult(age));', driver)(adultOracle())}`,
  });

describe("starship oracle judges an undecided mutant once more with nothing else running", () => {
  test(
    "keeps its kill when the tests that varied under load agree alone, and never keeps the result for a later run",
    async () => {
      const root = scratch.make();
      const pkg = adultWith(
        root,
        COUNTS_LOADS,
        '    observe("adult", isAdult(age));\n    observe("load", load <= 3 ? load : 0);',
      );
      const output = capture();
      const result = await run(root, { cwd: pkg, io: output.io, contexts: 1 });
      expect(output.stderr()).toMatch(AGAIN);
      expect(result.packages[0]).toMatchObject({ status: "passed", gaps: [], reused: false });
      const again = await run(root, { cwd: pkg, io: capture().io, contexts: 1 });
      expect(again.packages[0]).toMatchObject({ status: "passed", reused: false });
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "keeps the kill of a mutant that only the clock cut the first time",
    async () => {
      const root = scratch.make();
      const pkg = adultWith(
        root,
        HANGS_ONCE,
        lines(
          "    const adult = isAdult(age);",
          "    if (adult !== age >= 18) {",
          "      hangOnce();",
          "    }",
          '    observe("adult", adult);',
        ),
      );
      const output = capture();
      const result = await run(root, { cwd: pkg, io: output.io, contexts: 1, exhaustive: true });
      expect(output.stderr()).toContain("progress undecided: 1 mutants");
      expect(result.packages[0]).toMatchObject({ status: "passed", gaps: [] });
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "gives an authored mutant whose count a clock could move the same second run",
    async () => {
      const root = scratch.make();
      const pkg = adultWith(
        root,
        SPINS_ONCE,
        lines(
          "    const adult = isAdult(age);",
          "    if (adult !== age >= 18) {",
          "      spinOnce();",
          "    }",
          '    observe("adult", adult);',
        ),
      );
      writeFiles(root, {
        "mutants/older.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            id: "older",
            source: "src/adult.ts",
            find: "age >= 18",
            replace: "age >= 19",
            intent: "one year too late",
            author: "fixture",
          }),
        ),
      });
      const result = await run(root, {
        cwd: pkg,
        io: capture().io,
        contexts: 1,
        authored: join(root, "mutants"),
        only: "authored:older",
      });
      expect(existsSync(join(pkg, "spun.txt"))).toBe(true);
      expect(result.packages[0]).toMatchObject({ mutants: 1, killed: 1, gaps: [] });
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "reports a mutant that only varying tests reach as an indeterminate gap",
    async () => {
      const root = scratch.make();
      const pkg = adultWith(
        root,
        COUNTS_LOADS,
        '    observe("adult", isAdult(age));\n    observe("load", load);',
      );
      const output = capture();
      const { packages } = await run(root, { cwd: pkg, io: output.io, contexts: 1 });
      const gaps = packages[0]?.gaps ?? [];
      expect(gaps.length).toBeGreaterThan(0);
      expect(new Set(Array.map(gaps, ({ outcome }) => outcome))).toEqual(
        new Set(["indeterminate"]),
      );
      expect(output.stdout()).toContain("    gap indeterminate adult.ts:M");
      expect(output.stdout()).not.toContain("gap survived");
      expect(Array.join(packages[0]?.problems ?? [], "\n")).toContain(
        `undecided: 0 timeout and ${gaps.length} indeterminate gap(s)`,
      );
    },
    E2E_TIMEOUT_MS,
  );
});

describe("the outcome of a gap", () => {
  test("names an undecided mutant indeterminate or timeout, and a judged one survived", async () => {
    const root = scratch.make();
    const pkg = adultWith(root, "", '    observe("adult", isAdult(age));');
    const at = { source: "src/adult.ts", function: "isAdult" };
    const direct = { ...at, outcome: "survived", class: "indeterminate" };
    const reached = { ...at, outcome: "uncovered" };
    const results = [
      { ...direct, id: "adult.ts:M1" },
      { ...reached, id: "adult.ts:M2", class: "indeterminate", detectedOutcome: "indeterminate" },
      { ...reached, id: "adult.ts:M3", detectedOutcome: "timeout" },
      { ...reached, id: "adult.ts:M4", class: "not-observed", detectedOutcome: "not-observed" },
      { ...direct, id: "adult.ts:M5", outcome: "type-error" },
    ];
    const baseline = [{ file: "src/adult.oracle.test.ts", passed: 3 }];
    const { packages } = await run(root, {
      cwd: pkg,
      io: capture().io,
      fake: {
        results: Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ baseline, results }),
        ),
      },
    });
    expect(Array.map(packages[0]?.gaps ?? [], ({ id, outcome }) => [id, outcome])).toEqual([
      ["adult.ts:M1", "indeterminate"],
      ["adult.ts:M2", "indeterminate"],
      ["adult.ts:M3", "timeout"],
      ["adult.ts:M4", "survived"],
    ]);
    expect(Array.join(packages[0]?.problems ?? [], "\n")).toContain(
      "undecided: 1 timeout and 2 indeterminate gap(s)",
    );
  });
});
