import { Array, Function, Option, Order } from "effect";
import { reproducibleRoutes } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { TestRow } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { RecordedTest } from "./messages.ts";

type WorkBound = {
  readonly ratio: number;
  readonly calls: number;
  readonly outside: ReadonlySet<number>;
};

export type CaseTable = {
  readonly tests: ReadonlyArray<string>;
  readonly routes: ReadonlyArray<string>;
  readonly testOf: Int32Array;
  readonly historyOf: Int32Array;
  readonly observed: ReadonlyArray<string | undefined>;
  readonly calls: Int32Array;
  readonly expensive: number;
  readonly workBounds: ReadonlyMap<number, WorkBound>;
  readonly order: Int32Array;
  readonly starts: Int32Array;
  readonly reaching: Int32Array;
  readonly changedAtLoad: ReadonlySet<number>;
};

export const WHOLE_TEST = -1;

const EXPENSIVE_TIMES_MEDIAN = 50;

type Case = {
  readonly test: number;
  readonly history: number;
  readonly calls: number;
  readonly observed: string | undefined;
  readonly changed: Iterable<number>;
};

const casesOf = (test: number, row: TestRow, recorded: RecordedTest | undefined): Array<Case> => {
  const histories = recorded?.histories;
  if (histories === undefined || histories.calls.length === 0) {
    const { calls = 0, observed, infected = [] } = row;
    return [{ test, history: WHOLE_TEST, calls, observed, changed: infected }];
  }
  let at = 0;
  return globalThis.Array.from(histories.calls, (calls, history) => {
    const start = at + 1;
    at = start + (histories.changed[at] ?? 0);
    return {
      test,
      history,
      calls,
      observed: histories.observed[history],
      changed: histories.changed.subarray(start, at),
    };
  });
};

const medianOf = (calls: ReadonlyArray<number>): number =>
  Array.sort(calls, Order.Number)[calls.length >> 1] ?? 0;

const orderOf = (cases: ReadonlyArray<Case>, expensive: number): Int32Array => {
  const isExpensive = (at: number): number => ((cases[at]?.calls ?? 0) > expensive ? 1 : 0);
  const historyAt = (at: number): number => Math.max(0, cases[at]?.history ?? 0);
  const callsAt = (at: number): number => cases[at]?.calls ?? 0;
  return Int32Array.from(cases.keys()).sort(
    (a, b) =>
      isExpensive(a) - isExpensive(b) ||
      historyAt(a) - historyAt(b) ||
      callsAt(a) - callsAt(b) ||
      a - b,
  );
};

const sharedNumbers = (length: number): Int32Array =>
  new Int32Array(new SharedArrayBuffer(length * Int32Array.BYTES_PER_ELEMENT));

const byMutant = (
  cases: ReadonlyArray<Case>,
  order: Int32Array,
  mutants: number,
): Pick<CaseTable, "starts" | "reaching"> => {
  const starts = sharedNumbers(mutants + 2);
  const add = (at: number, count: number): void => {
    starts[at] = (starts[at] ?? 0) + count;
  };
  for (const { changed } of cases) {
    for (const mutant of changed) {
      add(mutant + 1, 1);
    }
  }
  for (let at = 1; at < starts.length; at += 1) {
    add(at, starts[at - 1] ?? 0);
  }
  const reaching = sharedNumbers(starts.at(-1) ?? 0);
  const filled = Int32Array.from(starts);
  for (const place of order) {
    for (const mutant of cases[place]?.changed ?? []) {
      const at = filled[mutant] ?? 0;
      reaching[at] = place;
      filled[mutant] = at + 1;
    }
  }
  return { starts, reaching };
};

export const buildCaseTable: {
  (
    recorded: ReadonlyMap<string, RecordedTest>,
    mutants: number,
  ): (rows: ReadonlyArray<readonly [string, TestRow]>) => CaseTable;
  (
    rows: ReadonlyArray<readonly [string, TestRow]>,
    recorded: ReadonlyMap<string, RecordedTest>,
    mutants: number,
  ): CaseTable;
} = Function.dual(
  3,
  (
    rows: ReadonlyArray<readonly [string, TestRow]>,
    recorded: ReadonlyMap<string, RecordedTest>,
    mutants: number,
  ): CaseTable => {
    const tests: Array<string> = [];
    const routes: Array<string> = [];
    const cases: Array<Case> = [];
    const workBounds = new Map<number, WorkBound>();
    for (const [key, row] of rows) {
      const { route = "", work, calls = 0 } = row;
      if (row.state !== "pass" || !reproducibleRoutes.has(route)) {
        continue;
      }
      const test = tests.push(key) - 1;
      routes.push(route);
      const known = recorded.get(key);
      if (
        work !== undefined &&
        row.clocked !== true &&
        known?.histories !== undefined &&
        calls > 0
      ) {
        workBounds.set(test, { ratio: work, calls, outside: new Set(known.outside) });
      }
      cases.push(...casesOf(test, row, known));
    }
    const expensive = EXPENSIVE_TIMES_MEDIAN * medianOf(Array.map(cases, ({ calls }) => calls));
    const order = orderOf(cases, expensive);
    return {
      tests,
      routes,
      testOf: Int32Array.from(cases, ({ test }) => test),
      historyOf: Int32Array.from(cases, ({ history }) => history),
      observed: Array.map(cases, ({ observed }) => observed),
      calls: Int32Array.from(cases, ({ calls }) => calls),
      expensive,
      workBounds,
      order,
      ...byMutant(cases, order, mutants),
      changedAtLoad: new Set(
        Option.getOrUndefined(Array.findFirst(rows, ([, row]) => row.background === true))?.[1]
          .infected,
      ),
    };
  },
);

export const casesReaching: {
  (mutant: number): (arg0: CaseTable) => Int32Array;
  (arg0: CaseTable, mutant: number): Int32Array;
} = Function.dual(2, ({ starts, reaching }: CaseTable, mutant: number): Int32Array =>
  reaching.subarray(starts[mutant] ?? 0, starts[mutant + 1] ?? 0),
);

export const reachesFile: {
  (mutant: number): (table: CaseTable) => boolean;
  (table: CaseTable, mutant: number): boolean;
} = Function.dual(
  2,
  (table: CaseTable, mutant: number): boolean =>
    table.changedAtLoad.has(mutant) || casesReaching(table, mutant).length > 0,
);
