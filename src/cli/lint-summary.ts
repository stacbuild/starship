import { Array, Result } from "effect";
import type { LintReport } from "../lint/index.ts";
import { hasExplicitConfig } from "../lint/index.ts";
import { lintDirectoryOf, printsPassSummary } from "../lint/runner.ts";
import type { OracleIo } from "../oracle/runner.ts";
import { lockWorkspaces } from "./check-reports.ts";
import { DETAILS_HINT, ruleSummary, warningSummary, workspaceSummary } from "./finding-summary.ts";
import { lintDiagnostics } from "./step-findings.ts";
import type { RunLint } from "./tool-reports.ts";
import { decodeLint, lintReportOf } from "./tool-reports.ts";

type LintSummary = {
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly root: string;
  readonly hasConfig: boolean;
  readonly run: RunLint;
  readonly io: OracleIo;
};

type ReportOrigin = { readonly cwd: string; readonly root: string; readonly exitCode: number };

const SUMMARY = "--summary";

const REPORT_FLAG = /^(?:--format|--output-file|-f|-o)/;

function flagsOf(args: ReadonlyArray<string>): ReadonlyArray<string> {
  const end = args.indexOf("--");
  return end === -1 ? args : args.slice(0, end);
}

export function wantsSummary(args: ReadonlyArray<string>): boolean {
  return flagsOf(args).includes(SUMMARY);
}

function summaryLines(
  report: LintReport,
  { cwd, root, exitCode }: ReportOrigin,
): ReadonlyArray<string> {
  const { findings, warnings } = lintDiagnostics(report, root, { workspaces: [] }, cwd);
  const labeled = { fresh: findings, inherited: [] };
  const files = report.number_of_files;
  const scope = files === undefined ? "" : ` in ${files} file(s)`;
  const failure =
    findings.length === 0 && warnings.length === 0
      ? `✗ starship lint: exited ${exitCode} without a finding; fix the problem it printed`
      : `✗ starship lint: ${findings.length} error(s)${scope}`;
  const verdict =
    exitCode === 0
      ? files === undefined
        ? "✓ starship lint: no errors"
        : `✓ starship lint: ${files} file(s) linted, no errors`
      : failure;
  return [
    verdict,
    ...ruleSummary(labeled, false),
    ...warningSummary("starship lint", warnings),
    ...(findings.length === 0
      ? []
      : ["", ...workspaceSummary([labeled], lockWorkspaces(root), false), "", DETAILS_HINT]),
  ];
}

export async function runLintSummary(summary: LintSummary): Promise<number> {
  const { cwd, root, io } = summary;
  const flags = flagsOf(summary.args);
  const args = [
    ...Array.filter(flags, (arg) => arg !== SUMMARY),
    ...summary.args.slice(flags.length),
  ];
  if (Array.some(flags, (arg) => REPORT_FLAG.test(arg)) || !printsPassSummary(args)) {
    io.stderr(
      "starship lint: --summary prints its own report; remove --format, --output-file, and every flag that prints information, such as --list-files\n",
    );
    return 1;
  }
  const { exitCode, report } = await lintReportOf(summary.run, cwd, args);
  const decoded = decodeLint(report);
  if (Result.isFailure(decoded)) {
    io.stderr(`starship lint: ${decoded.failure}\n`);
    return Math.max(exitCode, 2);
  }
  const directory =
    summary.hasConfig && !hasExplicitConfig(args) ? root : lintDirectoryOf(args, cwd);
  const lines = summaryLines(decoded.success, { cwd: directory, root, exitCode });
  io.stdout(
    Array.join(
      Array.map(lines, (line) => `${line}\n`),
      "",
    ),
  );
  return exitCode;
}
