import { Array } from "effect";
import { describe, expect, test } from "bun:test";
import type { TestRow } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import { buildCaseTable } from "./case-table.ts";
import type { CaseWatch } from "./case-watch.ts";
import type { CasePlace, CaseRun, KeptModules } from "./kept-modules.ts";
import type { RecordedTest } from "./messages.ts";
import type { SearchedFile } from "./search.ts";
import { searchCases } from "./search.ts";

const FILE = "/fixture/leaks.oracle.test.ts";
const TEST_KEY = `${FILE} > leaks > fixed seed 1: generated`;
const VERDICT = [{ property: "leaks", law: "leaks", checkpoint: "out", route: "fixed seed" }];

const watch: CaseWatch = {
  settles: async (running) => {
    await running;
    return true;
  },
  stop: () => undefined,
};

const tableWith = (changedAtLoad: ReadonlyArray<number> = []) => {
  const rows: ReadonlyArray<readonly [string, TestRow]> = [
    [TEST_KEY, { key: TEST_KEY, state: "pass", route: "fixed seed", calls: 20 }],
    ...(changedAtLoad.length > 0
      ? [
          [
            `${FILE} > (background)`,
            { key: `${FILE} > (background)`, background: true as const, infected: changedAtLoad },
          ] as const,
        ]
      : []),
  ];
  const recorded = new Map<string, RecordedTest>([
    [
      TEST_KEY,
      {
        key: TEST_KEY,
        position: 0,
        outside: new Int32Array(),
        histories: {
          changed: Int32Array.from([3, 1, 2, 3, 3, 1, 2, 3]),
          calls: Int32Array.from([10, 10]),
          observed: ["ok-0", "ok-1"],
        },
      },
    ],
  ]);
  return buildCaseTable(rows, recorded, 4);
};

const caseRun = (overrides: Partial<CaseRun>): CaseRun => ({
  ending: "passed",
  error: undefined,
  isRejected: false,
  touchedMutant: true,
  isClocked: false,
  calls: 10,
  observed: "ok",
  route: "fixed seed",
  verdicts: [],
  ...overrides,
});

const rejectedRun = (message: string): CaseRun =>
  caseRun({
    ending: "failed",
    error: new Error(message),
    isRejected: true,
    observed: "bad",
    verdicts: VERDICT,
  });

const searched = (mutants: ReadonlyArray<number>) => ({
  kind: "search" as const,
  file: FILE,
  bundle: FILE,
  mutants: Array.map(mutants, (number) => ({ number, from: 0, hints: [] })),
  tries: 10,
  until: Infinity,
  checksWork: false,
  callBudget: 100_000,
  horizon: 60_000,
});

describe("single-history search catches leaked state without full module rechecks", () => {
  test("rejects a leaked-state false kill in kept modules and kills a real failure without reloading", async () => {
    const loads: Array<number | null> = [];
    const calls: Array<readonly [number, number | null]> = [];
    const file: SearchedFile = {
      table: tableWith(),
      kept: undefined,
      keep: async ({ mutant: loadedFor }): Promise<KeptModules> => {
        loads.push(loadedFor);
        let leaked = false;
        return {
          has: async () => true,
          run: async (place: CasePlace, mutant: number | null) => {
            calls.push([place.history, mutant]);
            if (mutant === null) {
              leaked = false;
              return caseRun({ observed: `ok-${place.history}`, touchedMutant: false });
            }
            if (mutant === 1) {
              if (place.history === 0) {
                leaked = true;
                return caseRun({ observed: "ok-0" });
              }
              if (leaked) {
                leaked = false;
                return rejectedRun("stale trigger");
              }
              return caseRun({ observed: "ok-1" });
            }
            if (mutant === 2 && place.history === 1) {
              return rejectedRun("real failure");
            }
            return caseRun({ observed: `ok-${place.history}` });
          },
        };
      },
    };

    const leakedOutcome = await searchCases(file, searched([1]), watch);
    expect(leakedOutcome.rejected).toEqual([]);
    expect(leakedOutcome.unclear).toEqual([1]);

    loads.length = 0;
    calls.length = 0;
    file.kept = undefined;
    const realOutcome = await searchCases(file, searched([2]), watch);
    expect(realOutcome.rejected).toMatchObject([
      { mutant: 2, place: 1, message: "Error: real failure" },
    ]);
    expect(realOutcome.unclear).toEqual([]);
    expect(loads).toEqual([null]);
    expect(calls).toEqual([
      [0, 2],
      [1, 2],
      [1, null],
      [1, 2],
    ]);
  });

  test("forgets kept modules and marks unclear when the post-clean mutated rerun cuts", async () => {
    let mutantRuns = 0;
    const file: SearchedFile = {
      table: tableWith(),
      kept: undefined,
      keep: async (): Promise<KeptModules> => ({
        has: async () => true,
        run: async (place, mutant) => {
          if (mutant === null) {
            return caseRun({ observed: `ok-${place.history}`, touchedMutant: false });
          }
          if (place.history === 0) {
            mutantRuns += 1;
            return mutantRuns === 1 ? rejectedRun("first") : caseRun({ ending: "cut" });
          }
          return caseRun({ observed: `ok-${place.history}` });
        },
      }),
    };

    const outcome = await searchCases(file, searched([1]), watch);
    expect(outcome.rejected).toEqual([]);
    expect(outcome.unclear).toEqual([1]);
    expect(file.kept).toBeUndefined();
  });

  test("repeats non-first rejections in freshly loaded modules and checks unmutated in inOwnModules", async () => {
    const loads: Array<number | null> = [];
    const file: SearchedFile = {
      table: tableWith([1, 2, 3]),
      kept: undefined,
      keep: async ({ mutant: loadedFor }): Promise<KeptModules> => {
        loads.push(loadedFor);
        let leaked = false;
        return {
          has: async () => true,
          run: async (place, mutant) => {
            if (mutant === null) {
              return place.history === 0 && loads.includes(3)
                ? rejectedRun("fails unmutated alone")
                : caseRun({ observed: `ok-${place.history}`, touchedMutant: false });
            }
            if (mutant === 1) {
              if (place.history === 0) {
                leaked = true;
                return caseRun({ observed: "ok-0" });
              }
              return leaked ? rejectedRun("leaked in own") : caseRun({ observed: "ok-1" });
            }
            if (mutant === 2) {
              return place.history === 1
                ? rejectedRun("consistent in own")
                : caseRun({ observed: "ok-0" });
            }
            return rejectedRun("order dependent");
          },
        };
      },
    };

    const leaked = await searchCases(file, searched([1]), watch);
    expect(leaked.rejected).toEqual([]);
    expect(leaked.unclear).toEqual([1]);
    expect(loads).toEqual([1, null, 1]);

    loads.length = 0;
    const real = await searchCases(file, searched([2]), watch);
    expect(real.rejected).toMatchObject([
      { mutant: 2, place: 1, message: "Error: consistent in own" },
    ]);
    expect(real.unclear).toEqual([]);
    expect(loads).toEqual([2, 2]);

    loads.length = 0;
    const unmutatedFails = await searchCases(file, searched([3]), watch);
    expect(unmutatedFails.rejected).toEqual([]);
    expect(unmutatedFails.unclear).toEqual([3]);
  });
});
