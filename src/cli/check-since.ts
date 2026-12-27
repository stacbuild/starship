import { realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { Result } from "effect";
import type { CompiledPolicy, NextFinding, StarshipConfig } from "../core/index.ts";
import { compilePolicy, NEXT_RULES } from "../core/index.ts";
import type { OracleIo } from "../oracle/runner.ts";
import type { OracleLockCheck } from "../oracle/lock.ts";
import { oracleLockDirective } from "../oracle/lock.ts";
import type { Baseline, Commit } from "./baseline.ts";
import { checkoutBaseline } from "./baseline.ts";
import type { RunCheckOptions, StepSection, SyncEvaluation } from "./check.ts";
import { CHECK_STEPS, runFastCheck, SYNC_CHECK_STEPS } from "./check.ts";
import type { CheckStep } from "./check-args.ts";
import { enabledCheckSteps, lockWorkspaces } from "./check-reports.ts";
import type { FormatRun } from "./format.ts";
import {
  formatFindings,
  lintFindings,
  lintRunFinding,
  lockFindings,
  oracleFindings,
  stepFindings,
  typecheckFindings,
} from "./next-findings.ts";
import type { LabeledFindings, SinceFinding, TreeFindings } from "./since-findings.ts";
import { fromNext, labelFindings } from "./since-findings.ts";
import type { ToolRun } from "./tool-reports.ts";
import { decodeLint, decodeOracle } from "./tool-reports.ts";
import type { TypecheckRun } from "./typecheck.ts";
import { readText } from "../oracle/module-links.ts";

type SinceTools = {
  readonly checkTypes: (root: string, config: StarshipConfig) => Promise<TypecheckRun>;
  readonly checkFormat: (root: string) => Promise<FormatRun>;
  readonly runLintReport: (root: string) => Promise<ToolRun>;
  readonly runOwnershipReport: (root: string) => Promise<ToolRun>;
  readonly runOracleReport: (root: string) => Promise<ToolRun>;
};

type SinceCheck = {
  readonly root: string;
  readonly commit: Commit;
  readonly config: StarshipConfig;
  readonly evaluated: SyncEvaluation;
  readonly blocksLint: boolean;
  readonly runs: (step: CheckStep) => boolean;
  readonly keepGoing: boolean;
  readonly options: RunCheckOptions;
  readonly tools: SinceTools;
  readonly explains: (rule: string) => boolean;
  readonly io: OracleIo;
};

type StepResult = {
  readonly findings: ReadonlyArray<SinceFinding>;
  readonly incomplete: boolean;
};

type Results = ReadonlyMap<CheckStep, StepResult>;

type Tree = {
  readonly root: string;
  readonly config: StarshipConfig;
  readonly policy: CompiledPolicy;
};

const NOTHING: StepResult = { findings: [], incomplete: false };

const STATIC_TOOL_STEPS: ReadonlyArray<CheckStep> = ["typecheck", "format", "lint", "ownership"];

const NOT_RUN: ReadonlySet<string> = new Set([NEXT_RULES.lintRun, NEXT_RULES.typecheckRun]);

const DETAIL = "      ";

function treeOf(root: string, config: StarshipConfig): Tree {
  return { root, config, policy: compilePolicy(config, lockWorkspaces(root)) };
}

function lockChanges(lock: OracleLockCheck | undefined): ReadonlyArray<SinceFinding> {
  if (lock?.status !== "differs") {
    return [];
  }
  const { added, changed, removed } = lock.diff;
  const laws = [
    ...added.map((law) => ({ change: "added", law })),
    ...changed.map(({ after }) => ({ change: "changed", law: after })),
    ...removed.map((law) => ({ change: "removed", law })),
  ];
  return laws.map(({ change, law }) => ({
    step: "lock",
    rule: undefined,
    group: JSON.stringify([law.package, law.statement, law.limits ?? ""]),
    file: undefined,
    line: undefined,
    message: `${change} law ${law.id} (${law.package}) differs from ${lock.file}`,
  }));
}

function syncResults({ setup, steps }: SyncEvaluation, policy: CompiledPolicy): Results {
  const setupFindings = setup.findings.map((finding): SinceFinding => ({
    step: "setup",
    rule: finding.rule,
    group: finding.file,
    file: finding.file,
    line: undefined,
    message: finding.detail,
  }));
  const found = [
    ...setupFindings,
    ...stepFindings(steps, policy).map((finding) => fromNext(finding.step, finding)),
    ...lockFindings(steps.lock).map((finding) => fromNext("lock", finding)),
    ...lockChanges(steps.lock),
  ];
  return new Map(
    SYNC_CHECK_STEPS.map((step) => [
      step,
      { findings: found.filter((finding) => finding.step === step), incomplete: false },
    ]),
  );
}

function toolResult(
  step: CheckStep,
  exitCode: number,
  findings: ReadonlyArray<NextFinding>,
): StepResult {
  return {
    findings: findings.map((finding) => fromNext(step, finding)),
    incomplete: exitCode > 1 || findings.some(({ rule }) => NOT_RUN.has(rule)),
  };
}

function unreadable(step: CheckStep, message: string): StepResult {
  return {
    findings: [{ step, rule: undefined, group: ".", file: undefined, line: undefined, message }],
    incomplete: true,
  };
}

async function runTool(step: CheckStep, tree: Tree, tools: SinceTools): Promise<StepResult> {
  const { root, config, policy } = tree;
  if (step === "typecheck") {
    return toolResult(step, 0, typecheckFindings(await tools.checkTypes(root, config), policy));
  }
  if (step === "format") {
    const run = await tools.checkFormat(root);
    return toolResult(step, run.exitCode, formatFindings(run));
  }
  if (step === "lint") {
    const run = await tools.runLintReport(root);
    const report = decodeLint(run.report);
    if (Result.isFailure(report)) {
      return unreadable(step, report.failure);
    }
    const { findings } = lintFindings(report.success, root, policy);
    return toolResult(
      step,
      run.exitCode,
      run.exitCode !== 0 && findings.length === 0 ? [lintRunFinding(run.exitCode)] : findings,
    );
  }
  const run = await (step === "ownership"
    ? tools.runOwnershipReport(root)
    : tools.runOracleReport(root));
  const report = decodeOracle(run);
  return Result.isFailure(report)
    ? unreadable(step, report.failure)
    : toolResult(step, run.exitCode, oracleFindings(report.success, root, policy));
}

async function runTools(
  steps: ReadonlyArray<CheckStep>,
  tree: Tree,
  tools: SinceTools,
): Promise<Results> {
  return new Map(
    await Promise.all(steps.map(async (step) => [step, await runTool(step, tree, tools)] as const)),
  );
}

function treeFindings(
  root: string,
  results: Results,
  step: CheckStep,
  linked: ReadonlyArray<string> = [],
): TreeFindings {
  return {
    roots: [root, ...linked],
    findings: results.get(step)?.findings ?? [],
    textOf: (file) => readText(join(root, file)),
  };
}

type BaseResults = { readonly results: Results; readonly notices: ReadonlyArray<string> };

async function baseResults(
  check: SinceCheck,
  base: Baseline,
  failing: ReadonlyArray<CheckStep>,
): Promise<BaseResults> {
  const { commit, options, tools } = check;
  const sync = runFastCheck(base.root, {
    ...options,
    steps: failing,
    explicitOnly: undefined,
    allowAsyncSteps: true,
  });
  const { config, evaluated } = sync;
  if (config === undefined || evaluated === undefined) {
    return {
      results: new Map(),
      notices: [
        `the setup of ${commit.short} fails, so every finding counts as new: ${sync.stdout.split("\n", 1)[0]}`,
      ],
    };
  }
  const tree = treeOf(base.root, config);
  const enabled = enabledCheckSteps(config);
  const toolSteps = failing.filter((step) => !SYNC_CHECK_STEPS.includes(step) && enabled.has(step));
  const results = new Map([
    ...syncResults(evaluated, tree.policy),
    ...(await runTools(toolSteps, tree, tools)),
  ]);
  return {
    results,
    notices: [...results].flatMap(([step, { incomplete }]) =>
      incomplete
        ? [`${step} did not finish at ${commit.short}, so an inherited finding can count as new`]
        : [],
    ),
  };
}

function findingLines(
  label: "new" | "inherited",
  { file, line, rule, message }: SinceFinding,
): ReadonlyArray<string> {
  const [first = "", ...rest] = message.split("\n");
  const place =
    file === undefined || message.startsWith(`${file}(`)
      ? ""
      : ` ${line === undefined ? file : `${file}:${line}`}`;
  const name = rule === undefined ? "" : ` (${rule})`;
  const head = `${place}${name}`;
  return [
    `  [${label}]${head === "" ? "" : `${head}:`} ${first}`,
    ...(label === "new" ? rest.map((text) => `${DETAIL}${text.trim()}`) : []),
  ];
}

function warningLines({ lines }: StepSection): ReadonlyArray<string> {
  let open = false;
  return lines.filter((line) => {
    open = line.startsWith("!") || (open && line.startsWith("    "));
    return open;
  });
}

function stepLines(
  step: CheckStep,
  { fresh, inherited }: LabeledFindings,
  check: SinceCheck,
): ReadonlyArray<string> {
  const sections = check.evaluated.sections.filter((section) => section.step === step);
  const clean = sections.flatMap((section) =>
    section.failures === 0 ? section.lines : warningLines(section),
  );
  if (fresh.length + inherited.length === 0) {
    return sections.length > 0 ? clean : [`✓ ${step}: no findings`];
  }
  const { lock } = check.evaluated.steps;
  const rules = [...new Set(fresh.flatMap(({ rule }) => (rule === undefined ? [] : [rule])))];
  return [
    `${fresh.length === 0 ? "-" : "✗"} ${step}: ${fresh.length} new, ${inherited.length} inherited`,
    ...fresh.flatMap((finding) => findingLines("new", finding)),
    ...rules.flatMap((rule) =>
      check.explains(rule) ? [`  explain: starship explain ${rule}`] : [],
    ),
    ...inherited.flatMap((finding) => findingLines("inherited", finding)),
    ...(step === "lock" && lock?.status === "differs" ? [oracleLockDirective(lock.file)] : []),
    ...clean,
  ];
}

type Totals = { fresh: number; inherited: number; incomplete: Array<CheckStep> };

function verdict({ fresh, inherited, incomplete }: Totals, commit: Commit): string {
  const counts = `${fresh} new, ${inherited} inherited since ${commit.short}`;
  if (incomplete.length > 0) {
    return `✗ check: ${counts}; ${incomplete.join(", ")} did not finish (exit 2)`;
  }
  if (fresh > 0) {
    return `✗ check: ${counts} (exit 1)`;
  }
  return inherited === 0
    ? "✓ check: passed"
    : `✓ check: ${counts}. \`starship check\` without --since still fails on the inherited ones`;
}

export async function runCheckSince(check: SinceCheck): Promise<number> {
  const { commit, evaluated, io, root, runs, tools } = check;
  const tree = treeOf(root, check.config);
  const totals: Totals = { fresh: 0, inherited: 0, incomplete: [] };
  const realRoot = realpathSync(root);
  let base: Baseline | undefined;

  const print = (lines: ReadonlyArray<string>): void => {
    io.stdout(lines.map((line) => `${line}\n`).join(""));
  };

  const report = async (results: Results): Promise<string | undefined> => {
    const failing = CHECK_STEPS.filter((step) => (results.get(step)?.findings.length ?? 0) > 0);
    let baseline: BaseResults = { results: new Map(), notices: [] };
    if (failing.length > 0) {
      if (base === undefined) {
        const made = await checkoutBaseline(commit);
        if (Result.isFailure(made)) {
          return made.failure;
        }
        base = made.success;
        print(base.notice === undefined ? [] : [`! ${base.notice}`]);
      }
      baseline = await baseResults(check, base, failing);
    }
    const baseRoot = base?.root ?? root;
    print(baseline.notices.map((notice) => `! ${notice}`));
    for (const step of CHECK_STEPS.filter((candidate) => results.has(candidate))) {
      const labeled = labelFindings(
        treeFindings(root, results, step),
        treeFindings(baseRoot, baseline.results, step, [relative(baseRoot, realRoot), realRoot]),
      );
      totals.fresh += labeled.fresh.length;
      totals.inherited += labeled.inherited.length;
      if ((results.get(step) ?? NOTHING).incomplete) {
        totals.incomplete.push(step);
      }
      print(stepLines(step, labeled, check));
    }
    return undefined;
  };

  print([`Comparing with ${commit.short} ${commit.subject}`]);
  try {
    const wanted = STATIC_TOOL_STEPS.filter(runs);
    const blocked = wanted.filter(
      (step) => check.blocksLint && (step === "lint" || step === "ownership"),
    );
    const sync = syncResults(evaluated, tree.policy);
    const ran = new Set(evaluated.sections.map(({ step }) => step));
    const problem = await report(
      new Map([
        ...[...sync].filter(([step]) => ran.has(step)),
        ...(await runTools(
          wanted.filter((step) => !blocked.includes(step)),
          tree,
          tools,
        )),
      ]),
    );
    if (problem !== undefined) {
      io.stderr(`starship check: ${problem}\n`);
      return 2;
    }
    totals.incomplete.push(...blocked);
    print(blocked.map((step) => `- skipped ${step} (setup failed)`));
    if (runs("oracle")) {
      if ((totals.fresh > 0 || totals.incomplete.length > 0) && !check.keepGoing) {
        print(["- skipped oracle (an earlier step failed; pass --keep-going to run it anyway)"]);
      } else {
        const oracleProblem = await report(await runTools(["oracle"], tree, tools));
        if (oracleProblem !== undefined) {
          io.stderr(`starship check: ${oracleProblem}\n`);
          return 2;
        }
      }
    }
    print(["", verdict(totals, commit)]);
    return totals.incomplete.length > 0 ? 2 : totals.fresh > 0 ? 1 : 0;
  } finally {
    base?.dispose();
  }
}
