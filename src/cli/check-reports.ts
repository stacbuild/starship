import { Array, Function, Option, String } from "effect";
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
import { addedFiles } from "./added-files.ts";
import type { CheckStep } from "./check-args.ts";
import type { E2eReport } from "./e2e.ts";
import { checkE2e } from "./e2e.ts";
import { checkPlan, declaresOracle, oracleLockOf } from "./packs.ts";
import type { PackageScope } from "./package-scope.ts";
import { inDirs, scopeDirs } from "./package-scope.ts";
import type { DagVerdict } from "./sections.ts";
import type { CheckSetupOptions, SetupReport } from "./setup.ts";
import { checkSetup } from "./setup.ts";
import {
  CONTEXT_RULE,
  coversAdded,
  MARKDOWN_RULE,
  pathWaivers,
  TSCONFIG_EFFECT_RULE,
} from "./waiver-rules.ts";

type StepReportOptions = {
  readonly today: string;
  readonly runCommands?: boolean | undefined;
  readonly warnDue?: boolean | undefined;
  readonly since?: string | undefined;
  readonly packages?: PackageScope | undefined;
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

const CONTEXT_MAP = "CONTEXT-MAP.md";

const FILE_STEPS: ReadonlyArray<CheckStep> = ["tsconfig", "context", "prose", "deadcode", "e2e"];

const SUNSET_STEPS: ReadonlyArray<CheckStep> = [
  "ledgers",
  "dag",
  "tsconfig",
  "context",
  "deadcode",
];

function normalizeRepoPath(path: string): string {
  return String.replace(
    /\/+$/,
    "",
  )(String.replace(/^\.\//, "")(String.replaceAll("\\", "/")(path)));
}

function waives(entry: Sunset, finding: DagFinding): boolean {
  const edge = finding.edge;
  return (
    edge !== undefined &&
    Array.some(
      entry.waiveDagEdges ?? [],
      (waiver) =>
        normalizeRepoPath(waiver.manifest) === finding.file &&
        waiver.dependency === edge.to &&
        waiver.field === edge.field,
    )
  );
}

export const judgeDagFindings: {
  (sunsets: SunsetsReport): (findings: ReadonlyArray<DagFinding>) => ReadonlyArray<DagVerdict>;
  (findings: ReadonlyArray<DagFinding>, sunsets: SunsetsReport): ReadonlyArray<DagVerdict>;
} = Function.dual(
  2,
  (findings: ReadonlyArray<DagFinding>, sunsets: SunsetsReport): ReadonlyArray<DagVerdict> => {
    const active = new Set(Array.map(activeSunsets(sunsets), (entry) => entry.id));
    return Array.map(findings, (finding) => {
      const matching = Array.filter(sunsets.entries, (entry) => waives(entry, finding));
      const waiver = Option.getOrUndefined(
        Array.findFirst(matching, (entry) => active.has(entry.id)),
      );
      if (waiver !== undefined) {
        return { finding, level: "warn", sunset: waiver.id };
      }
      const blocked = matching[0];
      if (blocked === undefined) {
        return { finding, level: "fail" };
      }
      const reason = Option.getOrUndefined(
        Array.findFirst(
          sunsets.findings,
          (item) => item.id === blocked.id && item.level === "fail",
        ),
      );
      return {
        finding,
        level: "fail",
        inactive: { sunset: blocked.id, detail: reason?.detail ?? "not active" },
      };
    });
  },
);

function lintWaivers(sunsets: SunsetEvaluation | undefined): ReadonlyArray<DeadCodeWaiver> {
  return Array.flatMap(sunsets?.active ?? [], (entry) =>
    Array.map(entry.waiveLint ?? [], (waiver) => ({
      path: normalizeRepoPath(waiver.path),
      rule: waiver.rule,
      sunset: entry.id,
    })),
  );
}

export function lockWorkspaces(root: string): ReadonlyArray<LockWorkspace> {
  return Array.map(discoverWorkspaces(root).workspaces, ({ name, dir }) => ({ name, dir }));
}

export const checkLockOf: {
  (config: StarshipConfig): (root: string) => OracleLockCheck | undefined;
  (root: string, config: StarshipConfig): OracleLockCheck | undefined;
} = Function.dual(2, (root: string, config: StarshipConfig): OracleLockCheck | undefined => {
  const lock = oracleLockOf(config);
  return lock === undefined ? undefined : checkOracleLock(root, lockWorkspaces(root), lock);
});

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
  return new Set(Array.flatMap(gates, ([step, enabled]) => (enabled ? [step] : [])));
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

type InScope = (file: string) => boolean;

type WaiverCover = ReturnType<typeof coversAdded>;

function deadCodeReport(report: DeadCodeReport, covers: WaiverCover): DeadCodeReport {
  return {
    ...report,
    findings: Array.map(report.findings, (finding) => {
      const { sunset, ...rest } = finding;
      return sunset === undefined || covers(finding) ? finding : { ...rest, level: "fail" };
    }),
  };
}

function contextReport(
  report: ContextReport,
  covers: WaiverCover,
  inScope: InScope,
): ContextReport {
  return {
    checkedFiles: Array.filter(report.checkedFiles, inScope),
    findings: Array.flatMap(report.findings, (finding) => {
      const { sunset, ...rest } = finding;
      const { rule, file } = finding;
      if (!inScope(file) && !(rule === CONTEXT_RULE && file === CONTEXT_MAP)) {
        return [];
      }
      return sunset === undefined || rule !== MARKDOWN_RULE || covers({ rule, file })
        ? [finding]
        : [{ ...rest, level: "fail" }];
    }),
  };
}

function tsconfigReport(report: TsconfigReport, inScope: InScope): TsconfigReport {
  return {
    checked: Array.filter(report.checked, inScope),
    findings: Array.filter(report.findings, ({ file }) => inScope(file)),
  };
}

export const collectStepReports: {
  (
    config: StarshipConfig,
    steps: ReadonlySet<CheckStep>,
    options: StepReportOptions,
  ): (root: string) => StepReports;
  (
    root: string,
    config: StarshipConfig,
    steps: ReadonlySet<CheckStep>,
    options: StepReportOptions,
  ): StepReports;
} = Function.dual(
  4,
  (
    root: string,
    config: StarshipConfig,
    steps: ReadonlySet<CheckStep>,
    options: StepReportOptions,
  ): StepReports => {
    const plan = checkPlan(config);
    const enabled = enabledCheckSteps(config);
    const runs = (step: CheckStep): boolean => steps.has(step) && enabled.has(step);
    const sunsets =
      Array.some(SUNSET_STEPS, runs) && plan.sunsets !== undefined
        ? { file: plan.sunsets, report: checkSunsets(root, sunsetOptions(plan.sunsets, options)) }
        : undefined;
    const dag = runs("dag") || runs("context") ? checkDag(root, config) : undefined;
    const waivers = lintWaivers(sunsets?.report);
    const active = sunsets?.report.active ?? [];
    const added = addedFiles(root, options.since);
    const covers = coversAdded(waivers, added);
    const dirs = options.packages === undefined ? undefined : scopeDirs(root, options.packages);
    const inScope: InScope = (file) => dirs === undefined || inDirs(dirs, file);
    const files = Array.some(FILE_STEPS, runs) ? listRepoFiles(root) : [];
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
      tsconfig: runs("tsconfig")
        ? tsconfigReport(
            checkTsconfigs(root, config, {
              files,
              effectPluginWaivers: pathWaivers(root, active, TSCONFIG_EFFECT_RULE, added),
            }),
            inScope,
          )
        : undefined,
      context:
        runs("context") && plan.context !== undefined && dag !== undefined
          ? contextReport(
              checkContext(
                root,
                {
                  workspaces: Array.filter(
                    dag.policy?.workspaces ?? [],
                    ({ dir }) => dirs === undefined || dirs.includes(dir),
                  ),
                },
                {
                  ...plan.context,
                  files,
                  markdownWorkspaces: dag.policy?.workspaces,
                  markdownWaivers: Array.filter(waivers, ({ rule }) => rule === MARKDOWN_RULE),
                  workspaceWaivers: pathWaivers(root, active, CONTEXT_RULE, added),
                },
              ),
              covers,
              inScope,
            )
          : undefined,
      prose: runs("prose")
        ? checkProse(root, {
            exclude: plan.prose?.exclude,
            files: Array.filter(files, inScope),
          })
        : undefined,
      deadcode: runs("deadcode")
        ? deadCodeReport(checkDeadCode(root, config, { files, waivers, inScope }), covers)
        : undefined,
      e2e:
        runs("e2e") && plan.e2e !== undefined
          ? checkE2e(root, plan.e2e, compilePolicy(config, lockWorkspaces(root)), files)
          : undefined,
      lock: runs("lock") ? checkLockOf(root, config) : undefined,
    };
  },
);

export const collectCheckReports: {
  (options: CollectCheckOptions): (root: string) => CheckReports;
  (root: string, options: CollectCheckOptions): CheckReports;
} = Function.dual(2, (root: string, options: CollectCheckOptions): CheckReports => {
  const setup = checkSetup(root, options);
  const config = setup.config;
  if (config === undefined) {
    return { setup, enabled: undefined, notEnabled: undefined, steps: undefined };
  }
  const enabled = enabledCheckSteps(config);
  const notEnabled = Option.getOrUndefined(
    Array.findFirst(options.explicitOnly ?? [], (step) => !enabled.has(step)),
  );
  return {
    setup,
    enabled,
    notEnabled,
    steps:
      setup.blocksAll || notEnabled !== undefined
        ? undefined
        : collectStepReports(root, config, options.steps, options),
  };
});
