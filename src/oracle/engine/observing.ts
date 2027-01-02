import { Array } from "effect";
import type { Observation } from "@tanstack/oracles";
import type { LawVerdict, Route } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import { takePlain } from "./plain-data.ts";
import { render } from "./rendering.ts";

export type TestObservations = {
  readonly verdicts: Map<string, LawVerdict>;
  readonly onVerdict: (verdict: LawVerdict) => void;
  readonly isQuiet: boolean;
  observed: Array<string>;
  count: number;
  route: Route;
  workBound: number | undefined;
};

type Observing = {
  readonly onVerdict?: TestObservations["onVerdict"];
  readonly isQuiet?: boolean;
  readonly route?: Route;
};

let current: TestObservations | undefined;

const digestOf = (texts: ReadonlyArray<string>): string =>
  texts.length > 0 ? String(Bun.hash(Array.join(texts, "\n"))) : "";

export const observeTest = ({
  onVerdict = () => undefined,
  isQuiet = false,
  route,
}: Observing): TestObservations => {
  current = {
    verdicts: new Map(),
    onVerdict,
    isQuiet,
    observed: [],
    count: 0,
    route,
    workBound: undefined,
  };
  return current;
};

export const stopObserving = (): void => {
  current = undefined;
};

export const observedIn = ({ count, observed }: TestObservations): string | undefined =>
  count > 0 ? digestOf(observed) : undefined;

export const enterHistoryObservations = (): (() => string) => {
  const seen = current;
  if (seen === undefined || seen.isQuiet) {
    return () => "";
  }
  const outer = seen.observed;
  seen.observed = [];
  return () => {
    const digest = digestOf(seen.observed);
    outer.push(digest);
    seen.observed = outer;
    return digest;
  };
};

const observePlain = (checkpoint: string, value: unknown, into: Array<Observation>): boolean => {
  const isQuiet = current?.isQuiet ?? true;
  const taken = takePlain(value, !isQuiet);
  if (taken === undefined) {
    return false;
  }
  into.push({ checkpoint, value: taken.value });
  if (current !== undefined && !isQuiet) {
    current.observed.push(checkpoint, taken.text);
    current.count += 1;
  }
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
    if (current !== undefined && !current.isQuiet) {
      current.observed.push(checkpoint, render(value));
      current.count += 1;
    }
  };
  Reflect.set(globalThis, "__oracleTakePlain", observePlain);
};
