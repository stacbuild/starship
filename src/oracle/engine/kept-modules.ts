import { Array } from "effect";
import type { LawVerdict, Route } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import { clockUse, liveTimers } from "./clocks.ts";
import { WHOLE_TEST } from "./case-table.ts";
import type { CaseWatch } from "./case-watch.ts";
import { failsLaw } from "./copy.ts";
import type { HistoryCheck } from "./histories.ts";
import { collectHistories, followHistories, startRun, stopFollowing } from "./histories.ts";
import type { LoadedFile } from "./loading.ts";
import { observeTest, observedIn, stopObserving } from "./observing.ts";
import { outsideWork } from "./outside-work.ts";
import { restartRandomness, seedOf, seedRandomness } from "./randomness.ts";
import { forgetNames } from "./rendering.ts";
import type { RegisteredTest } from "./vitest-stand-in.ts";
import { contextOf, enterFile, registeredTests, startFile } from "./vitest-stand-in.ts";

type KeptTest = {
  readonly key: string;
  readonly seed: number;
  readonly test: RegisteredTest;
  checks: ReadonlyArray<HistoryCheck>;
  hasAll: boolean;
};

export type CasePlace = {
  readonly key: string;
  readonly history: number;
  readonly route: string;
  readonly callBudget?: number;
};

export type CaseRun = {
  readonly ending: "passed" | "failed" | "cut";
  readonly error: unknown;
  readonly isRejected: boolean;
  readonly touchedMutant: boolean;
  readonly isClocked: boolean;
  readonly calls: number;
  readonly observed: string | undefined;
  readonly route: Route;
  readonly verdicts: ReadonlyArray<LawVerdict>;
};

export type KeptModules = {
  readonly has: (place: CasePlace) => Promise<boolean>;
  readonly run: (place: CasePlace, mutant: number | null, watch: CaseWatch) => Promise<CaseRun>;
};

type KeepRequest = {
  readonly file: string;
  readonly code: LoadedFile;
  readonly mutant: number | null;
  readonly callBudget: number;
  readonly probes: ReadonlySet<number>;
};

const MORE_AT_A_TIME = 4;

const runWhole = ({ test }: KeptTest): PromiseLike<void> | void =>
  test.run(contextOf(test, new AbortController().signal));

export const keepModules = async ({
  file,
  code: { lean, load },
  mutant: ownMutant,
  callBudget,
  probes,
}: KeepRequest): Promise<KeptModules> => {
  const start = (mutant: number | null, budget = callBudget): void => {
    enterFile(file);
    liveTimers.clear();
    lean.reset(mutant, budget, probes);
  };
  startFile(file);
  startRun();
  seedRandomness("module");
  start(ownMutant);
  globalThis.__oracleFirstFailure = true;
  await load(lean.sites);
  const tests = new Map(
    Array.map(
      Array.filter(registeredTests(), ({ skipped }) => !skipped),
      (test): [string, KeptTest] => {
        const key = `${file} > ${test.suite} > ${test.name}`;
        return [key, { key, seed: seedOf(key), test, checks: [], hasAll: false }];
      },
    ),
  );

  const collect = async (kept: KeptTest, history: number): Promise<void> => {
    if (kept.hasAll || kept.checks.length > history) {
      return;
    }
    start(ownMutant);
    startRun();
    seedRandomness(kept.key);
    forgetNames();
    observeTest({ isQuiet: true });
    lean.begin();
    const atMost = Math.max(history, MORE_AT_A_TIME * kept.checks.length);
    try {
      const { checks, isAll } = await collectHistories(atMost, () => runWhole(kept));
      kept.checks = checks;
      kept.hasAll = isAll;
    } finally {
      lean.end();
      stopObserving();
    }
  };

  const checkOf = async (
    kept: KeptTest,
    history: number,
  ): Promise<(() => PromiseLike<void> | void) | undefined> => {
    if (history === WHOLE_TEST) {
      startRun();
      return () => runWhole(kept);
    }
    await collect(kept, history);
    return kept.checks[history];
  };

  const settle = async (
    check: () => PromiseLike<void> | void,
    watch: CaseWatch,
  ): Promise<Pick<CaseRun, "ending" | "error">> => {
    try {
      const running = check();
      const settled = running === undefined || (await watch.settles(running));
      return { ending: settled && !lean.spun() ? "passed" : "cut", error: undefined };
    } catch (error) {
      return { ending: lean.spun() ? "cut" : "failed", error };
    }
  };

  return {
    has: async ({ key, history }) => {
      const kept = tests.get(key);
      try {
        return kept !== undefined && (await checkOf(kept, history)) !== undefined;
      } catch {
        return false;
      }
    },
    run: async ({ key, history, route, callBudget: placeBudget }, mutant, watch) => {
      const kept = tests.get(key);
      const check = kept === undefined ? undefined : await checkOf(kept, history);
      if (kept === undefined || check === undefined) {
        throw new Error(`${key} has no history ${history}`);
      }
      start(mutant, placeBudget);
      restartRandomness(kept.seed);
      forgetNames();
      clockUse.seen = false;
      outsideWork.seen = false;
      const seen = observeTest({ isQuiet: mutant !== null, route });
      followHistories(Math.max(0, history));
      lean.begin();
      const { ending, error } = await settle(check, watch);
      const calls = lean.end();
      stopFollowing();
      stopObserving();
      return {
        ending,
        error,
        isRejected: ending === "failed" && failsLaw(seen),
        touchedMutant: lean.touchedMutant(),
        isClocked: clockUse.seen || outsideWork.seen,
        calls,
        observed: history === WHOLE_TEST ? observedIn(seen) : seen.observed[0],
        route: seen.route,
        verdicts: [...seen.verdicts.values()],
      };
    },
  };
};
