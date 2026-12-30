import { Schema } from "effect";
import { TYPE_ERROR } from "./type-rejections.ts";

export const FILE_RESULTS = "oracle-files.json";

const Text = Schema.String;
const Texts = Schema.Array(Schema.String);

const KeptResult = Schema.Struct({
  place: Text,
  isReached: Schema.Boolean,
  owners: Schema.optionalKey(Texts),
  judgement: Schema.Struct({
    outcome: Schema.Literals(["killed", TYPE_ERROR]),
    class: Schema.optionalKey(Text),
    by: Schema.optionalKey(Texts),
    laws: Schema.optionalKey(Texts),
    randomAlso: Schema.optionalKey(Schema.Boolean),
    changedTests: Schema.optionalKey(Texts),
  }).pipe(Schema.optionalKey),
});

export type KeptResult = typeof KeptResult.Type;

export const KeptFile = Schema.Struct({
  file: Text,
  baseline: Schema.Struct({
    file: Text,
    replays: Schema.Boolean,
    tests: Schema.Array(
      Schema.Struct({
        key: Text,
        fullName: Text,
        names: Schema.optionalKey(Texts),
        state: Schema.Literals(["passed", "skipped"]),
        message: Text,
      }),
    ),
  }),
  results: Schema.Array(KeptResult),
});

export type KeptFile = typeof KeptFile.Type;

export const isKeptFiles = KeptFile.pipe(Schema.Array, Schema.is);

export const KeptFilesText = KeptFile.pipe(Schema.Array, Schema.fromJsonString);
