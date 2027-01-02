import { Array, Option, String } from "effect";
import { afterAll, afterEach, beforeEach } from "bun:test";
import { createRequire } from "node:module";
import { relative } from "node:path";
import type timersPromisesTypes from "node:timers/promises";
import { promisify } from "node:util";

const LIMIT_MS = 100;

type Wait = { ms: number; where: string };
type Ledger = { waits: Array<Wait>; open: boolean };
type StackFrame = { readonly call: string; readonly file: string };

let runningTest: Ledger | undefined;
const hooks: Ledger = { waits: [], open: true };

const STACK_LINE = /^at\s+(?:async\s+)?(?:(.+?)\s+\()?(?:file:\/\/)?(\/.+:\d+):\d+\)?$/;
const BROWSER_SERVER_PACKAGE = /\/node_modules\/(?:playwright-core|patchright-core)\//;
const NETWORK_IDLE_METHOD = /(?:^|[.\s])_startNetworkIdleTimer$/;

function stackFrames(): ReadonlyArray<StackFrame> {
  const frames: Array<StackFrame> = [];
  for (const line of String.split(new Error().stack ?? "", "\n")) {
    const match = STACK_LINE.exec(String.trim(line));
    const file = match?.[2];
    if (file !== undefined && !String.startsWith(import.meta.path)(file)) {
      frames.push({ call: match?.[1] ?? "", file });
    }
  }
  return frames;
}

function armedAt(frames: ReadonlyArray<StackFrame>): string {
  const frame =
    Option.getOrUndefined(
      Array.findFirst(frames, ({ file }) => !String.includes("/node_modules/")(file)),
    ) ?? frames[0];
  return frame === undefined
    ? "a place the stack does not show"
    : relative(process.cwd(), frame.file);
}

function isIgnoredBookkeeping(frames: ReadonlyArray<StackFrame>): boolean {
  for (const frame of frames) {
    if (!BROWSER_SERVER_PACKAGE.test(frame.file)) {
      return false;
    }
    if (NETWORK_IDLE_METHOD.test(frame.call)) {
      return true;
    }
  }
  return false;
}

function arm(ms: number, allowBookkeeping = false): (held?: boolean) => void {
  if (ms <= 0) {
    return () => undefined;
  }
  const frames = stackFrames();
  if (allowBookkeeping && isIgnoredBookkeeping(frames)) {
    return () => undefined;
  }
  const ledger = runningTest ?? hooks;
  const wait = { ms, where: armedAt(frames) };
  return (held = true) => {
    if (ledger.open && held) {
      ledger.waits.push(wait);
    }
  };
}

const delayOf = (ms: unknown) => Math.max(0, Number(ms) || 0);
const holds = (timer: unknown): boolean => {
  if (typeof timer === "object" && timer !== null && "hasRef" in timer) {
    const check = timer.hasRef;
    if (typeof check === "function") {
      return check.call(timer) !== false;
    }
  }
  return true;
};

const realSetTimeout = globalThis.setTimeout;
const realSetInterval = globalThis.setInterval;
const realSleep = Bun.sleep;
const realSleepSync = Bun.sleepSync;
const realAbortTimeout = AbortSignal.timeout.bind(AbortSignal);

function isTimersPromisesModule(value: unknown): value is typeof timersPromisesTypes {
  return (
    typeof value === "object" &&
    value !== null &&
    "setTimeout" in value &&
    "setInterval" in value &&
    "scheduler" in value &&
    typeof value.setTimeout === "function" &&
    typeof value.setInterval === "function" &&
    typeof value.scheduler === "object" &&
    value.scheduler !== null &&
    "wait" in value.scheduler &&
    typeof value.scheduler.wait === "function"
  );
}

const require = createRequire(import.meta.url);
const timersModule: unknown = require("node:timers");
const rawTimersPromises: unknown = require("node:timers/promises");
if (!isTimersPromisesModule(rawTimersPromises)) {
  throw new Error("node:timers/promises missing expected timer functions");
}
const timersPromises = rawTimersPromises;
const realPromisedTimeout = timersPromises.setTimeout;
const realPromisedInterval = timersPromises.setInterval;
const realSchedulerWait = timersPromises.scheduler.wait.bind(timersPromises.scheduler);

const guardedPromisedTimeout: typeof realPromisedTimeout = (ms, value, options) => {
  const fired = arm(delayOf(ms));
  return realPromisedTimeout(ms, value, options).then((result) => {
    fired(options?.ref !== false);
    return result;
  });
};
const guardedSchedulerWait = (ms: number, options?: { ref?: boolean; signal?: AbortSignal }) => {
  const fired = arm(delayOf(ms));
  return realSchedulerWait(ms, options).then(() => fired(options?.ref !== false));
};
const guardedPromisedInterval = async function* <T = void>(
  ms?: number,
  value?: T,
  options?: Parameters<typeof realPromisedInterval>[2],
) {
  const ticks = realPromisedInterval<T>(ms, value, options);
  try {
    while (true) {
      const ticked = arm(Math.max(1, delayOf(ms)));
      const tick = await ticks.next();
      if (tick.done === true) {
        return;
      }
      ticked(options?.ref !== false);
      yield tick.value;
    }
  } finally {
    await ticks.return?.();
  }
};

Object.defineProperty(timersPromises, "setTimeout", {
  value: guardedPromisedTimeout,
  writable: true,
  configurable: true,
});
Object.defineProperty(timersPromises, "setInterval", {
  value: guardedPromisedInterval,
  writable: true,
  configurable: true,
});
Object.defineProperty(timersPromises.scheduler, "wait", {
  value: guardedSchedulerWait,
  writable: true,
  configurable: true,
});

type TimerCallback = (...values: Array<unknown>) => void;

const guardedSetTimeout = (callback: TimerCallback, ms?: number, ...args: Array<unknown>) => {
  if (typeof callback !== "function") {
    return realSetTimeout(callback, ms, ...args);
  }
  const fired = arm(delayOf(ms), true);
  const timer = realSetTimeout(
    (...values: Array<unknown>) => {
      fired(holds(timer));
      callback(...values);
    },
    ms,
    ...args,
  );
  return timer;
};
Object.defineProperty(guardedSetTimeout, promisify.custom, { value: guardedPromisedTimeout });
Object.defineProperty(globalThis, "setTimeout", {
  value: guardedSetTimeout,
  writable: true,
  configurable: true,
});
if (typeof timersModule === "object" && timersModule !== null) {
  Object.defineProperty(timersModule, "setTimeout", {
    value: guardedSetTimeout,
    writable: true,
    configurable: true,
  });
}

const guardedSetInterval = (callback: TimerCallback, ms?: number, ...args: Array<unknown>) => {
  if (typeof callback !== "function") {
    return realSetInterval(callback, ms, ...args);
  }
  const ticked = arm(Math.max(1, delayOf(ms)));
  const timer = realSetInterval(
    (...values: Array<unknown>) => {
      ticked(holds(timer));
      callback(...values);
    },
    ms,
    ...args,
  );
  return timer;
};
Object.defineProperty(globalThis, "setInterval", {
  value: guardedSetInterval,
  writable: true,
  configurable: true,
});
if (typeof timersModule === "object" && timersModule !== null) {
  Object.defineProperty(timersModule, "setInterval", {
    value: guardedSetInterval,
    writable: true,
    configurable: true,
  });
}

Bun.sleep = (ms: number | Date) => {
  const slept = arm(typeof ms === "number" ? delayOf(ms) : ms.getTime() - Date.now());
  return realSleep(ms).then(() => slept());
};

Bun.sleepSync = (ms: number) => {
  const slept = arm(delayOf(ms));
  realSleepSync(ms);
  slept();
};

AbortSignal.timeout = (ms: number) => {
  const signal = realAbortTimeout(ms);
  const timedOut = arm(delayOf(ms));
  signal.addEventListener("abort", () => timedOut(), { once: true });
  return signal;
};

function check(ledger: Ledger, who: string) {
  const waits = ledger.waits.splice(0);
  const total = Array.reduce(waits, 0, (sum, wait) => sum + wait.ms);
  if (total <= LIMIT_MS) {
    return;
  }
  const byPlace = new Map<string, number>();
  for (const { ms, where } of waits) {
    byPlace.set(where, (byPlace.get(where) ?? 0) + ms);
  }
  const places = Array.map(
    [...byPlace].sort((a, b) => b[1] - a[1]).slice(0, 5),
    ([where, ms]) => `  ${ms} ms armed at ${where}`,
  );
  throw new Error(
    Array.join(
      [
        `${who} waited ${total} ms for real time; the limit is ${LIMIT_MS} ms. Timers that fired:`,
        ...places,
        "Tests never wait for real time: move the clock instead (TestClock with it.effect from @stacbuild/starship/testing).",
      ],
      "\n",
    ),
  );
}

const HOOKS = "Hooks outside a test (beforeAll, afterAll, afterEach, describe)";

let testsOverlapped = false;

beforeEach(() => {
  if (runningTest?.open === true) {
    testsOverlapped = true;
  }
  if (testsOverlapped) {
    throw new Error(
      "Concurrent tests (test.concurrent, --concurrent) are not supported: Bun cannot tell the real-time guard which of them armed a timer, so every test after two that overlapped fails. Run them one at a time.",
    );
  }
  runningTest = { waits: [], open: true };
  check(hooks, HOOKS);
});

afterEach(() => {
  if (testsOverlapped) {
    return;
  }
  const ledger = runningTest;
  runningTest = undefined;
  if (ledger === undefined) {
    return;
  }
  ledger.open = false;
  check(ledger, "This test");
});

afterAll(() => check(hooks, HOOKS));
