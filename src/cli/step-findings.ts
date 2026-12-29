import { resolve } from "node:path";
import { Array, Function, Predicate, Result, Schema, String } from "effect";
import type { CompiledPolicy, NextFinding, StarshipConfig } from "../core/index.ts";
import { compilePolicy, NEXT_RULES } from "../core/index.ts";
import type { LintReport } from "../lint/index.ts";
import type { OracleLockCheck } from "../oracle/lock.ts";
import type { SyncEvaluation } from "./check.ts";
import type { CheckStep } from "./check-args.ts";
import { SYNC_CHECK_STEPS } from "./check-args.ts";
import { lockWorkspaces } from "./check-reports.ts";
import type { FormatRun } from "./format.ts";
import type { WorkspaceKinds } from "./next-findings.ts";
import {
  formatFindings,
  lintFindings,
  lintRunFinding,
  lockFindings,
  oracleFindings,
  stepFindings,
  typecheckFindings,
} from "./next-findings.ts";
import type { SetupFinding } from "./setup.ts";
import type { SinceFinding } from "./since-findings.ts";
import { fromNext } from "./since-findings.ts";
import type { ToolRun } from "./tool-reports.ts";
import { decodeLint, decodeOracle } from "./tool-reports.ts";
import type { TypecheckRun } from "./typecheck.ts";
import { typecheckExitCode } from "./typecheck.ts";

export type StepTools = {
  readonly checkTypes: (root: string, config: StarshipConfig) => Promise<TypecheckRun>;
  readonly checkFormat: (root: string) => Promise<FormatRun>;
  readonly runLintReport: (root: string) => Promise<ToolRun>;
  readonly runOwnershipReport: (root: string) => Promise<ToolRun>;
  readonly runOracleReport: (root: string) => Promise<ToolRun>;
};

export type StepResult = {
  readonly exitCode: number;
  readonly findings: ReadonlyArray<SinceFinding>;
  readonly warnings: ReadonlyArray<SinceFinding>;
  readonly incomplete: boolean;
};

export type Results = ReadonlyMap<CheckStep, StepResult>;

type Tree = {
  readonly root: string;
  readonly config: StarshipConfig;
  readonly policy: CompiledPolicy;
};

export const STATIC_TOOL_STEPS: ReadonlyArray<CheckStep> = [
  "typecheck",
  "format",
  "lint",
  "ownership",
];

const NOT_RUN: ReadonlySet<string> = new Set([NEXT_RULES.lintRun, NEXT_RULES.typecheckRun]);

export const treeOf: {
  (config: StarshipConfig): (root: string) => Tree;
  (root: string, config: StarshipConfig): Tree;
} = Function.dual(2, (root: string, config: StarshipConfig): Tree => ({
  root,
  config,
  policy: compilePolicy(config, lockWorkspaces(root)),
}));

function lockChanges(lock: OracleLockCheck | undefined): ReadonlyArray<SinceFinding> {
  if (lock?.status !== "differs") {
    return [];
  }
  const { added, changed, removed } = lock.diff;
  const laws = [
    ...Array.map(added, (law) => ({ change: "added", law })),
    ...Array.map(changed, ({ after }) => ({ change: "changed", law: after })),
    ...Array.map(removed, (law) => ({ change: "removed", law })),
  ];
  return Array.map(laws, ({ change, law }) => ({
    step: "lock",
    rule: undefined,
    group: Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))([
        law.package,
        law.statement,
        law.limits ?? "",
      ]),
    ),
    file: undefined,
    line: undefined,
    message: `${change} law ${law.id} (${law.package}) differs from ${lock.file}`,
    workspace: law.package,
  }));
}

export function setupFindings(findings: ReadonlyArray<SetupFinding>): ReadonlyArray<SinceFinding> {
  return Array.map(findings, (finding) => ({
    step: "setup",
    rule: finding.rule,
    group: finding.file,
    file: finding.file,
    line: undefined,
    message: finding.detail,
  }));
}

export const syncResults: {
  (policy: CompiledPolicy): (arg0: SyncEvaluation) => Results;
  (arg0: SyncEvaluation, policy: CompiledPolicy): Results;
} = Function.dual(2, ({ setup, steps }: SyncEvaluation, policy: CompiledPolicy): Results => {
  const found = [
    ...setupFindings(setup.findings),
    ...Array.map(stepFindings(steps, policy), (finding) => fromNext(finding.step, finding)),
    ...Array.map(lockFindings(steps.lock), (finding) => fromNext("lock", finding)),
    ...lockChanges(steps.lock),
  ];
  return new Map(
    Array.map(SYNC_CHECK_STEPS, (step) => {
      const findings = Array.filter(found, (finding) => finding.step === step);
      return [
        step,
        { exitCode: findings.length === 0 ? 0 : 1, findings, warnings: [], incomplete: false },
      ];
    }),
  );
});

function toolResult(
  step: CheckStep,
  exitCode: number,
  findings: ReadonlyArray<NextFinding>,
): StepResult {
  return {
    exitCode,
    findings: Array.map(findings, (finding) => fromNext(step, finding)),
    warnings: [],
    incomplete: exitCode > 1 || Array.some(findings, ({ rule }) => NOT_RUN.has(rule)),
  };
}

function unreadable(step: CheckStep, exitCode: number, message: string): StepResult {
  return {
    exitCode: Math.max(exitCode, 2),
    findings: [{ step, rule: undefined, group: ".", file: undefined, line: undefined, message }],
    warnings: [],
    incomplete: true,
  };
}

function isError({ severity }: LintReport["diagnostics"][number]): boolean {
  return String.toLowerCase(severity) === "error";
}

export const lintDiagnostics: {
  (
    root: string,
    policy: WorkspaceKinds,
    cwd?: string,
  ): (report: LintReport) => Pick<StepResult, "findings" | "warnings">;
  (
    report: LintReport,
    root: string,
    policy: WorkspaceKinds,
    cwd?: string,
  ): Pick<StepResult, "findings" | "warnings">;
} = Function.dual(
  (args) => !Predicate.isString(args[0]),
  (
    { diagnostics }: LintReport,
    root: string,
    policy: WorkspaceKinds,
    cwd: string = root,
  ): Pick<StepResult, "findings" | "warnings"> => {
    const found = (severe: boolean): ReadonlyArray<SinceFinding> =>
      Array.map(
        lintFindings(
          {
            diagnostics: Array.flatMap(diagnostics, (item) =>
              isError(item) === severe
                ? [{ ...item, severity: "error", filename: resolve(cwd, item.filename) }]
                : [],
            ),
          },
          root,
          policy,
        ).findings,
        (finding) => fromNext("lint", finding),
      );
    return { findings: found(true), warnings: found(false) };
  },
);

function lintResult({ exitCode, report }: ToolRun, { root, policy }: Tree): StepResult {
  const decoded = decodeLint(report);
  if (Result.isFailure(decoded)) {
    return unreadable("lint", exitCode, decoded.failure);
  }
  const { findings, warnings } = lintDiagnostics(decoded.success, root, policy);
  return exitCode !== 0 && findings.length === 0
    ? { ...toolResult("lint", exitCode, [lintRunFinding(exitCode)]), warnings }
    : { exitCode, findings, warnings, incomplete: exitCode > 1 };
}

export const runTool: {
  (tree: Tree, tools: StepTools): (step: CheckStep) => Promise<StepResult>;
  (step: CheckStep, tree: Tree, tools: StepTools): Promise<StepResult>;
} = Function.dual(3, async (step: CheckStep, tree: Tree, tools: StepTools): Promise<StepResult> => {
  const { root, config, policy } = tree;
  if (step === "typecheck") {
    const run = await tools.checkTypes(root, config);
    return toolResult(step, typecheckExitCode(run), typecheckFindings(run, policy));
  }
  if (step === "format") {
    const run = await tools.checkFormat(root);
    return toolResult(step, run.exitCode, formatFindings(run));
  }
  if (step === "lint") {
    return lintResult(await tools.runLintReport(root), tree);
  }
  const run = await (step === "ownership"
    ? tools.runOwnershipReport(root)
    : tools.runOracleReport(root));
  const report = decodeOracle(run);
  return Result.isFailure(report)
    ? unreadable(step, run.exitCode, report.failure)
    : toolResult(step, run.exitCode, oracleFindings(report.success, root, policy));
});

export const runTools: {
  (tree: Tree, tools: StepTools): (steps: ReadonlyArray<CheckStep>) => Promise<Results>;
  (steps: ReadonlyArray<CheckStep>, tree: Tree, tools: StepTools): Promise<Results>;
} = Function.dual(
  3,
  async (steps: ReadonlyArray<CheckStep>, tree: Tree, tools: StepTools): Promise<Results> =>
    new Map(
      await Promise.all(
        Array.map(steps, async (step) => [step, await runTool(step, tree, tools)] as const),
      ),
    ),
);
