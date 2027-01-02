import { Clock, Effect, Schema } from "effect";

export class RateLimited extends Schema.TaggedError<
  RateLimited,
  { readonly brand: unique symbol }
>()("RateLimited", { retryAfterSeconds: Schema.Int }) {}

type RateLimit = {
  readonly requests: number;
  readonly windowMs: number;
};

export const makeRateLimiter = ({ requests, windowMs }: RateLimit) =>
  Effect.sync(() => {
    const windows = new Map<string, ReadonlyArray<number>>();
    const take = Effect.fn("RateLimiter.take")(function* (key: string) {
      const now = yield* Clock.currentTimeMillis;
      const recent = (windows.get(key) ?? []).filter((at) => at > now - windowMs);
      const [oldest] = recent;
      if (oldest !== undefined && recent.length >= requests) {
        return yield* new RateLimited({
          retryAfterSeconds: Math.ceil((oldest + windowMs - now) / 1000),
        });
      }
      windows.set(key, [...recent, now]);
    });
    return { take };
  });
