import { Array, Function } from "effect";
import { liveTimers, realClocks } from "./clocks.ts";
import { outsideWork } from "./outside-work.ts";
import type { RegisteredTest } from "./vitest-stand-in.ts";
import { contextOf } from "./vitest-stand-in.ts";

export type TestEnding =
  | { readonly kind: "passed" }
  | { readonly kind: "failed"; readonly error: unknown }
  | { readonly kind: "no progress" };

const IDLE_MS = 500;
const LOOK_EVERY_MS = 50;

export const timedOut = (limit: number): Error =>
  new Error(
    `Test timed out in ${limit}ms.\nIf this is a long-running test, pass a timeout value as the last argument or configure it globally with "testTimeout".`,
  );

const failed = (error: unknown): TestEnding => ({
  kind: "failed",
  error: error ?? new Error(String(error)),
});

const isWaiting = (now: number, horizon: number): boolean =>
  outsideWork.pending > 0 || Array.some([...liveTimers.values()], (due) => due - now <= horizon);

const settle = async (
  running: PromiseLike<void>,
  limit: number,
  horizon: number | undefined,
): Promise<TestEnding> => {
  const ending = Promise.withResolvers<TestEnding>();
  const timer =
    limit > 0
      ? realClocks.setTimeout(() => {
          ending.resolve(failed(timedOut(limit)));
        }, limit)
      : undefined;
  let idleSince: number | undefined;
  const watch =
    horizon === undefined
      ? undefined
      : realClocks.setInterval(() => {
          const now = realClocks.monotonic();
          if (isWaiting(now, horizon)) {
            idleSince = undefined;
            return;
          }
          idleSince ??= now;
          if (now - idleSince >= IDLE_MS) {
            ending.resolve({ kind: "no progress" });
          }
        }, LOOK_EVERY_MS);
  running.then(
    () => {
      ending.resolve({ kind: "passed" });
    },
    (error: unknown) => {
      ending.resolve(failed(error));
    },
  );
  const ended = await ending.promise;
  realClocks.clearTimeout(timer);
  realClocks.clearInterval(watch);
  return ended;
};

export const runTest: {
  (horizon: number | undefined): (test: RegisteredTest) => Promise<TestEnding>;
  (test: RegisteredTest, horizon: number | undefined): Promise<TestEnding>;
} = Function.dual(
  2,
  async (test: RegisteredTest, horizon: number | undefined): Promise<TestEnding> => {
    try {
      const running = test.run(contextOf(test, new AbortController().signal));
      return running === undefined
        ? { kind: "passed" }
        : await settle(running, test.timeout, horizon);
    } catch (error) {
      return failed(error);
    }
  },
);
