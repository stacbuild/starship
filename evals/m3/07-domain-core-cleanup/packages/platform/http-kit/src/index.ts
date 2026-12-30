import { Clock, Effect } from "effect";

export const makeTtlCache = <Value>({ ttlMs }: { readonly ttlMs: number }) =>
  Effect.sync(() => {
    const kept = new Map<string, { readonly value: Value; readonly readAt: number }>();
    const get = Effect.fn("TtlCache.get")(function* <E, R>(
      key: string,
      load: Effect.Effect<Value, E, R>,
    ) {
      const now = yield* Clock.currentTimeMillis;
      const found = kept.get(key);
      if (found !== undefined && now - found.readAt < ttlMs) {
        return found.value;
      }
      const value = yield* load;
      kept.set(key, { value, readAt: now });
      return value;
    });
    return { get };
  });
