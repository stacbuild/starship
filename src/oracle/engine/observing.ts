import type { Observation } from "@tanstack/oracles";
import type { LawVerdict, Route } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import { takePlain } from "./plain-data.ts";
import { render } from "./rendering.ts";

export type TestObservations = {
  readonly verdicts: Map<string, LawVerdict>;
  readonly observed: Array<string>;
  readonly onVerdict: (verdict: LawVerdict) => void;
  route: Route;
  workBound: number | undefined;
};

let current: TestObservations | undefined;

export const observeTest = (onVerdict: TestObservations["onVerdict"]): TestObservations => {
  current = {
    verdicts: new Map(),
    observed: [],
    onVerdict,
    route: undefined,
    workBound: undefined,
  };
  return current;
};

export const stopObserving = (): void => {
  current = undefined;
};

const observePlain = (checkpoint: string, value: unknown, into: Array<Observation>): boolean => {
  const taken = takePlain(value);
  if (taken === undefined) {
    return false;
  }
  into.push({ checkpoint, value: taken.value });
  current?.observed.push(checkpoint, taken.text);
  return true;
};

export const installObservers = (): void => {
  globalThis.__oracleVerdict = ({ property, law, checkpoint }) => {
    if (current === undefined) {
      return;
    }
    const { route, verdicts } = current;
    const key = `${property}\0${law}\0${checkpoint}\0${route}`;
    if (!verdicts.has(key)) {
      const verdict = { property, law, checkpoint, route };
      verdicts.set(key, verdict);
      current.onVerdict(verdict);
    }
  };
  globalThis.__oracleRoute = (route) => {
    if (current !== undefined) {
      current.route = route;
    }
  };
  globalThis.__oracleWorkBound = (ratio) => {
    if (current !== undefined) {
      current.workBound = ratio;
    }
  };
  globalThis.__oracleObserve = (checkpoint, value) => {
    current?.observed.push(checkpoint, render(value));
  };
  Reflect.set(globalThis, "__oracleTakePlain", observePlain);
};
