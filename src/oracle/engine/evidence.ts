import { Array, Function, Order, String } from "effect";
import { baselineOf, outcomeOf, passOf } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { Baseline, Pass, Unit } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import {
  MUTANT_LIMIT_MS,
  backstopMs,
  callBudget,
  countOnly,
  judgingFiles,
  mostCallsOf,
  valueChangesOf,
} from "@tanstack/oracles/oracle-gaps/plan.mjs";
import type { FinishedCopy } from "./messages.ts";

export type UnmutatedRuns = readonly [first: FinishedCopy, second: FinishedCopy];

type TimedTest = { readonly key: string; readonly ms: number };

type FileEvidence = {
  readonly tests: ReadonlyArray<TimedTest>;
  readonly ignored: ReadonlyArray<string>;
  readonly callBudget: number;
  readonly callBudgetFor: (select: ReadonlyArray<string> | null) => number;
  readonly horizonMs: number;
  readonly limitMs: number;
};

export type Evidence = {
  readonly first: Pass;
  readonly second: Pass;
  readonly judging: ReadonlyArray<string>;
  readonly broken: ReadonlySet<string>;
  readonly failingLaws: ReadonlySet<string>;
  readonly baseline: Baseline;
  readonly valueChanges: ReadonlyMap<string, ReadonlySet<number>>;
  readonly unmutated: ReadonlyMap<string, Unit>;
  readonly fileWork: ReadonlyMap<string, number>;
  readonly ofFile: (file: string) => FileEvidence;
};

const SLOWER_THAN_UNMUTATED = 5;

export const fileOf = (key: string): string => String.split(key, " > ")[0] ?? key;

export const backgroundOf = (file: string): string => `${file} > (background)`;

const testsOf = (first: Pass, second: Pass): ReadonlyMap<string, ReadonlyArray<TimedTest>> => {
  const tests = new Map<string, Array<TimedTest>>();
  for (const [key, row] of first.rows) {
    if (row.background !== true) {
      const file = fileOf(key);
      const ms = Math.min(row.ms ?? 0, second.rows.get(key)?.ms ?? Infinity);
      const known = tests.get(file) ?? [];
      known.push({ key, ms });
      tests.set(file, known);
    }
  }
  return tests;
};

const testCallsOf = (first: Pass, second: Pass): ReadonlyMap<string, number> => {
  const calls = new Map<string, number>();
  for (const [key, row] of first.rows) {
    if (row.background !== true) {
      calls.set(key, Math.max(row.calls ?? 0, second.rows.get(key)?.calls ?? 0));
    }
  }
  return calls;
};

const fileWorkOf = ({ work }: Baseline): ReadonlyMap<string, number> => {
  const totals = new Map<string, number>();
  for (const [key, calls] of work) {
    const file = fileOf(key);
    totals.set(file, (totals.get(file) ?? 0) + calls);
  }
  return totals;
};

export const readEvidence: {
  (
    oracleFiles: ReadonlySet<string>,
    options: { readonly hangLimit: number },
  ): (runs: ReadonlyMap<string, UnmutatedRuns>) => Evidence;
  (
    runs: ReadonlyMap<string, UnmutatedRuns>,
    oracleFiles: ReadonlySet<string>,
    options: { readonly hangLimit: number },
  ): Evidence;
} = Function.dual(
  3,
  (
    runs: ReadonlyMap<string, UnmutatedRuns>,
    oracleFiles: ReadonlySet<string>,
    options: { readonly hangLimit: number },
  ): Evidence => {
    const files = [...runs.keys()];
    const passed = (of: ReadonlyArray<string>, run: 0 | 1): Pass =>
      passOf([
        Array.flatMap(of, (file) => {
          const unit = runs.get(file)?.[run].unit;
          return unit === undefined ? [] : [unit];
        }),
      ]);
    const first = passed(files, 0);
    const broken = new Set(Array.filter(files, (file) => first.failing.get(file)?.[0] === file));
    const judging = judgingFiles({
      files,
      oracleFiles,
      failed: new Set(first.failed.keys()),
      broken,
      ordinary: false,
    });
    for (const key of first.rows.keys()) {
      if (broken.has(fileOf(key))) {
        first.rows.delete(key);
      }
    }
    const second = passed(judging, 1);
    const failingLaws = new Set([...first.failing.values()].flat());
    const baseline = baselineOf(first.rows, second.rows, [...failingLaws]);
    const mostCalls = mostCallsOf([first.rows, second.rows]);
    const tests = testsOf(first, second);
    const testCalls = testCallsOf(first, second);
    const slowest = (file: string): number =>
      Math.max(...Array.map(runs.get(file) ?? [], ({ unit }) => unit.seconds));
    const ignored = Array.sort([...baseline.leftOut], Order.String);
    const describeFile = (file: string): FileEvidence => {
      const fileBudget = callBudget(mostCalls.get(file));
      return {
        tests: tests.get(file) ?? [],
        ignored: Array.filter(ignored, (key) => fileOf(key) === file),
        callBudget: fileBudget,
        callBudgetFor: (select) =>
          select === null
            ? fileBudget
            : callBudget(Math.max(0, ...Array.map(select, (key) => testCalls.get(key) ?? 0))),
        horizonMs: backstopMs(options.hangLimit, runs.get(file)?.[0].unit.seconds ?? 0),
        limitMs: Math.max(MUTANT_LIMIT_MS, SLOWER_THAN_UNMUTATED * 1000 * slowest(file)),
      };
    };
    const described = new Map(Array.map(judging, (file) => [file, describeFile(file)]));
    return {
      first,
      second,
      judging,
      broken,
      failingLaws,
      baseline,
      valueChanges: valueChangesOf([first.rows, second.rows]),
      unmutated: new Map(Array.map(first.units, (unit) => [unit.file, unit])),
      fileWork: fileWorkOf(baseline),
      ofFile: (file) => described.get(file) ?? describeFile(file),
    };
  },
);

export const kills: {
  (unit: Unit): (arg0: Evidence) => boolean;
  (arg0: Evidence, unit: Unit): boolean;
} = Function.dual(
  2,
  ({ baseline }: Evidence, unit: Unit): boolean =>
    outcomeOf([countOnly(unit, baseline.work)], baseline.leftOut).outcome === "killed",
);

export const passesAlone: {
  (unit: Unit): (arg0: Evidence) => boolean;
  (arg0: Evidence, unit: Unit): boolean;
} = Function.dual(
  2,
  ({ failingLaws }: Evidence, unit: Unit): boolean =>
    !unit.timedOut && outcomeOf([unit], failingLaws).outcome === "survived",
);
