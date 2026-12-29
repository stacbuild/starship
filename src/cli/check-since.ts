import { realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { Array, Result, String } from "effect";
import type { StarshipConfig } from "../core/index.ts";
import type { OracleIo } from "../oracle/runner.ts";
import { oracleLockDirective } from "../oracle/lock.ts";
import type { Baseline, Commit } from "./baseline.ts";
import { checkoutBaseline } from "./baseline.ts";
import type { RunCheckOptions, StepSection, SyncEvaluation } from "./check.ts";
import { CHECK_STEPS, runFastCheck, SYNC_CHECK_STEPS } from "./check.ts";
import type { CheckStep } from "./check-args.ts";
import { enabledCheckSteps, lockWorkspaces } from "./check-reports.ts";
import { DETAILS_HINT, stepSummary, workspaceSummary } from "./finding-summary.ts";
import type { LabeledFindings, SinceFinding, TreeFindings } from "./since-findings.ts";
import { labelFindings } from "./since-findings.ts";
import type { Results, StepTools } from "./step-findings.ts";
import { runTools, STATIC_TOOL_STEPS, syncResults, treeOf } from "./step-findings.ts";
import { readText } from "../oracle/module-links.ts";

type SinceCheck = {
  readonly root: string;
  readonly commit: Commit;
  readonly config: StarshipConfig;
  readonly evaluated: SyncEvaluation;
  readonly blocksLint: boolean;
  readonly runs: (step: CheckStep) => boolean;
  readonly keepGoing: boolean;
  readonly options: RunCheckOptions;
  readonly tools: StepTools;
  readonly summary: boolean;
  readonly explains: (rule: string) => boolean;
  readonly io: OracleIo;
};

const DETAIL = "      ";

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
        `the setup of ${commit.short} fails, so every finding counts as new: ${String.split(sync.stdout, "\n")[0]}`,
      ],
    };
  }
  const tree = treeOf(base.root, config);
  const enabled = enabledCheckSteps(config);
  const toolSteps = Array.filter(
    failing,
    (step) => !SYNC_CHECK_STEPS.includes(step) && enabled.has(step),
  );
  const results = new Map([
    ...syncResults(evaluated, tree.policy),
    ...(await runTools(toolSteps, tree, tools)),
  ]);
  return {
    results,
    notices: Array.flatMap([...results], ([step, { incomplete }]) =>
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
  const [first = "", ...rest] = String.split(message, "\n");
  const place =
    file === undefined || String.startsWith(`${file}(`)(message)
      ? ""
      : ` ${line === undefined ? file : `${file}:${line}`}`;
  const name = rule === undefined ? "" : ` (${rule})`;
  const head = `${place}${name}`;
  return [
    `  [${label}]${head === "" ? "" : `${head}:`} ${first}`,
    ...(label === "new" ? Array.map(rest, (text) => `${DETAIL}${String.trim(text)}`) : []),
  ];
}

function warningLines({ lines }: StepSection): ReadonlyArray<string> {
  let open = false;
  return Array.filter(lines, (line) => {
    open = String.startsWith("!")(line) || (open && String.startsWith("    ")(line));
    return open;
  });
}

function stepLines(
  step: CheckStep,
  { fresh, inherited }: LabeledFindings,
  check: SinceCheck,
): ReadonlyArray<string> {
  const sections = Array.filter(check.evaluated.sections, (section) => section.step === step);
  const clean = Array.flatMap(sections, (section) =>
    section.failures === 0 ? section.lines : warningLines(section),
  );
  if (fresh.length + inherited.length === 0) {
    return sections.length > 0 ? clean : [`✓ ${step}: no findings`];
  }
  const { lock } = check.evaluated.steps;
  const rules = [
    ...new Set(Array.flatMap(fresh, ({ rule }) => (rule === undefined ? [] : [rule]))),
  ];
  return [
    `${fresh.length === 0 ? "-" : "✗"} ${step}: ${fresh.length} new, ${inherited.length} inherited`,
    ...Array.flatMap(fresh, (finding) => findingLines("new", finding)),
    ...Array.flatMap(rules, (rule) =>
      check.explains(rule) ? [`  explain: starship explain ${rule}`] : [],
    ),
    ...Array.flatMap(inherited, (finding) => findingLines("inherited", finding)),
    ...(step === "lock" && lock?.status === "differs" ? [oracleLockDirective(lock.file)] : []),
    ...clean,
  ];
}

type Totals = { fresh: number; inherited: number; incomplete: Array<CheckStep> };

function verdict({ fresh, inherited, incomplete }: Totals, commit: Commit): string {
  const counts = `${fresh} new, ${inherited} inherited since ${commit.short}`;
  if (incomplete.length > 0) {
    return `✗ check: ${counts}; ${Array.join(incomplete, ", ")} did not finish (exit 2)`;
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
  const reported: Array<LabeledFindings> = [];
  const realRoot = realpathSync(root);
  let base: Baseline | undefined;

  const print = (lines: ReadonlyArray<string>): void => {
    io.stdout(
      Array.join(
        Array.map(lines, (line) => `${line}\n`),
        "",
      ),
    );
  };

  const report = async (results: Results): Promise<string | undefined> => {
    const failing = Array.filter(
      CHECK_STEPS,
      (step) => (results.get(step)?.findings.length ?? 0) > 0,
    );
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
    print(Array.map(baseline.notices, (notice) => `! ${notice}`));
    for (const step of Array.filter(CHECK_STEPS, (candidate) => results.has(candidate))) {
      const labeled = labelFindings(
        treeFindings(root, results, step),
        treeFindings(baseRoot, baseline.results, step, [relative(baseRoot, realRoot), realRoot]),
      );
      totals.fresh += labeled.fresh.length;
      totals.inherited += labeled.inherited.length;
      if (results.get(step)?.incomplete === true) {
        totals.incomplete.push(step);
      }
      reported.push(labeled);
      print(
        check.summary
          ? stepSummary({
              step,
              ...labeled,
              warnings: [],
              exitCode: labeled.fresh.length > 0 ? 1 : 0,
              isCompared: true,
              sections: evaluated.sections,
              lock: evaluated.steps.lock,
            })
          : stepLines(step, labeled, check),
      );
    }
    return undefined;
  };

  print([`Comparing with ${commit.short} ${commit.subject}`]);
  try {
    const wanted = Array.filter(STATIC_TOOL_STEPS, runs);
    const blocked = Array.filter(
      wanted,
      (step) => check.blocksLint && (step === "lint" || step === "ownership"),
    );
    const sync = syncResults(evaluated, tree.policy);
    const ran = new Set(Array.map(evaluated.sections, ({ step }) => step));
    const problem = await report(
      new Map([
        ...Array.filter([...sync], ([step]) => ran.has(step)),
        ...(await runTools(
          Array.filter(wanted, (step) => !blocked.includes(step)),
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
    print(Array.map(blocked, (step) => `- skipped ${step} (setup failed)`));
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
    if (check.summary && totals.fresh + totals.inherited > 0) {
      print(["", ...workspaceSummary(reported, lockWorkspaces(root), true), "", DETAILS_HINT]);
    }
    print(["", verdict(totals, commit)]);
    return totals.incomplete.length > 0 ? 2 : totals.fresh > 0 ? 1 : 0;
  } finally {
    base?.dispose();
  }
}
