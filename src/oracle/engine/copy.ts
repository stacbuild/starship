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
import { rememberGlobals } from "./isolation.ts";
import type { TestObservations } from "./observing.ts";
import { observeTest, stopObserving } from "./observing.ts";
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
  readonly select: ReadonlyArray<string> | null;
  readonly ignore: ReadonlyArray<string>;
  readonly horizon: number | undefined;
};

type Progress = {
  readonly tests: Array<TestResult>;
  readonly rows: Array<readonly [string, TestRow]>;
  readonly early: Array<LawVerdict & { readonly test: string }>;
  started: boolean;
  killed: boolean;
  cut: { readonly cause: string; readonly test: CutTest } | undefined;
};

const AGREEMENT_LAW = "reach agreement";
const LONGEST_MESSAGE = 2000;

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

const failsLaw = (seen: TestObservations): boolean =>
  [...seen.verdicts.values()].some(
    ({ law, route }) => law !== AGREEMENT_LAW && reproducibleRoutes.has(route ?? seen.route ?? ""),
  );

const runOne = async (
  copy: Copy,
  progress: Progress,
  test: RegisteredTest,
  key: string,
  fullName: string,
): Promise<void> => {
  const { counter, recording } = copy;
  progress.started = true;
  startTest(key);
  const seen = observeTest((verdict) => {
    if (!counter.spun()) {
      progress.early.push({ test: fullName, ...verdict });
    }
  });
  const began = realClocks.monotonic();
  counter.begin();
  let ending: TestEnding = await runTest(test, copy.horizon);
  stopObserving();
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
      observed: seen.observed.length > 0 ? String(Bun.hash(seen.observed.join("\n"))) : undefined,
      ...recording?.ofTest(),
      calls,
      verdicts: [...seen.verdicts.values()],
      route: seen.route,
      ...clocked,
      work: seen.workBound,
      ms: Math.round(ms),
      state: ending.kind === "passed" ? "pass" : "fail",
      message: message.slice(0, LONGEST_MESSAGE),
    },
  ]);
  progress.killed =
    copy.mutated && ending.kind === "failed" && !copy.ignore.includes(key) && failsLaw(seen);
};

const runTests = async (copy: Copy, progress: Progress): Promise<void> => {
  const chosen = copy.select === null ? undefined : new Set(copy.select);
  for (const test of registeredTests()) {
    const fullName = `${test.suite} > ${test.name}`;
    const key = `${copy.file} > ${fullName}`;
    if (test.skipped || progress.killed || chosen?.has(key) === false) {
      skipTest(progress, test, key, fullName);
    } else {
      await runOne(copy, progress, test, key, fullName);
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

export const runCopy = async (copy: Copy): Promise<Unit> => {
  const started = realClocks.monotonic();
  const progress: Progress = {
    tests: [],
    rows: [],
    early: [],
    started: false,
    killed: false,
    cut: undefined,
  };
  globalThis.__oracleFirstFailure = copy.mutated;
  unhandled.length = 0;
  liveTimers.clear();
  startFile(copy.file);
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
  return unitOf(copy, progress, setupErrors, (realClocks.monotonic() - started) / 1000);
};
