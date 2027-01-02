import { Schema } from "effect";

export const STALE_ENGINE = 79;

export class StaleEngine extends Schema.TaggedError<
  StaleEngine,
  { readonly brand: unique symbol }
>()("StaleEngine", {
  message: Schema.String,
}) {}

export const isStale = Schema.is(StaleEngine);
