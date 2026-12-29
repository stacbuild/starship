import type { Shape } from "./error-shape.ts";
import { CAUSE, EXIT, RESULT } from "./error-shape.ts";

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
  "Effect.matchCause",
  "Effect.matchCauseEager",
  "Effect.matchCauseEffect",
  "Effect.matchEffect",
  "Exit.match",
  "Result.match",
]);

export const CAUSE_BRANCHES: ReadonlySet<string> = new Set([
  "Effect.matchCause",
  "Effect.matchCauseEager",
  "Effect.matchCauseEffect",
]);

export const VALUE_BRANCHES: ReadonlySet<string> = new Set([
  "Effect.match",
  "Effect.matchCause",
  "Effect.matchCauseEager",
  "Effect.matchEager",
]);

export const GUARDS: ReadonlyMap<string, Shape> = new Map([
  ["Result.isFailure", RESULT],
  ["Result.isSuccess", RESULT],
  ["Exit.isFailure", EXIT],
  ["Exit.isSuccess", EXIT],
]);

export const REIFIED_HANDLERS: ReadonlyMap<string, Shape> = new Map([
  ["Effect.catchCause", CAUSE],
  ["Effect.onError", CAUSE],
  ["Effect.onExit", EXIT],
  ["Effect.tapCause", CAUSE],
]);

export const REIFIED_CALLS: ReadonlyMap<string, Shape> = new Map([
  ["Cause.die", CAUSE],
  ["Cause.fail", CAUSE],
  ["Cause.fromReasons", CAUSE],
  ["Exit.asVoid", EXIT],
  ["Exit.die", EXIT],
  ["Exit.fail", EXIT],
  ["Exit.failCause", EXIT],
  ["Result.all", RESULT],
  ["Result.fail", RESULT],
  ["Result.flip", RESULT],
  ["Result.gen", RESULT],
  ["Result.try", RESULT],
]);

export const REIFIED_TRANSFORMS: ReadonlyMap<string, Shape> = new Map([
  ["Cause.annotate", CAUSE],
  ["Cause.combine", CAUSE],
  ["Cause.map", CAUSE],
  ["Exit.map", EXIT],
  ["Exit.mapBoth", EXIT],
  ["Exit.mapError", EXIT],
  ["Result.andThen", RESULT],
  ["Result.filterOrFail", RESULT],
  ["Result.flatMap", RESULT],
  ["Result.fromNullishOr", RESULT],
  ["Result.fromOption", RESULT],
  ["Result.map", RESULT],
  ["Result.mapBoth", RESULT],
  ["Result.mapError", RESULT],
  ["Result.orElse", RESULT],
  ["Result.tap", RESULT],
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
