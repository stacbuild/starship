import { Array } from "effect";
import { liveTimers, realClocks } from "./clocks.ts";
import { outsideWork } from "./outside-work.ts";

export type CaseWatch = {
  readonly settles: (running: PromiseLike<void>) => Promise<boolean>;
  readonly stop: () => void;
};

const LOOK_EVERY_MS = 50;
const IDLE_MS = 500;
const LONGEST_CASE_MS = 2000;

export const watchCases = (horizon: number): CaseWatch => {
  let stuck = Promise.withResolvers<false>();
  let isRunning = false;
  let cases = 0;
  let seen = 0;
  let began = 0;
  let busyAt = 0;

  const isWaiting = (now: number): boolean =>
    outsideWork.pending > 0 || Array.some([...liveTimers.values()], (due) => due - now <= horizon);

  const timer = realClocks.setInterval(() => {
    const now = realClocks.monotonic();
    if (!isRunning || seen !== cases) {
      seen = cases;
      began = now;
      busyAt = now;
      return;
    }
    if (isWaiting(now)) {
      busyAt = now;
    }
    if (now - busyAt >= IDLE_MS || now - began >= LONGEST_CASE_MS) {
      stuck.resolve(false);
      stuck = Promise.withResolvers();
    }
  }, LOOK_EVERY_MS);

  return {
    settles: async (running) => {
      cases += 1;
      isRunning = true;
      try {
        return await Promise.race([running.then(() => true), stuck.promise]);
      } finally {
        isRunning = false;
      }
    },
    stop: () => {
      realClocks.clearInterval(timer);
    },
  };
};
