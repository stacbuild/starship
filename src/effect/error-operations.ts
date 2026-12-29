import type { Shape } from "./error-shape.ts";
import { EXIT, RESULT } from "./error-shape.ts";

export const ERROR_HANDLERS: ReadonlySet<string> = new Set([
  "Effect.catch",
  "Effect.catchAll",
  "Effect.catchEager",
  "Effect.catchFilter",
  "Effect.catchIf",
  "Effect.catchReason",
  "Effect.catchReasons",
  "Effect.catchSome",
  "Effect.catchTag",
  "Effect.catchTags",
  "Effect.tapError",
  "Effect.tapErrorTag",
]);

export const FAILURE_BRANCHES: ReadonlySet<string> = new Set([
  "Effect.match",
  "Effect.matchEager",
  "Effect.matchEffect",
  "Exit.match",
  "Result.match",
]);

export const GUARDS: ReadonlyMap<string, Shape> = new Map([
  ["Result.isFailure", RESULT],
  ["Result.isSuccess", RESULT],
  ["Exit.isFailure", EXIT],
  ["Exit.isSuccess", EXIT],
]);

export const TRANSPARENT: ReadonlySet<string> = new Set([
  "Array.drop",
  "Array.filter",
  "Array.fromIterable",
  "Array.reverse",
  "Array.take",
  "Effect.annotateLogs",
  "Effect.annotateSpans",
  "Effect.delay",
  "Effect.ensuring",
  "Effect.interruptible",
  "Effect.onExit",
  "Effect.provide",
  "Effect.provideService",
  "Effect.scoped",
  "Effect.tap",
  "Effect.uninterruptible",
  "Effect.withLogSpan",
  "Effect.withSpan",
]);

export const ELEMENT_READS: ReadonlySet<string> = new Set([
  "Option.getOrNull",
  "Option.getOrThrow",
  "Option.getOrUndefined",
]);

export const OPTIONAL_ELEMENTS: ReadonlySet<string> = new Set([
  "Array.findFirst",
  "Array.findLast",
  "Array.get",
  "Array.head",
  "Array.last",
]);

export const FAILURE_OPTIONS: ReadonlySet<string> = new Set([
  "Cause.findErrorOption",
  "Exit.findErrorOption",
  "Result.getFailure",
]);

export const LIST_METHODS: ReadonlySet<string> = new Set([
  "concat",
  "filter",
  "reverse",
  "slice",
  "sort",
  "toReversed",
  "toSorted",
]);

export const ELEMENT_METHODS: ReadonlySet<string> = new Set([
  "at",
  "find",
  "findLast",
  "pop",
  "shift",
]);

export const WRITE_METHODS: ReadonlySet<string> = new Set([
  "add",
  "push",
  "set",
  "splice",
  "unshift",
]);

export const COLLECTIONS: ReadonlySet<string> = new Set(["Array", "Map", "Set"]);
