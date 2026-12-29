import { expect, test } from "bun:test";
import { Clock, Console, Effect, Fiber } from "effect";
import { TestClock, TestConsole } from "effect/testing";
import { it } from "./index.ts";
import { runSample } from "./samples.testkit.ts";

it.effect("starts the clock at 0 and moves it only on TestClock.adjust", () =>
  Effect.gen(function* () {
    const start = yield* Clock.currentTimeMillis;
    expect(start).toBe(0);
    const sleeper = yield* Effect.forkChild(Effect.sleep("1 day").pipe(Effect.as("woke")));
    yield* TestClock.adjust("1 day");
    const woke = yield* Fiber.join(sleeper);
    expect(woke).toBe("woke");
    const now = yield* Clock.currentTimeMillis;
    expect(now).toBe(24 * 60 * 60 * 1000);
  }),
);

it.effect("gives each test a clock of its own", () =>
  Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    expect(now).toBe(0);
  }),
);

it.effect("captures the console", () =>
  Effect.gen(function* () {
    yield* Console.log("a line");
    const lines = yield* TestConsole.logLines;
    expect(lines).toEqual(["a line"]);
  }),
);

test("fails a test with the effect's error, and closes its scope, also on a timeout, which in Bun stops nothing the test started", async () => {
  const run = await runSample("effects.sample.ts");
  expect(run.failed).toEqual([
    "fails on an expect inside the effect",
    "fails with its typed error",
    "times out, holding a resource",
  ]);
  expect(run.passed).toEqual([
    "releases what it acquired when it ends",
    "starts once the timed-out test's fiber has released what it held",
  ]);
  expect(run.output).toContain('reason: "no pulse"');
  expect(run.output).toContain('"beats": 2');
  expect(run.output).toContain("released the resource");
  expect(run.output).toContain("this test timed out after 50ms");
  const interruptionIsNoError = "a timed-out test's interruption is no error between tests";
  expect(run.output, interruptionIsNoError).not.toContain("Unhandled error");
  expect(run.output, interruptionIsNoError).not.toContain("All fibers interrupted");
});
