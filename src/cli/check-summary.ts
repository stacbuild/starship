import { Array } from "effect";
import type { StarshipConfig } from "../core/index.ts";
import type { OracleIo } from "../oracle/runner.ts";
import type { FastCheckResult } from "./check.ts";
import type { CheckStep } from "./check-args.ts";
import { SYNC_CHECK_STEPS } from "./check-args.ts";
import { lockWorkspaces } from "./check-reports.ts";
import { DETAILS_HINT, stepSummary, workspaceSummary } from "./finding-summary.ts";
import type { LabeledFindings } from "./since-findings.ts";
import type { Results, StepResult, StepTools } from "./step-findings.ts";
import { runTool, setupFindings, STATIC_TOOL_STEPS, syncResults, treeOf } from "./step-findings.ts";

type SummaryCheck = {
  readonly root: string;
  readonly fast: FastCheckResult;
  readonly runs: (step: CheckStep, config: StarshipConfig) => boolean;
  readonly keepGoing: boolean;
  readonly tools: StepTools;
  readonly io: OracleIo;
};

function syncResultsOf(root: string, fast: FastCheckResult): Results {
  const { config, evaluated, blocked } = fast;
  if (config !== undefined && evaluated !== undefined) {
    const results = syncResults(evaluated, treeOf(root, config).policy);
    const ran = new Set(Array.map(evaluated.sections, ({ step }) => step));
    return new Map(Array.filter([...results], ([step]) => ran.has(step)));
  }
  const findings = setupFindings(blocked?.setup.findings ?? []);
  return new Map([["setup", { exitCode: 2, findings, warnings: [], incomplete: true }]]);
}

export async function runCheckSummary(check: SummaryCheck): Promise<number> {
  const { root, fast, keepGoing, tools, io } = check;
  const { config, evaluated, blocked } = fast;
  const sections = (evaluated ?? blocked)?.sections ?? [];
  const reported: Array<LabeledFindings> = [];
  const failed = new Set<CheckStep>(fast.failedSteps);
  let maxExit = fast.exitCode;

  const print = (lines: ReadonlyArray<string>): void => {
    io.stdout(
      Array.join(
        Array.map(lines, (line) => `${line}\n`),
        "",
      ),
    );
  };
  const report = (step: CheckStep, result: StepResult): void => {
    const labeled = { fresh: result.findings, inherited: [] };
    reported.push(labeled);
    maxExit = Math.max(maxExit, result.exitCode);
    if (result.exitCode !== 0) {
      failed.add(step);
    }
    print(
      stepSummary({
        step,
        ...labeled,
        warnings: result.warnings,
        exitCode: result.exitCode,
        isCompared: false,
        sections,
        lock: evaluated?.steps.lock,
      }),
    );
  };

  const sync = syncResultsOf(root, fast);
  for (const step of SYNC_CHECK_STEPS) {
    const result = sync.get(step);
    if (result !== undefined) {
      report(step, { ...result, exitCode: fast.failedSteps.includes(step) ? 1 : 0 });
    }
  }
  if (config !== undefined && evaluated !== undefined) {
    const tree = treeOf(root, config);
    for (const step of Array.filter(STATIC_TOOL_STEPS, (candidate) =>
      check.runs(candidate, config),
    )) {
      if (fast.blocksLint && (step === "lint" || step === "ownership")) {
        print([`- skipped ${step} (setup failed)`]);
      } else {
        report(step, await runTool(step, tree, tools));
      }
    }
    if (check.runs("oracle", config)) {
      if (failed.size > 0 && !keepGoing) {
        print([
          `- skipped oracle (${Array.join([...failed], ", ")} failed; pass --keep-going to run it anyway)`,
        ]);
      } else {
        report("oracle", await runTool("oracle", tree, tools));
      }
    }
  }
  const total = Array.reduce(reported, 0, (sum, { fresh }) => sum + fresh.length);
  if (total > 0) {
    print(["", ...workspaceSummary(reported, lockWorkspaces(root), false), "", DETAILS_HINT]);
  }
  print([
    "",
    maxExit === 0
      ? "✓ check: passed"
      : `✗ check: failed with ${total} finding(s) (exit ${maxExit})`,
  ]);
  return maxExit;
}
