import asyncHooks from "node:async_hooks";
import { types } from "node:util";
import { installAesGcm } from "./aes-gcm.ts";
import { countUntilSettled } from "./outside-work.ts";
import type { Wrap } from "./wrap.ts";
import { wrapMember } from "./wrap.ts";

export const realClocks = {
  time: Date.now.bind(Date),
  monotonic: performance.now.bind(performance),
  setTimeout: globalThis.setTimeout,
  clearTimeout: globalThis.clearTimeout,
  setInterval: globalThis.setInterval,
  clearInterval: globalThis.clearInterval,
  setImmediate: globalThis.setImmediate,
};

export const clockUse = { seen: false };

export const liveTimers = new Map<unknown, number>();

const reading: Wrap = (read) =>
  function (...args) {
    clockUse.seen = true;
    return read.apply(this, args);
  };

const dueAfter = (delay: unknown): number => realClocks.monotonic() + (Number(delay) || 0);

const tracking =
  (kind: "once" | "repeating", dueAt: (delay: unknown) => number): Wrap =>
  (start) =>
    function (...args) {
      const [run, delay] = args;
      if (typeof run !== "function") {
        return start.apply(this, args);
      }
      args.splice(0, 1, function (this: unknown, ...values: Array<unknown>) {
        if (kind === "once") {
          liveTimers.delete(timer);
        } else {
          liveTimers.set(timer, dueAt(delay));
        }
        run.apply(this, values);
      });
      const timer = start.apply(this, args);
      liveTimers.set(timer, dueAt(delay));
      return timer;
    };

const forgetting: Wrap = (clear) =>
  function (...args) {
    const [timer] = args;
    liveTimers.delete(timer);
    if (typeof timer === "number" || typeof timer === "string") {
      for (const live of liveTimers.keys()) {
        if (Number(live) === Number(timer)) {
          liveTimers.delete(live);
        }
      }
    }
    return clear.apply(this, args);
  };

const isDate = (value: unknown): value is Date => types.isDate(value);

const trackDate = (): void => {
  const original = globalThis.Date;
  wrapMember(original, "now", reading);
  Reflect.set(globalThis, "__oracleTrackedDate", original);
  globalThis.Date = new Proxy(original, {
    construct: (target, args, newTarget) => {
      clockUse.seen ||= args.length === 0;
      const date: unknown = Reflect.construct(target, args, newTarget);
      if (!isDate(date)) {
        throw new TypeError("Date made no date");
      }
      return date;
    },
    apply: (target) => {
      clockUse.seen = true;
      return target();
    },
  });
};

const trackFibers = (): void => {
  asyncHooks.AsyncResource = class extends asyncHooks.AsyncResource {
    override runInAsyncScope<This, Result>(
      run: (this: This, ...args: Array<unknown>) => Result,
      self?: This,
      ...args: Array<unknown>
    ): Result {
      clockUse.seen = true;
      return super.runInAsyncScope(run, self, ...args);
    }
  };
};

const rememberIntlLists = (): void => {
  const { supportedValuesOf } = Intl;
  const lists = new Map<string, ReadonlyArray<string>>();
  Intl.supportedValuesOf = (key) => {
    const list = lists.get(key) ?? supportedValuesOf(key);
    lists.set(key, list);
    return [...list];
  };
};

export const installClocks = (): void => {
  wrapMember(globalThis, "setTimeout", (start) => reading(tracking("once", dueAfter)(start)));
  wrapMember(globalThis, "setInterval", (start) => reading(tracking("repeating", dueAfter)(start)));
  wrapMember(
    globalThis,
    "setImmediate",
    tracking("once", () => 0),
  );
  for (const name of ["clearTimeout", "clearInterval", "clearImmediate"]) {
    wrapMember(globalThis, name, forgetting);
  }
  trackDate();
  wrapMember(performance, "now", reading);
  wrapMember(process, "hrtime", reading);
  wrapMember(process.hrtime, "bigint", reading);
  wrapMember(process, "uptime", reading);
  wrapMember(AbortSignal, "timeout", reading);
  const { subtle } = crypto;
  installAesGcm(subtle);
  for (const name of Object.getOwnPropertyNames(Object.getPrototypeOf(subtle))) {
    if (name !== "constructor") {
      wrapMember(subtle, name, countUntilSettled);
    }
  }
  trackFibers();
  rememberIntlLists();
};
