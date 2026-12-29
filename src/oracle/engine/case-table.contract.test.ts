import { Array } from "effect";
import { describe, expect, test } from "bun:test";
import type { TestRow } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import { WHOLE_TEST, buildCaseTable, casesReaching, reachesFile } from "./case-table.ts";
import type { RecordedTest } from "./messages.ts";

const MUTANTS = 6;

type History = { readonly calls: number; readonly changed: ReadonlyArray<number> };

const row = (key: string, fields: Partial<TestRow> = {}): readonly [string, TestRow] => [
  key,
  { key, route: "fixed seed", state: "pass", calls: 10, ...fields },
];

const recorded = (
  key: string,
  histories: ReadonlyArray<History>,
  outside: ReadonlyArray<number> = [],
): readonly [string, RecordedTest] => [
  key,
  {
    key,
    position: 0,
    outside: Int32Array.from(outside),
    histories: {
      calls: Int32Array.from(histories, ({ calls }) => calls),
      changed: Int32Array.from(
        Array.flatMap(histories, ({ changed }) => [changed.length, ...changed]),
      ),
      observed: Array.map(histories, (_, index) => `${key} ${index}`),
    },
  },
];

const casesOf = (
  rows: ReadonlyArray<readonly [string, TestRow]>,
  tests: ReadonlyArray<readonly [string, RecordedTest]>,
) => {
  const table = buildCaseTable(rows, new Map(tests), MUTANTS);
  return {
    table,
    reaching: (mutant: number) =>
      globalThis.Array.from(casesReaching(table, mutant), (place) => [
        table.tests[table.testOf[place] ?? -1],
        table.historyOf[place],
      ]),
  };
};

describe("the table of the cases that reach each mutant", () => {
  test("lists each history that a mutant changes a value in, the first of every test before the second of any", () => {
    const { reaching, table } = casesOf(
      [row("a"), row("b")],
      [
        recorded("a", [
          { calls: 5, changed: [1, 2] },
          { calls: 5, changed: [1] },
        ]),
        recorded("b", [
          { calls: 4, changed: [1] },
          { calls: 4, changed: [2] },
        ]),
      ],
    );
    expect(reaching(1)).toEqual([
      ["b", 0],
      ["a", 0],
      ["a", 1],
    ]);
    expect(reaching(2)).toEqual([
      ["a", 0],
      ["b", 1],
    ]);
    expect(Array.map([1, 2, 3], (mutant) => reachesFile(table, mutant))).toEqual([
      true,
      true,
      false,
    ]);
  });

  test("puts a history that costs far more than the others last", () => {
    const { reaching } = casesOf(
      [row("dear"), row("cheap")],
      [
        recorded("dear", [{ calls: 9000, changed: [1] }]),
        recorded("cheap", [
          { calls: 3, changed: [1] },
          { calls: 3, changed: [1] },
        ]),
      ],
    );
    expect(reaching(1).at(-1)).toEqual(["dear", 0]);
  });

  test("takes a test without separate histories as one case, and leaves out what cannot reject", () => {
    const { reaching } = casesOf(
      [
        row("whole", { infected: [3] }),
        row("failing", { infected: [3], state: "fail" }),
        row("random", { infected: [3], route: "random" }),
      ],
      [],
    );
    expect(reaching(3)).toEqual([["whole", WHOLE_TEST]]);
  });

  test("knows the mutants that change a value while the file loads", () => {
    const { reaching, table } = casesOf(
      [row("a"), row("a > (background)", { background: true, infected: [4], route: undefined })],
      [recorded("a", [{ calls: 1, changed: [] }])],
    );
    expect(reaching(4)).toEqual([]);
    expect(reachesFile(table, 4)).toBe(true);
  });

  test("keeps a test's work bound only when no clock can change its count", () => {
    const tests = Array.map(["bounded", "clocked"], (key) =>
      recorded(key, [{ calls: 7, changed: [1] }], [5]),
    );
    const { table } = casesOf(
      [row("bounded", { work: 1.5 }), row("clocked", { work: 1.5, clocked: true })],
      tests,
    );
    expect([...table.workBounds]).toEqual([[0, { ratio: 1.5, calls: 10, outside: new Set([5]) }]]);
  });
});
