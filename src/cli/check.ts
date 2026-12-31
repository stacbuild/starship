import { Array, Function, Predicate, Result, String } from "effect";
import { checkDag, formatDag, loadStarshipConfig } from "../dag/index.ts";
import type { DagFormat } from "../dag/index.ts";
import type { OracleLockCheck } from "../oracle/lock.ts";
import { BODY_DRIFT_ACTION, BODY_DRIFT_CHANGE } from "../oracle/lock.ts";
import { checkPapercuts, DEFAULT_PAPERCUTS_FILE, triagePapercuts } from "../papercut/index.ts";
import { checkSunsets, DEFAULT_SUNSETS_FILE } from "../sunset/index.ts";
import type { StarshipConfig } from "../core/index.ts";
import type { CheckStep } from "./check-args.ts";
import { SYNC_CHECK_STEPS } from "./check-args.ts";
import type { StepReports } from "./check-reports.ts";
import { collectCheckReports, judgeDagFindings, NO_SUNSETS } from "./check-reports.ts";
import { e2eSection } from "./e2e.ts";
import { COHERENCE_AUDIT } from "./objective-text.ts";
import { checkPlan } from "./packs.ts";
import type { PackageScope } from "./package-scope.ts";
import type { CliResult } from "./result.ts";
import type { Section } from "./sections.ts";
import type { SetupReport } from "./setup.ts";
import {
  contextSection,
  dagLines,
  dagSection,
  deadCodeSection,
  papercutSection,
  proseSection,
  setupLines,
  setupSection,
  sunsetSection,
  tsconfigSection,
} from "./sections.ts";

export {
  CHECK_STEPS,
  FAST_CHECK_STEPS,
  parseCheckArgs,
  shouldWarnDue,
  SYNC_CHECK_STEPS,
} from "./check-args.ts";
export type { CheckStep, ParsedCheckArgs } from "./check-args.ts";
export { enabledCheckSteps, judgeDagFindings, lockWorkspaces } from "./check-reports.ts";
export type { DagVerdict } from "./sections.ts";

export type RunCheckOptions = {
  readonly today?: string | undefined;
  readonly runCommands?: boolean | undefined;
  readonly warnDue?: boolean | undefined;
  readonly steps?: ReadonlyArray<CheckStep> | undefined;
  readonly explicitOnly?: ReadonlyArray<CheckStep> | undefined;
  readonly allowAsyncSteps?: boolean | undefined;
  readonly checkLint?: boolean | undefined;
  readonly checkSkills?: boolean | undefined;
  readonly bunVersion?: string | undefined;
  readonly since?: string | undefined;
  readonly packages?: PackageScope | undefined;
};

type RunDagOptions = {
  readonly today?: string;
  readonly runCommands?: boolean;
};

export function todayIsoDate(): string {
  return String.slice(0, 10)(new Date().toISOString());
}

function bodyDriftLines(checked: OracleLockCheck): ReadonlyArray<string> {
  const drifted = checked.status === "invalid" ? [] : checked.bodyDrift;
  return drifted.length === 0
    ? []
    : [
        ...Array.map(
          drifted,
          (law) => `! lock [${law.file}:${law.line}]: law ${law.id}: ${BODY_DRIFT_CHANGE}`,
        ),
        `    action:  ${BODY_DRIFT_ACTION}`,
      ];
}

function lockSection(checked: OracleLockCheck): Section {
  const drift = bodyDriftLines(checked);
  const audit =
    checked.status === "differs" ? Array.map(COHERENCE_AUDIT, (line) => `    ${line}`) : [];
  return checked.status === "locked"
    ? { lines: [`✓ ${checked.file}: ${checked.count} law(s) locked`, ...drift], failures: 0 }
    : { lines: [`✗ ${checked.message}`, ...audit, ...drift], failures: 1 };
}

export type StepSection = Section & { readonly step: CheckStep };

function sectionOf<A>(
  step: CheckStep,
  report: A | undefined,
  render: (report: A) => Section,
): ReadonlyArray<StepSection> {
  return report === undefined ? [] : [{ step, ...render(report) }];
}

function stepSections(steps: StepReports): ReadonlyArray<StepSection> {
  return [
    ...sectionOf("ledgers", steps.ledgers?.sunsets, ({ file, report }) =>
      sunsetSection(file, report),
    ),
    ...sectionOf("ledgers", steps.ledgers?.papercuts, ({ file, report }) =>
      papercutSection(file, report),
    ),
    ...sectionOf("dag", steps.dag, ({ report, verdicts }) =>
      dagSection(report, verdicts, steps.sunsetsFile),
    ),
    ...sectionOf("tsconfig", steps.tsconfig, (report) =>
      tsconfigSection(report, steps.sunsetsFile),
    ),
    ...sectionOf("context", steps.context, (report) => contextSection(report, steps.sunsetsFile)),
    ...sectionOf("prose", steps.prose, proseSection),
    ...sectionOf("deadcode", steps.deadcode, (report) =>
      deadCodeSection(report, steps.sunsetsFile),
    ),
    ...sectionOf("e2e", steps.e2e, e2eSection),
    ...sectionOf("lock", steps.lock, lockSection),
  ];
}

export type FastCheckResult = CliResult & {
  readonly config: StarshipConfig | undefined;
  readonly blocksAll: boolean;
  readonly blocksLint: boolean;
  readonly failedSteps: ReadonlyArray<CheckStep>;
  readonly evaluated?: SyncEvaluation;
  readonly blocked?: BlockedSetup;
};

type BlockedSetup = Pick<SyncEvaluation, "setup" | "sections">;

export type SyncEvaluation = {
  readonly setup: SetupReport;
  readonly steps: StepReports;
  readonly sections: ReadonlyArray<StepSection>;
};

export const runFastCheck: {
  (options?: RunCheckOptions): (root: string) => FastCheckResult;
  (root: string, options?: RunCheckOptions): FastCheckResult;
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  (root: string, options: RunCheckOptions = {}): FastCheckResult => {
    const requested = options.steps ?? SYNC_CHECK_STEPS;
    const asyncRequested = Array.filter(requested, (step) => !SYNC_CHECK_STEPS.includes(step));
    if (options.allowAsyncSteps !== true && asyncRequested.length > 0) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: `starship check: synchronous runCheck cannot run async step(s) ${Array.join(asyncRequested, ", ")}; call runCheckCommand instead\n`,
        config: undefined,
        blocksAll: false,
        blocksLint: false,
        failedSteps: [],
      };
    }
    const wants = new Set<CheckStep>(["setup", ...requested]);
    const { setup, enabled, notEnabled, steps } = collectCheckReports(root, {
      today: options.today ?? todayIsoDate(),
      runCommands: options.runCommands,
      warnDue: options.warnDue,
      steps: wants,
      explicitOnly: options.explicitOnly,
      checkLint: options.checkLint ?? wants.has("lint"),
      checkSkills: options.checkSkills,
      bunVersion: options.bunVersion,
      since: options.since,
      packages: options.packages,
    });

    if (notEnabled !== undefined && !setup.blocksAll) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: `starship check: step "${notEnabled}" is not enabled by starship.config.ts\n`,
        config: setup.config,
        blocksAll: false,
        blocksLint: setup.blocksLint,
        failedSteps: [],
      };
    }

    if (steps === undefined) {
      const skipped = Array.filter(
        requested,
        (step) => step !== "setup" && (enabled === undefined || enabled.has(step)),
      );
      const section: StepSection = {
        step: "setup",
        lines: [
          ...setupLines(setup.findings),
          ...(skipped.length === 0
            ? []
            : [`- skipped ${Array.join(skipped, ", ")} (setup failed)`]),
        ],
        failures: setup.findings.length,
      };
      return {
        exitCode: 2,
        stdout: `${Array.join(section.lines, "\n")}\n`,
        stderr: "",
        config: setup.config,
        blocksAll: true,
        blocksLint: true,
        failedSteps: ["setup"],
        blocked: { setup, sections: [section] },
      };
    }

    const sections: ReadonlyArray<StepSection> = [
      { step: "setup", ...setupSection(setup) },
      ...stepSections(steps),
    ];
    const failures = Array.reduce(sections, 0, (total, section) => total + section.failures);
    const exitCode = setup.blocksLint ? 2 : failures === 0 ? 0 : 1;
    return {
      exitCode,
      stdout: `${Array.join(
        Array.flatMap(sections, (section) => section.lines),
        "\n",
      )}\n`,
      stderr: "",
      config: setup.config,
      blocksAll: false,
      blocksLint: setup.blocksLint,
      failedSteps: [
        ...new Set(
          Array.flatMap(sections, ({ step, failures: count }) => (count > 0 ? [step] : [])),
        ),
      ],
      evaluated: { setup, steps, sections },
    };
  },
);

export const runCheck: {
  (options?: RunCheckOptions): (root: string) => CliResult;
  (root: string, options?: RunCheckOptions): CliResult;
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  (root: string, options: RunCheckOptions = {}): CliResult => {
    const { exitCode, stdout, stderr } = runFastCheck(root, options);
    return { exitCode, stdout, stderr };
  },
);

export const runDag: {
  (format: DagFormat, options?: RunDagOptions): (root: string) => CliResult;
  (root: string, format: DagFormat, options?: RunDagOptions): CliResult;
} = Function.dual(
  (args) => args.length >= 2 && Predicate.isString(args[1]),
  (root: string, format: DagFormat, options: RunDagOptions = {}): CliResult => {
    const config = Result.getOrUndefined(loadStarshipConfig(root));
    const report = checkDag(root, config);
    const file = checkPlan(config).sunsets;
    const sunsets =
      file === undefined
        ? NO_SUNSETS
        : checkSunsets(root, {
            today: options.today ?? todayIsoDate(),
            file,
            runCommands: options.runCommands ?? true,
          });
    const verdicts = judgeDagFindings(report.findings, sunsets);
    const failing = Array.filter(verdicts, (verdict) => verdict.level === "fail").length;
    return {
      exitCode: failing === 0 ? 0 : 1,
      stdout: formatDag(report, format),
      stderr:
        verdicts.length === 0
          ? ""
          : `${Array.join(dagLines(verdicts, file ?? DEFAULT_SUNSETS_FILE, report.policy), "\n")}\n`,
    };
  },
);

export const runPapercutTriage: {
  (root: string, today?: string): CliResult;
  (today?: string): (root: string) => CliResult;
} = Function.dual(
  (args) => args.length >= 1,
  (root: string, today: string = todayIsoDate()): CliResult => {
    const config = Result.getOrUndefined(loadStarshipConfig(root));
    const file = checkPlan(config).papercuts ?? DEFAULT_PAPERCUTS_FILE;
    const report = checkPapercuts(root, { today, file });
    const schemaFailures = Array.filter(report.findings, (finding) => finding.level === "fail");
    if (schemaFailures.length > 0) {
      const lines = Array.map(schemaFailures, (finding) => `✗ ${finding.id}: ${finding.detail}`);
      return { exitCode: 1, stdout: "", stderr: `${Array.join(lines, "\n")}\n` };
    }

    if (report.entries.length === 0) {
      return { exitCode: 0, stdout: "No open papercuts.\n", stderr: "" };
    }

    const groups = triagePapercuts(report.entries);
    const lines: Array<string> = [`Open papercuts (${report.entries.length}):`];
    for (const group of groups) {
      lines.push(`\n[${group.area}] (${group.entries.length})`);
      for (const entry of group.entries) {
        lines.push(
          `  - ${entry.id} (${entry.date}) @ ${entry.where}`,
          `    hit: ${entry.hit}`,
          `    fix: ${entry.suggested_fix}`,
        );
      }
    }

    return { exitCode: 0, stdout: `${Array.join(lines, "\n")}\n`, stderr: "" };
  },
);
