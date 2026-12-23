import type { Wrap } from "./wrap.ts";

type OutsideWork = { pending: number; seen: boolean };

export const outsideWork: OutsideWork = { pending: 0, seen: false };

const start = (): (() => void) => {
  outsideWork.pending += 1;
  outsideWork.seen = true;
  let open = true;
  return () => {
    if (open) {
      open = false;
      outsideWork.pending -= 1;
      outsideWork.seen = true;
    }
  };
};

const isPromiseLike = (value: unknown): value is PromiseLike<unknown> =>
  typeof value === "object" &&
  value !== null &&
  "then" in value &&
  typeof value.then === "function";

export const countUntilSettled: Wrap = (run) =>
  function (...args) {
    const end = start();
    const callback = args.at(-1);
    if (typeof callback === "function") {
      args.splice(-1, 1, function (this: unknown, ...results: Array<unknown>) {
        end();
        callback.apply(this, results);
      });
    }
    try {
      const result = run.apply(this, args);
      if (isPromiseLike(result)) {
        result.then(end, end);
      } else if (typeof callback !== "function") {
        end();
      }
      return result;
    } catch (error) {
      end();
      throw error;
    }
  };

export const countWithCallback: Wrap = (run) => {
  const counted = countUntilSettled(run);
  return function (...args) {
    return (typeof args.at(-1) === "function" ? counted : run).apply(this, args);
  };
};
