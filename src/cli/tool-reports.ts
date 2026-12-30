import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Array, Function, Predicate, Result, Schema, String } from "effect";
import type { LintReport } from "../lint/index.ts";
import { decodeLintReport } from "../lint/index.ts";
import type { OracleIo } from "../oracle/runner.ts";
import { OracleRunJson } from "./next-findings.ts";

export type ToolRun = { readonly exitCode: number; readonly report: string };

export type RunLint = (args: ReadonlyArray<string>, cwd: string) => Promise<number>;

export type RunOracle = (args: ReadonlyArray<string>, cwd: string, io: OracleIo) => Promise<number>;

const EMPTY_LINT: LintReport = { diagnostics: [] };

const decodeOracleJson = Schema.decodeUnknownResult(Schema.fromJsonString(OracleRunJson));

export function decodeLint(report: string): Result.Result<LintReport, string> {
  return String.trim(report) === "" ? Result.succeed(EMPTY_LINT) : decodeLintReport(report);
}

export function decodeOracle({ exitCode, report }: ToolRun): Result.Result<OracleRunJson, string> {
  return String.trim(report) === ""
    ? Result.succeed({ exitCode, packages: [] })
    : Result.mapError(
        decodeOracleJson(report),
        (error) => `the starship oracle JSON report does not decode: ${error.message}`,
      );
}

export const lintReportOf: {
  (cwd: string, args?: ReadonlyArray<string>): (run: RunLint) => Promise<ToolRun>;
  (run: RunLint, cwd: string, args?: ReadonlyArray<string>): Promise<ToolRun>;
} = Function.dual(
  (args) => Predicate.isFunction(args[0]),
  async (run: RunLint, cwd: string, args: ReadonlyArray<string> = []): Promise<ToolRun> => {
    const dir = mkdtempSync(join(tmpdir(), "starship-lint-report-"));
    const file = join(dir, "lint.json");
    try {
      const exitCode = await run(["--format=json", `--output-file=${file}`, ...args], cwd);
      return { exitCode, report: existsSync(file) ? readFileSync(file, "utf8") : "" };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

export const oracleReportOf: {
  (
    args: ReadonlyArray<string>,
    root: string,
    stderr: OracleIo["stderr"],
  ): (run: RunOracle) => Promise<ToolRun>;
  (
    run: RunOracle,
    args: ReadonlyArray<string>,
    root: string,
    stderr: OracleIo["stderr"],
  ): Promise<ToolRun>;
} = Function.dual(
  4,
  async (
    run: RunOracle,
    args: ReadonlyArray<string>,
    root: string,
    stderr: OracleIo["stderr"],
  ): Promise<ToolRun> => {
    const out: Array<string> = [];
    const exitCode = await run([...args, "--json"], root, {
      stdout: (text) => {
        out.push(text);
      },
      stderr,
    });
    return { exitCode, report: Array.join(out, "") };
  },
);
