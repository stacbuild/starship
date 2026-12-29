import { expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { it } from "../it.ts";

class Refused extends Schema.TaggedError<Refused, { readonly brand: unique symbol }>()("Refused", {
  reason: Schema.String,
}) {}

it.effect("fails with its typed error", () => Effect.fail(Refused.make({ reason: "no pulse" })));

it.effect("fails on an expect inside the effect", () =>
  Effect.sync(() => expect({ beats: 1 }).toEqual({ beats: 2 })),
);

it.effect("releases what it acquired when it ends", () =>
  Effect.acquireRelease(Effect.void, () =>
    Effect.sync(() => {
      process.stdout.write("released the resource\n");
    }),
  ),
);

let released = false;

it.effect(
  "times out, holding a resource",
  () =>
    Effect.acquireRelease(Effect.void, () => Effect.sync(() => (released = true))).pipe(
      Effect.andThen(Effect.never),
    ),
  { timeout: 50 },
);

test("starts once the timed-out test's fiber has released what it held", () => {
  expect(released).toBe(true);
});
