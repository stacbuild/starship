import { Function } from "effect";
import type { SharedCounters } from "./messages.ts";

const TAKEN = 0;
const TESTS = 1;
const UNKNOWN = 1_000_000_000;
const WORTH_JOINING = 4;

export const newSharedRun = (): SharedCounters => {
  const counters = new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT));
  counters[TESTS] = UNKNOWN;
  return counters;
};

export const claimTest: {
  (tests: number): (counters: SharedCounters) => number | undefined;
  (counters: SharedCounters, tests: number): number | undefined;
} = Function.dual(2, (counters: SharedCounters, tests: number): number | undefined => {
  Atomics.store(counters, TESTS, tests);
  const taken = Atomics.add(counters, TAKEN, 1);
  return taken < tests ? taken : undefined;
});

export const testsOfSharedRun = (counters: SharedCounters): number | undefined => {
  const tests = Atomics.load(counters, TESTS);
  return tests === UNKNOWN ? undefined : tests;
};

export const isWorthJoining = (counters: SharedCounters): boolean =>
  Atomics.load(counters, TAKEN) + WORTH_JOINING <= Atomics.load(counters, TESTS);
