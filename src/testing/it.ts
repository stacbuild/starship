import { onTestFinished, test } from "bun:test";
import { Cause, Effect, Exit, Fiber, Layer } from "effect";
import type { Scope } from "effect";
import { TestClock, TestConsole } from "effect/testing";

const TestServices = Layer.mergeAll(TestClock.layer(), TestConsole.layer);

async function run<A, E>(effect: Effect.Effect<A, E, Scope.Scope>): Promise<void> {
  const fiber = Effect.runFork(effect.pipe(Effect.scoped, Effect.provide(TestServices)));
  let testEnded = false;
  onTestFinished(() => {
    testEnded = true;
    return fiber.pipe(Fiber.interrupt, Effect.runPromise);
  });
  const exit = await fiber.pipe(Fiber.await, Effect.runPromise);
  if (testEnded || Exit.isSuccess(exit)) {
    return;
  }
  const error = Cause.squash(exit.cause);
  throw error instanceof Error ? error : new Error(Cause.pretty(exit.cause));
}

export const it = {
  effect<A, E>(
    name: string,
    body: () => Effect.Effect<A, E, Scope.Scope>,
    options?: Parameters<typeof test>[2],
  ): void {
    test(name, () => run(body()), options);
  },
};
