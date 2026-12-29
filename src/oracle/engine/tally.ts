import { Array } from "effect";
import type { FinishedCopy } from "./messages.ts";

type Counts = {
  readonly reused: 0;
  computed: number;
  cut: number;
  idle: number;
  spin: number;
  readonly rerun: 0;
  unchanged: number;
  budget: number;
};

export type Tally = {
  readonly count: (copy: FinishedCopy) => void;
  readonly countTried: (cases: number) => void;
  readonly countUnmutated: (runs: ReadonlyArray<FinishedCopy>, needed: number) => void;
  readonly countUnchanged: () => void;
  readonly countOverBudget: () => void;
  readonly counts: () => Readonly<Counts>;
  readonly output: () => string;
};

export const createTally = (): Tally => {
  const counts: Counts = {
    reused: 0,
    computed: 0,
    cut: 0,
    idle: 0,
    spin: 0,
    rerun: 0,
    unchanged: 0,
    budget: 0,
  };
  const outputs: Array<string> = [];
  return {
    count: ({ unit, output }) => {
      outputs.push(output);
      counts.computed += 1;
      if (unit.cause === "spin") {
        counts.spin += 1;
      } else if (unit.timedOut) {
        counts.cut += 1;
        counts.idle += unit.cause === "no progress" ? 1 : 0;
      }
    },
    countTried: (cases) => {
      counts.computed += cases;
    },
    countUnmutated: (runs, needed) => {
      outputs.push(...Array.map(runs, ({ output }) => output));
      counts.computed += needed;
    },
    countUnchanged: () => {
      counts.unchanged += 1;
    },
    countOverBudget: () => {
      counts.budget += 1;
    },
    counts: () => ({ ...counts }),
    output: () => Array.join(outputs, ""),
  };
};
