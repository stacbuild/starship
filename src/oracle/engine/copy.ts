import { Array, Option, Order, String } from "effect";
import { reproducibleRoutes } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type {
  CutTest,
  LawVerdict,
  TestResult,
  TestRow,
  Unit,
} from "@tanstack/oracles/oracle-gaps/classify.mjs";
import { clockUse, liveTimers, realClocks } from "./clocks.ts";
import { describeFailure, messageOf } from "./error-text.ts";
import { followHistories, startRun, stopFollowing } from "./histories.ts";
import { rememberGlobals } from "./isolation.ts";
import type { RecordedTest } from "./messages.ts";
import type { TestObservations } from "./observing.ts";
import { observeTest, observedIn, stopObserving } from "./observing.ts";
import { captureOutput } from "./output.ts";
import { outsideWork } from "./outside-work.ts";
import { seedRandomness } from "./randomness.ts";
import type { Recording } from "./recording.ts";
import { forgetNames } from "./rendering.ts";
import type { CopySites } from "./sites.ts";
import type { RegisteredTest } from "./vitest-stand-in.ts";
import { registeredTests, startFile } from "./vitest-stand-in.ts";
import type { TestEnding } from "./waiting.ts";
import { runTest, timedOut } from "./waiting.ts";

type Copy = {
  readonly file: string;
  readonly load: (sites: CopySites["sites"]) => Promise<void>;
  readonly counter: CopySites;
  readonly recording: Recording | undefined;
  readonly mutated: boolean;
  readonly stopsAtKill: boolean;
  readonly select: ReadonlyArray<string> | null;
  readonly ignore: ReadonlyArray<string>;
  readonly horizon: number | undefined;
  readonly claim: ((tests: number) => number | undefined) | undefined;
  readonly isCancelled: () => boolean;
};

type RanCopy = { readonly unit: Unit; readonly recorded: ReadonlyArray<RecordedTest> };

type OrderedTest = { readonly test: RegisteredTest; readonly position: number };

type Progress = {
  readonly tests: Array<TestResult>;
  readonly rows: Array<readonly [string, TestRow]>;
  readonly early: Array<LawVerdict & { readonly test: string }>;
  readonly recorded: Array<RecordedTest>;
  started: boolean;
  killed: boolean;
  cut: { readonly cause: string; readonly test: CutTest } | undefined;
};

const AGREEMENT_LAW = "reach agreement";
const LONGEST_MESSAGE = 2000;
const LONGEST_FIRST: ReadonlyArray<RegExp> = [/: generated$/, /^calibration/];

const unhandled: Array<string> = [];

export const recordUnhandled = (): void => {
  for (const event of ["unhandledRejection", "uncaughtException"]) {
    process.on(event, (error: unknown) => {
      unhandled.push(messageOf(error));
    });
  }
};

const skippedRow = (key: string): TestRow => ({
  key,
  hash: "",
  count: 0,
  hits: [],
  calls: 0,
  infected: [],
  operands: [],
  outcomes: [],
  verdicts: [],
  ms: 0,
  state: "skip",
  message: "",
});

const skipTest = (
  progress: Progress,
  test: RegisteredTest,
  key: string,
  fullName: string,
): void => {
  progress.tests.push({ key, fullName, state: "skipped", message: "" });
  if (!test.skipped) {
    if (!progress.started) {
      progress.rows.push([key, skippedRow(key)]);
    }
    progress.started = true;
  }
};

const startTest = (key: string): void => {
  forgetNames();
  clockUse.seen = false;
  outsideWork.seen = false;
  liveTimers.clear();
  seedRandomness(key);
};

export const failsLaw = (seen: TestObservations): boolean =>
  Array.some(
    [...seen.verdicts.values()],
    ({ law, route }) => law !== AGREEMENT_LAW && reproducibleRoutes.has(route ?? seen.route ?? ""),
  );

function* claimedTests(claim: (tests: number) => number | undefined): Iterable<OrderedTest> {
  const rank = ({ test }: OrderedTest): number => {
    const at = Option.getOrElse(
      Array.findFirstIndex(LONGEST_FIRST, (names) => names.test(test.name)),
      () => -1,
    );
    return at < 0 ? LONGEST_FIRST.length : at;
  };
  const tests = Array.map(registeredTests(), (test, position) => ({ test, position }));
  const inOrder = Array.sort(
    tests,
    Order.make<OrderedTest>((a, b) => {
      const diff = rank(a) - rank(b) || a.position - b.position;
      return diff < 0 ? -1 : diff > 0 ? 1 : 0;
    }),
  );
  for (let at = claim(inOrder.length); at !== undefined; at = claim(inOrder.length)) {
    yield* inOrder.slice(at, at + 1);
  }
}

const runOne = async (
  copy: Copy,
  progress: Progress,
  { test, position }: OrderedTest,
  key: string,
  fullName: string,
): Promise<void> => {
  const { counter, recording } = copy;
  progress.started = true;
  startTest(key);
  const seen = observeTest({
    onVerdict: (verdict) => {
      if (!counter.spun()) {
        progress.early.push({ test: fullName, ...verdict });
      }
    },
  });
  followHistories(0, recording);
  const began = realClocks.monotonic();
  counter.begin();
  let ending: TestEnding = await runTest(test, copy.horizon);
  stopObserving();
  stopFollowing();
  const calls = counter.end();
  const ms = realClocks.monotonic() - began;
  const clocked = clockUse.seen || outsideWork.seen ? { clocked: true as const } : {};
  if (counter.spun() || ending.kind === "no progress") {
    progress.cut = {
      cause: ending.kind === "no progress" ? "no progress" : "spin",
      test: { key, test: fullName, route: seen.route, ...clocked },
    };
    return;
  }
  if (ending.kind === "passed" && test.timeout > 0 && ms > test.timeout) {
    ending = { kind: "failed", error: timedOut(test.timeout) };
  }
  const message = ending.kind === "failed" ? describeFailure(ending.error) : "";
  progress.tests.push({
    key,
    fullName,
    names: [test.suite, test.name],
    state: ending.kind,
    message,
  });
  progress.rows.push([
    key,
    {
      key,
      hash: "",
      count: 0,
      observed: observedIn(seen),
      ...recording?.ofTest(),
      calls,
      verdicts: [...seen.verdicts.values()],
      route: seen.route,
      ...clocked,
      work: seen.workBound,
      ms: Math.round(ms),
      state: ending.kind === "passed" ? "pass" : "fail",
      message: String.slice(0, LONGEST_MESSAGE)(message),
    },
  ]);
  if (recording !== undefined) {
    progress.recorded.push({ key, position, ...recording.ofHistories() });
  }
  progress.killed =
    copy.stopsAtKill && ending.kind === "failed" && !copy.ignore.includes(key) && failsLaw(seen);
};

const runTests = async (copy: Copy, progress: Progress): Promise<void> => {
  const chosen = copy.select === null ? undefined : new Set(copy.select);
  const tests =
    copy.claim === undefined
      ? Array.map(registeredTests(), (test, position) => ({ test, position }))
      : claimedTests(copy.claim);
  for (const { test, position } of tests) {
    if (copy.isCancelled()) {
      return;
    }
    const fullName = `${test.suite} > ${test.name}`;
    const key = `${copy.file} > ${fullName}`;
    if (test.skipped || progress.killed || chosen?.has(key) === false) {
      skipTest(progress, test, key, fullName);
    } else {
      await runOne(copy, progress, { test, position }, key, fullName);
      if (progress.cut !== undefined) {
        return;
      }
    }
  }
};

const loadCopy = async ({ load, counter }: Copy): Promise<ReadonlyArray<string>> => {
  try {
    await load(counter.sites);
    return [];
  } catch (error) {
    return [messageOf(error)];
  }
};

const unitOf = (
  { file, recording }: Copy,
  progress: Progress,
  setupErrors: ReadonlyArray<string>,
  seconds: number,
): Unit => {
  const { cut } = progress;
  if (cut !== undefined) {
    return {
      file,
      timedOut: true,
      seconds,
      cause: cut.cause,
      builtIn: [cut.test],
      spunBy: cut.test.key,
      earlyVerdicts: progress.early,
      spin: cut.cause === "spin",
    };
  }
  const { rows, tests, killed } = progress;
  const background = `${file} > (background)`;
  if (rows.length > 0) {
    rows.push([background, { key: background, background: true, ...recording?.ofBackground() }]);
  }
  return {
    file,
    timedOut: false,
    seconds,
    duration: seconds,
    setupErrors,
    hooks: [],
    tests,
    unhandled: [...unhandled],
    rows,
    killed,
  };
};

export const runCopy = async (copy: Copy): Promise<RanCopy> => {
  const started = realClocks.monotonic();
  const progress: Progress = {
    tests: [],
    rows: [],
    early: [],
    recorded: [],
    started: false,
    killed: false,
    cut: undefined,
  };
  globalThis.__oracleFirstFailure = copy.mutated;
  unhandled.length = 0;
  liveTimers.clear();
  startFile(copy.file);
  startRun();
  seedRandomness("module");
  captureOutput();
  const restore = rememberGlobals();
  const setupErrors = await loadCopy(copy);
  if (setupErrors.length === 0) {
    await runTests(copy, progress);
  }
  if (progress.cut === undefined) {
    await new Promise<void>((resolve) => {
      realClocks.setImmediate(resolve);
    });
  }
  restore();
  const seconds = (realClocks.monotonic() - started) / 1000;
  return { unit: unitOf(copy, progress, setupErrors, seconds), recorded: progress.recorded };
};
