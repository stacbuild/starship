import { Schema } from "effect";

const OwnershipQuestion = Schema.Struct({
  directory: Schema.String,
  oracleFiles: Schema.Array(Schema.String),
  sources: Schema.Array(Schema.String),
});

const UnownedMutant = Schema.Struct({
  id: Schema.String,
  source: Schema.String,
  function: Schema.String,
  outcome: Schema.Literal("unowned"),
});

const OwnershipAnswer = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("found"),
    unowned: Schema.Array(UnownedMutant),
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    cause: Schema.String,
    fix: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("failed"), error: Schema.String }),
]);

export type OwnershipQuestion = typeof OwnershipQuestion.Type;
export type OwnershipAnswer = typeof OwnershipAnswer.Type;

export const OwnershipQuestions = OwnershipQuestion.pipe(Schema.Array, Schema.fromJsonString);
export const OwnershipAnswers = OwnershipAnswer.pipe(Schema.Array, Schema.fromJsonString);
