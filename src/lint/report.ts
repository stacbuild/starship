import { Result, Schema } from "effect";
import { NEXT_RULES } from "../core/index.ts";

export const LintDiagnostic = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  severity: Schema.String,
  filename: Schema.String,
  message: Schema.String,
  help: Schema.optionalKey(Schema.String),
  labels: Schema.Array(
    Schema.Struct({ span: Schema.Struct({ line: Schema.Int, column: Schema.Int }) }),
  ),
});

export type LintDiagnostic = typeof LintDiagnostic.Type;

export const LintReport = Schema.Struct({
  diagnostics: Schema.Array(LintDiagnostic),
  number_of_files: Schema.optionalKey(Schema.Int),
});

export type LintReport = typeof LintReport.Type;

const decodeReport = Schema.decodeUnknownResult(Schema.fromJsonString(LintReport));

export function decodeLintReport(json: string): Result.Result<LintReport, string> {
  return Result.mapError(
    decodeReport(json),
    (error) => `the bun lint JSON report does not decode: ${error.message}`,
  );
}

const EXPLAIN_POINTER = /\(run `starship explain ([^`\s]+)`\)/g;

const RULE_CODE = /^([^()]+)\(([^()]+)\)$/;

export function ruleIdOf(code: string | undefined, message: string): string {
  const pointer = [...message.matchAll(EXPLAIN_POINTER)].at(-1)?.[1];
  const match = code === undefined ? null : RULE_CODE.exec(code);
  const plugin = match?.[1];
  const rule = match?.[2];
  return pointer !== undefined
    ? pointer
    : code === undefined
      ? NEXT_RULES.lintRun
      : plugin === undefined || rule === undefined
        ? code
        : plugin === "eslint"
          ? rule
          : `${plugin}/${rule}`;
}
