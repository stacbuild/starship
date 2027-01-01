import { readFileSync } from "node:fs";
import { Result, Schema } from "effect";
import { FreeRider } from "./free-riders.ts";
import { describeError } from "./streams.ts";

const BaselineEntry = Schema.Struct({
  file: Schema.String,
  ordinary: Schema.optionalKey(Schema.Boolean),
  failure: Schema.optionalKey(Schema.String),
  laws: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  passed: Schema.optionalKey(Schema.Finite),
  failed: Schema.optionalKey(Schema.Finite),
  skipped: Schema.optionalKey(Schema.Finite),
});

const MutantResult = Schema.Struct({
  id: Schema.String,
  number: Schema.optionalKey(Schema.Finite),
  key: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.String),
  function: Schema.optionalKey(Schema.String),
  schema: Schema.optionalKey(Schema.Boolean),
  position: Schema.optionalKey(Schema.Finite),
  line: Schema.optionalKey(Schema.Finite),
  original: Schema.optionalKey(Schema.String),
  replacement: Schema.optionalKey(Schema.String),
  outcome: Schema.String,
  class: Schema.optionalKey(Schema.String),
  detectedOutcome: Schema.optionalKey(Schema.String),
  authored: Schema.optionalKey(Schema.Boolean),
  probeGuard: Schema.optionalKey(Schema.Boolean),
});

const FailedSeed = Schema.Struct({
  file: Schema.String,
  seed: Schema.String,
  replay: Schema.String,
});

const GapResults = Schema.Struct({
  provisional: Schema.optionalKey(Schema.Boolean),
  failedSeeds: FailedSeed.pipe(Schema.Array, Schema.optionalKey),
  baseline: Schema.Array(BaselineEntry),
  results: Schema.Array(MutantResult),
  freeRiders: FreeRider.pipe(Schema.Array, Schema.optionalKey),
  reusedFiles: Schema.String.pipe(Schema.Array, Schema.optionalKey),
});

export type GapResults = typeof GapResults.Type;

export type MutantResult = GapResults["results"][number];

const decodeResults = Schema.decodeUnknownResult(Schema.fromJsonString(GapResults));

export function readResults(path: string): Result.Result<GapResults, string> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    return Result.fail(`the engine finished, but ${path} is unreadable: ${describeError(error)}`);
  }
  const decoded = decodeResults(text);
  return Result.isFailure(decoded)
    ? Result.fail(
        `the engine finished, but ${path} is not a gap report: ${decoded.failure.message}`,
      )
    : Result.succeed(decoded.success);
}
