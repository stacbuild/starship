import { Array, Option, Order } from "effect";
import type { FinishedUnit, TestResult, TestRow } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import { backstopMs, callBudget } from "@tanstack/oracles/oracle-gaps/plan.mjs";
import type { CaseTable } from "./case-table.ts";
import { buildCaseTable } from "./case-table.ts";
import type { UnmutatedRuns } from "./evidence.ts";
import type { Bundle, FinishedCopy, RecordedTest } from "./messages.ts";
import type { PackageClient } from "./package-client.ts";
import { newSharedRun, testsOfSharedRun } from "./shared-run.ts";

export type FileCases = {
  readonly table: CaseTable;
  readonly ms: number;
  readonly callBudget: number;
  readonly horizon: number;
};

export type OracleFile = {
  readonly file: string;
  readonly size: number;
  readonly cases: () => FileCases | undefined;
  readonly start: () => Promise<void>;
  readonly runs: () => UnmutatedRuns;
  readonly runInOrderTwice: () => Promise<void>;
  readonly runAgainAlone: () => Promise<void>;
  readonly differsInCalls: () => boolean;
};

type OracleFileInput = {
  readonly client: PackageClient;
  readonly bundle: Bundle;
  readonly mutants: number;
  readonly hangLimit: number;
  readonly onCases: () => void;
};

type Compared = "calls" | "observed" | "state";

const CODE_PER_COST = 2000;
const CALLS_FOR_ONE_HISTORY = 0.1;
const AGREEING_RUNS = 3;

const testRows = ({ unit }: FinishedCopy): ReadonlyMap<string, TestRow> =>
  new Map(Array.filter(unit.rows ?? [], ([, row]) => row.background !== true));

const agrees = (one: FinishedCopy, other: FinishedCopy): boolean => {
  const rows = testRows(other);
  return (
    !one.unit.timedOut &&
    !other.unit.timedOut &&
    testRows(one).size === rows.size &&
    Array.every([...testRows(one)], ([key, { hash, observed, state }]) => {
      const row = rows.get(key);
      return row?.hash === hash && row?.observed === observed && row?.state === state;
    })
  );
};

const joinParts = (file: string, parts: ReadonlyArray<FinishedCopy>): FinishedCopy => {
  const cut = Option.getOrUndefined(Array.findFirst(parts, ({ unit }) => unit.timedOut));
  if (cut !== undefined) {
    return cut;
  }
  const units = Array.flatMap(parts, ({ unit }): ReadonlyArray<FinishedUnit> =>
    unit.timedOut ? [] : [unit],
  );
  const recorded = Array.sort(
    Array.flatMap(parts, (part) => part.recorded),
    Order.make<RecordedTest>((a, b) => {
      const diff = a.position - b.position;
      return diff < 0 ? -1 : diff > 0 ? 1 : 0;
    }),
  );
  const rows = new Map(Array.flatMap(units, (unit) => unit.rows));
  const tests = Array.flatMap(units, (unit) => unit.tests);
  const places = new Map(Array.map(recorded, ({ key }, place) => [key, place]));
  const seconds = Array.reduce(units, 0, (sum, unit) => sum + unit.seconds);
  const inOrder = Array.sort(
    [...rows],
    Order.make<readonly [string, TestRow]>(([a], [b]) => {
      const diff = (places.get(a) ?? Infinity) - (places.get(b) ?? Infinity);
      return diff < 0 ? -1 : diff > 0 ? 1 : 0;
    }),
  );
  return {
    unit: {
      file,
      timedOut: false,
      seconds,
      duration: seconds,
      setupErrors:
        Option.getOrUndefined(Array.findFirst(units, (unit) => unit.setupErrors.length > 0))
          ?.setupErrors ?? [],
      hooks: [],
      tests: Array.sort(
        tests,
        Order.make<TestResult>((a, b) => {
          const diff = (places.get(a.key) ?? Infinity) - (places.get(b.key) ?? Infinity);
          return diff < 0 ? -1 : diff > 0 ? 1 : 0;
        }),
      ),
      unhandled: Array.flatMap(units, (unit) => unit.unhandled),
      rows: inOrder,
      killed: false,
    },
    output: "",
    recorded,
  };
};

export const openOracleFile = ({
  client,
  bundle,
  mutants,
  hangLimit,
  onCases,
}: OracleFileInput): OracleFile => {
  const { file, code } = bundle;
  const on = { file, bundle: bundle.id };
  const size = code.length;
  const whole: Array<FinishedCopy> = [];
  let shared: FinishedCopy | undefined;
  let cases: FileCases | undefined;
  let twice: Promise<void> | undefined;
  let again: Promise<void> | undefined;

  const costNow = (): number => cases?.ms ?? size / CODE_PER_COST;

  const runInOrder = async (): Promise<void> => {
    const { done } = client.copy({ kind: "whole", ...on, select: null, records: true }, costNow());
    const copy = await done;
    if (copy !== undefined) {
      whole.push(copy);
    }
  };

  const readCases = (copy: FinishedCopy): FileCases => {
    const rows = copy.unit.rows ?? [];
    const recorded = new Map(
      Array.map(copy.recorded, (test): readonly [string, RecordedTest] => [test.key, test]),
    );
    const calls = Array.map(rows, ([, row]) => row.calls ?? 0);
    return {
      table: buildCaseTable(rows, recorded, mutants),
      ms: copy.unit.seconds * 1000,
      callBudget: callBudget(Math.ceil(CALLS_FOR_ONE_HISTORY * Math.max(0, ...calls))),
      horizon: backstopMs(hangLimit, copy.unit.seconds),
    };
  };

  const share = (): Promise<void> => {
    const counters = newSharedRun();
    const parts: Array<FinishedCopy> = [];
    const joined = Promise.withResolvers<void>();
    const take = (part: FinishedCopy | undefined): void => {
      if (part === undefined || shared !== undefined) {
        return;
      }
      parts.push(part);
      const ran = Array.reduce(parts, 0, (sum, { unit }) => sum + (unit.tests?.length ?? 0));
      const isBroken = part.unit.timedOut || part.unit.setupErrors.length > 0;
      if (isBroken || ran === testsOfSharedRun(counters)) {
        shared = joinParts(file, parts);
        cases = readCases(shared);
        client.provideCases(bundle.id, cases.table);
        onCases();
        joined.resolve();
      }
    };
    for (let index = 0; index < client.workers; index += 1) {
      client
        .copy({ kind: "share", ...on, counters, isFirst: index === 0 }, size / CODE_PER_COST)
        .done.then(take)
        .catch(joined.reject);
    }
    return joined.promise;
  };

  const differs = (field: Compared): boolean => {
    const [first] = whole;
    const before = shared === undefined ? undefined : testRows(shared);
    return (
      first !== undefined &&
      Array.some([...testRows(first)], ([key, row]) => before?.get(key)?.[field] !== row[field])
    );
  };

  const isConfirmed = (): boolean => {
    const [first] = whole;
    return (
      first?.unit.timedOut === false &&
      first.unit.rows.length === shared?.unit.rows?.length &&
      first.unit.unhandled.length === 0 &&
      !differs("observed") &&
      !differs("state")
    );
  };

  const runInOrderTwice = (): Promise<void> => {
    twice ??= whole.length < 2 ? runInOrder() : Promise.resolve();
    return twice;
  };

  const runAlone = async (): Promise<void> => {
    const copies: Array<FinishedCopy> = [];
    for (let run = 0; run < AGREEING_RUNS; run += 1) {
      const { done } = client.copy(
        { kind: "whole", ...on, select: null, records: true },
        costNow(),
        { isExclusive: true },
      );
      const copy = await done;
      const [first = copy] = copies;
      if (copy === undefined || first === undefined || !agrees(first, copy)) {
        return;
      }
      copies.push(copy);
    }
    whole.splice(0, whole.length, ...copies);
  };

  return {
    file,
    size,
    cases: () => cases,
    start: async () => {
      await Promise.all([share(), runInOrder()]);
      if (!isConfirmed()) {
        await runInOrderTwice();
      }
    },
    runs: () => {
      const [first, second = shared] = whole;
      if (first === undefined || second === undefined) {
        throw new Error(`${file} has not run`);
      }
      return [first, second];
    },
    runInOrderTwice,
    runAgainAlone: () => {
      again ??= runAlone();
      return again;
    },
    differsInCalls: () => twice === undefined && differs("calls"),
  };
};
