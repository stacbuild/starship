import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Result, Schema } from "effect";
import type { LintReport } from "../lint/index.ts";
import { decodeLintReport } from "../lint/index.ts";
import type { OracleIo } from "../oracle/runner.ts";
import { OracleRunJson } from "./next-findings.ts";

export type ToolRun = { readonly exitCode: number; readonly report: string };

export type RunLint = (args: ReadonlyArray<string>, cwd: string) => Promise<number>;

type RunOracle = (args: ReadonlyArray<string>, cwd: string, io: OracleIo) => Promise<number>;

const EMPTY_LINT: LintReport = { diagnostics: [] };

const decodeOracleJson = Schema.decodeUnknownResult(Schema.fromJsonString(OracleRunJson));

export function decodeLint(report: string): Result.Result<LintReport, string> {
  return report.trim() === "" ? Result.succeed(EMPTY_LINT) : decodeLintReport(report);
}

export function decodeOracle({ exitCode, report }: ToolRun): Result.Result<OracleRunJson, string> {
  return report.trim() === ""
    ? Result.succeed({ exitCode, packages: [] })
    : Result.mapError(
        decodeOracleJson(report),
        (error) => `the starship oracle JSON report does not decode: ${error.message}`,
      );
}

export async function lintReportOf(
  run: RunLint,
  cwd: string,
  args: ReadonlyArray<string> = [],
): Promise<ToolRun> {
  const dir = mkdtempSync(join(tmpdir(), "starship-lint-report-"));
  const file = join(dir, "lint.json");
  try {
    const exitCode = await run(["--format=json", `--output-file=${file}`, ...args], cwd);
    return { exitCode, report: existsSync(file) ? readFileSync(file, "utf8") : "" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function oracleReportOf(
  run: RunOracle,
  args: ReadonlyArray<string>,
  root: string,
  stderr: OracleIo["stderr"],
): Promise<ToolRun> {
  const out: Array<string> = [];
  const exitCode = await run([...args, "--json"], root, {
    stdout: (text) => {
      out.push(text);
    },
    stderr,
  });
  return { exitCode, report: out.join("") };
}
