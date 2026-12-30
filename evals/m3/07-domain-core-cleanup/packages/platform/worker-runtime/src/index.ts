import { Effect, Predicate, Schedule } from "effect";

type RetryPolicy = {
  readonly attempts: number;
  readonly delayMs: number;
};

export const retryTransient = <A, E, R>(
  effect: Effect.Effect<A, E, R>,
  { attempts, delayMs }: RetryPolicy,
): Effect.Effect<A, E, R> =>
  Effect.retry(effect, {
    while: (error) => Predicate.hasProperty(error, "retryable") && error.retryable === true,
    times: attempts - 1,
    schedule: Schedule.exponential(delayMs),
  });
