import type { ContextReport, ProseReport } from "../context/index.ts";
import { checkContext, checkProse } from "../context/index.ts";
import type { StarshipConfig } from "../core/index.ts";
import { compilePolicy } from "../core/index.ts";
import type { DagFinding, DagReport } from "../dag/index.ts";
import { checkDag, discoverWorkspaces, listRepoFiles } from "../dag/index.ts";
import type { DeadCodeReport, DeadCodeWaiver } from "../deadcode/index.ts";
import { checkDeadCode } from "../deadcode/index.ts";
import type { LockWorkspace, OracleLockCheck } from "../oracle/lock.ts";
import { checkOracleLock } from "../oracle/lock.ts";
import type { PapercutsReport } from "../papercut/index.ts";
import { checkPapercuts } from "../papercut/index.ts";
import type {
  CheckSunsetsOptions,
  Sunset,
  SunsetEvaluation,
  SunsetsReport,
} from "../sunset/index.ts";
import { activeSunsets, checkSunsets, DEFAULT_SUNSETS_FILE } from "../sunset/index.ts";
import type { TsconfigReport } from "../tsconfig/index.ts";
import { checkTsconfigs } from "../tsconfig/index.ts";
import type { CheckStep } from "./check-args.ts";
import type { E2eReport } from "./e2e.ts";
import { checkE2e } from "./e2e.ts";
import { checkPlan, declaresOracle, oracleLockOf } from "./packs.ts";
import type { DagVerdict } from "./sections.ts";
import type { CheckSetupOptions, SetupReport } from "./setup.ts";
import { checkSetup } from "./setup.ts";

type StepReportOptions = {
  readonly today: string;
  readonly runCommands?: boolean | undefined;
  readonly warnDue?: boolean | undefined;
};

type CollectCheckOptions = StepReportOptions &
  CheckSetupOptions & {
    readonly steps: ReadonlySet<CheckStep>;
    readonly explicitOnly?: ReadonlyArray<CheckStep> | undefined;
  };

type LedgerReports = {
  readonly sunsets: { readonly file: string; readonly report: SunsetEvaluation } | undefined;
  readonly papercuts: { readonly file: string; readonly report: PapercutsReport } | undefined;
};

export type StepReports = {
  readonly sunsetsFile: string;
  readonly ledgers: LedgerReports | undefined;
  readonly dag:
    { readonly report: DagReport; readonly verdicts: ReadonlyArray<DagVerdict> } | undefined;
  readonly tsconfig: TsconfigReport | undefined;
  readonly context: ContextReport | undefined;
  readonly prose: ProseReport | undefined;
  readonly deadcode: DeadCodeReport | undefined;
  readonly e2e: E2eReport | undefined;
  readonly lock: OracleLockCheck | undefined;
};

type CheckReports = {
  readonly setup: SetupReport;
  readonly enabled: ReadonlySet<CheckStep> | undefined;
  readonly notEnabled: CheckStep | undefined;
  readonly steps: StepReports | undefined;
};

export const NO_SUNSETS: SunsetsReport = { count: 0, entries: [], findings: [] };

const FILE_STEPS: ReadonlyArray<CheckStep> = ["tsconfig", "prose", "deadcode", "e2e"];

function normalizeRepoPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

function waives(entry: Sunset, finding: DagFinding): boolean {
  const edge = finding.edge;
  return (
    edge !== undefined &&
    (entry.waiveDagEdges ?? []).some(
      (waiver) =>
        normalizeRepoPath(waiver.manifest) === finding.file &&
        waiver.dependency === edge.to &&
        waiver.field === edge.field,
    )
  );
}

export function judgeDagFindings(
  findings: ReadonlyArray<DagFinding>,
  sunsets: SunsetsReport,
): ReadonlyArray<DagVerdict> {
  const active = new Set(activeSunsets(sunsets).map((entry) => entry.id));
  return findings.map((finding) => {
    const matching = sunsets.entries.filter((entry) => waives(entry, finding));
    const waiver = matching.find((entry) => active.has(entry.id));
    if (waiver !== undefined) {
      return { finding, level: "warn", sunset: waiver.id };
    }
    const blocked = matching[0];
    if (blocked === undefined) {
      return { finding, level: "fail" };
    }
    const reason = sunsets.findings.find((item) => item.id === blocked.id && item.level === "fail");
    return {
      finding,
      level: "fail",
      inactive: { sunset: blocked.id, detail: reason?.detail ?? "not active" },
    };
  });
}

function deadCodeWaivers(sunsets: SunsetEvaluation | undefined): ReadonlyArray<DeadCodeWaiver> {
  return (sunsets?.active ?? []).flatMap((entry) =>
    (entry.waiveLint ?? []).map((waiver) => ({
      path: normalizeRepoPath(waiver.path),
      rule: waiver.rule,
      sunset: entry.id,
    })),
  );
}

export function lockWorkspaces(root: string): ReadonlyArray<LockWorkspace> {
  return discoverWorkspaces(root).workspaces.map(({ name, dir }) => ({ name, dir }));
}

export function checkLockOf(root: string, config: StarshipConfig): OracleLockCheck | undefined {
  const lock = oracleLockOf(config);
  return lock === undefined ? undefined : checkOracleLock(root, lockWorkspaces(root), lock);
}

export function enabledCheckSteps(config: StarshipConfig): ReadonlySet<CheckStep> {
  const plan = checkPlan(config);
  const gates: ReadonlyArray<readonly [CheckStep, boolean]> = [
    ["setup", true],
    ["ledgers", plan.sunsets !== undefined || plan.papercuts !== undefined],
    ["dag", plan.boundaries],
    ["tsconfig", plan.tsconfig !== undefined],
    ["context", plan.context !== undefined],
    ["prose", plan.prose !== undefined],
    ["deadcode", plan.deadCode !== undefined],
    ["e2e", plan.e2e !== undefined],
    ["lock", oracleLockOf(config) !== undefined],
    ["typecheck", true],
    ["format", true],
    ["lint", true],
    ["ownership", declaresOracle(config)],
    ["oracle", declaresOracle(config)],
  ];
  return new Set(gates.flatMap(([step, enabled]) => (enabled ? [step] : [])));
}

type MutableSunsetsOptions = {
  today: string;
  file: string;
  runCommands?: boolean;
  warnDue?: boolean;
};

function sunsetOptions(file: string, options: StepReportOptions): CheckSunsetsOptions {
  const sunsetsOptions: MutableSunsetsOptions = { today: options.today, file };
  if (options.runCommands !== undefined) {
    sunsetsOptions.runCommands = options.runCommands;
  }
  if (options.warnDue !== undefined) {
    sunsetsOptions.warnDue = options.warnDue;
  }
  return sunsetsOptions;
}

export function collectStepReports(
  root: string,
  config: StarshipConfig,
  steps: ReadonlySet<CheckStep>,
  options: StepReportOptions,
): StepReports {
  const plan = checkPlan(config);
  const enabled = enabledCheckSteps(config);
  const runs = (step: CheckStep): boolean => steps.has(step) && enabled.has(step);
  const sunsets =
    (runs("ledgers") || runs("dag") || runs("deadcode")) && plan.sunsets !== undefined
      ? { file: plan.sunsets, report: checkSunsets(root, sunsetOptions(plan.sunsets, options)) }
      : undefined;
  const dag = runs("dag") || runs("context") ? checkDag(root, config) : undefined;
  const files = FILE_STEPS.some(runs) ? listRepoFiles(root) : [];
  return {
    sunsetsFile: sunsets?.file ?? DEFAULT_SUNSETS_FILE,
    ledgers: runs("ledgers")
      ? {
          sunsets,
          papercuts:
            plan.papercuts === undefined
              ? undefined
              : {
                  file: plan.papercuts,
                  report: checkPapercuts(root, { today: options.today, file: plan.papercuts }),
                },
        }
      : undefined,
    dag:
      runs("dag") && dag !== undefined
        ? { report: dag, verdicts: judgeDagFindings(dag.findings, sunsets?.report ?? NO_SUNSETS) }
        : undefined,
    tsconfig: runs("tsconfig") ? checkTsconfigs(root, config, { files }) : undefined,
    context:
      runs("context") && plan.context !== undefined && dag !== undefined
        ? checkContext(root, dag.policy ?? { workspaces: [] }, plan.context)
        : undefined,
    prose: runs("prose") ? checkProse(root, { exclude: plan.prose?.exclude, files }) : undefined,
    deadcode: runs("deadcode")
      ? checkDeadCode(root, config, { files, waivers: deadCodeWaivers(sunsets?.report) })
      : undefined,
    e2e:
      runs("e2e") && plan.e2e !== undefined
        ? checkE2e(root, plan.e2e, compilePolicy(config, lockWorkspaces(root)), files)
        : undefined,
    lock: runs("lock") ? checkLockOf(root, config) : undefined,
  };
}

export function collectCheckReports(root: string, options: CollectCheckOptions): CheckReports {
  const setup = checkSetup(root, options);
  const config = setup.config;
  if (config === undefined) {
    return { setup, enabled: undefined, notEnabled: undefined, steps: undefined };
  }
  const enabled = enabledCheckSteps(config);
  const notEnabled = (options.explicitOnly ?? []).find((step) => !enabled.has(step));
  return {
    setup,
    enabled,
    notEnabled,
    steps:
      setup.blocksAll || notEnabled !== undefined
        ? undefined
        : collectStepReports(root, config, options.steps, options),
  };
}
