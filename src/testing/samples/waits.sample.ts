import { test } from "bun:test";
import { scheduler, setInterval as ticks } from "node:timers/promises";
import { promisify } from "node:util";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { it } from "../it.ts";

test("sleeps on setTimeout", () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 150);
  }));

test("sleeps with Bun.sleep", () => Bun.sleep(150));

test("polls on setInterval", () => {
  let polls = 0;
  return new Promise<void>((resolve) => {
    const poll = setInterval(() => {
      if (++polls < 8) {
        return;
      }
      clearInterval(poll);
      resolve();
    }, 20);
  });
});

test("sleeps on Effect's live clock", () => Effect.runPromise(Effect.sleep("150 millis")));

it.effect("sleeps an hour on the TestClock", () =>
  Effect.gen(function* () {
    const sleeper = yield* Effect.forkChild(Effect.sleep("1 hour"));
    yield* TestClock.adjust("1 hour");
    yield* Fiber.join(sleeper);
  }),
);

test("waits for a child process", async () => {
  await Bun.spawn(["sleep", "0.3"]).exited;
});

test("clears a timeout that never fires", () => {
  clearTimeout(setTimeout(() => undefined, 10_000));
});

test("lets a short timer fire", () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 20);
  }));

test("leaves a timer that fires during the next test", () => {
  setTimeout(() => undefined, 150);
});

test("runs while another test's timer fires", async () => {
  await Bun.spawn(["sleep", "0.3"]).exited;
});

test("lets an unref'd timer fire", async () => {
  setTimeout(() => undefined, 150).unref();
  await Bun.spawn(["sleep", "0.3"]).exited;
});

test("polls on setInterval(fn, 0)", () => {
  let polls = 0;
  return new Promise<void>((resolve) => {
    const poll = setInterval(() => {
      if (++polls < 150) {
        return;
      }
      clearInterval(poll);
      resolve();
    }, 0);
  });
});

test("waits for AbortSignal.timeout, whose timer is unref'd", () => {
  const signal = AbortSignal.timeout(150);
  return new Promise<void>((resolve) => {
    signal.addEventListener("abort", () => {
      resolve();
    });
  });
});

test("sleeps with util.promisify(setTimeout)", () => promisify(setTimeout)(150));

test("sleeps briefly with util.promisify(setTimeout)", () => promisify(setTimeout)(20));

test("waits on scheduler.wait", () => scheduler.wait(150));

test("loops on node:timers/promises' setInterval", async () => {
  let polls = 0;
  for await (const tick of ticks(25, "tick")) {
    if (tick === "tick" && ++polls === 6) {
      break;
    }
  }
});
