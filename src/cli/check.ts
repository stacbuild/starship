import { Result } from "effect";
import { checkDag, formatDag, loadStarshipConfig } from "../dag/index.ts";
import type { DagFormat } from "../dag/index.ts";
import type { OracleLockCheck } from "../oracle/lock.ts";
import { checkPapercuts, DEFAULT_PAPERCUTS_FILE, triagePapercuts } from "../papercut/index.ts";
import { checkSunsets, DEFAULT_SUNSETS_FILE } from "../sunset/index.ts";
import type { StarshipConfig } from "../core/index.ts";
import type { CheckStep } from "./check-args.ts";
import { FAST_CHECK_STEPS } from "./check-args.ts";
import type { StepReports } from "./check-reports.ts";
import { collectCheckReports, judgeDagFindings, NO_SUNSETS } from "./check-reports.ts";
import { e2eSection } from "./e2e.ts";
import { checkPlan } from "./packs.ts";
import type { CliResult } from "./result.ts";
import type { Section } from "./sections.ts";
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

export { CHECK_STEPS, FAST_CHECK_STEPS, parseCheckArgs, shouldWarnDue } from "./check-args.ts";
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
  readonly checkOracle?: boolean | undefined;
  readonly checkSkills?: boolean | undefined;
  readonly bunVersion?: string | undefined;
  readonly peerInstalled?: ((name: string) => boolean) | undefined;
};

type RunDagOptions = {
  readonly today?: string;
  readonly runCommands?: boolean;
};

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function lockSection(checked: OracleLockCheck): Section {
  return checked.status === "locked"
    ? { lines: [`✓ ${checked.file}: ${checked.count} law(s) locked`], failures: 0 }
    : { lines: [`✗ ${checked.message}`], failures: 1 };
}

function sectionOf<A>(
  report: A | undefined,
  render: (report: A) => Section,
): ReadonlyArray<Section> {
  return report === undefined ? [] : [render(report)];
}

function stepSections(steps: StepReports): ReadonlyArray<Section> {
  return [
    ...sectionOf(steps.ledgers?.sunsets, ({ file, report }) => sunsetSection(file, report)),
    ...sectionOf(steps.ledgers?.papercuts, ({ file, report }) => papercutSection(file, report)),
    ...sectionOf(steps.dag, ({ report, verdicts }) =>
      dagSection(report, verdicts, steps.sunsetsFile),
    ),
    ...sectionOf(steps.tsconfig, tsconfigSection),
    ...sectionOf(steps.context, contextSection),
    ...sectionOf(steps.prose, proseSection),
    ...sectionOf(steps.deadcode, (report) => deadCodeSection(report, steps.sunsetsFile)),
    ...sectionOf(steps.e2e, e2eSection),
    ...sectionOf(steps.lock, lockSection),
  ];
}

export type FastCheckResult = CliResult & {
  readonly config: StarshipConfig | undefined;
  readonly blocksAll: boolean;
  readonly blocksLint: boolean;
  readonly blocksOracle: boolean;
};

export function runFastCheck(root: string, options: RunCheckOptions = {}): FastCheckResult {
  const requested = options.steps ?? FAST_CHECK_STEPS;
  const asyncRequested = requested.filter((step) => step === "lint" || step === "oracle");
  if (options.allowAsyncSteps !== true && asyncRequested.length > 0) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: `starship check: synchronous runCheck cannot run async step(s) ${asyncRequested.join(", ")}; call runCheckCommand instead\n`,
      config: undefined,
      blocksAll: false,
      blocksLint: false,
      blocksOracle: false,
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
    checkOracle: options.checkOracle ?? wants.has("oracle"),
    checkSkills: options.checkSkills,
    bunVersion: options.bunVersion,
    peerInstalled: options.peerInstalled,
  });

  if (notEnabled !== undefined && !setup.blocksAll) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: `starship check: step "${notEnabled}" is not enabled by starship.config.ts\n`,
      config: setup.config,
      blocksAll: false,
      blocksLint: setup.blocksLint,
      blocksOracle: setup.blocksOracle,
    };
  }

  if (steps === undefined) {
    const skipped = requested.filter(
      (step) => step !== "setup" && (enabled === undefined || enabled.has(step)),
    );
    const lines = [
      ...setupLines(setup.findings),
      ...(skipped.length === 0 ? [] : [`- skipped ${skipped.join(", ")} (setup failed)`]),
    ];
    return {
      exitCode: 2,
      stdout: `${lines.join("\n")}\n`,
      stderr: "",
      config: setup.config,
      blocksAll: true,
      blocksLint: true,
      blocksOracle: true,
    };
  }

  const sections = [setupSection(setup), ...stepSections(steps)];
  const failures = sections.reduce((total, section) => total + section.failures, 0);
  const exitCode = setup.blocksLint || setup.blocksOracle ? 2 : failures === 0 ? 0 : 1;
  return {
    exitCode,
    stdout: `${sections.flatMap((section) => section.lines).join("\n")}\n`,
    stderr: "",
    config: setup.config,
    blocksAll: false,
    blocksLint: setup.blocksLint,
    blocksOracle: setup.blocksOracle,
  };
}

export function runCheck(root: string, options: RunCheckOptions = {}): CliResult {
  const { exitCode, stdout, stderr } = runFastCheck(root, options);
  return { exitCode, stdout, stderr };
}

export function runDag(root: string, format: DagFormat, options: RunDagOptions = {}): CliResult {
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
  const failing = verdicts.filter((verdict) => verdict.level === "fail").length;
  return {
    exitCode: failing === 0 ? 0 : 1,
    stdout: formatDag(report, format),
    stderr:
      verdicts.length === 0
        ? ""
        : `${dagLines(verdicts, file ?? DEFAULT_SUNSETS_FILE, report.policy).join("\n")}\n`,
  };
}

export function runPapercutTriage(root: string, today: string = todayIsoDate()): CliResult {
  const config = Result.getOrUndefined(loadStarshipConfig(root));
  const file = checkPlan(config).papercuts ?? DEFAULT_PAPERCUTS_FILE;
  const report = checkPapercuts(root, { today, file });
  const schemaFailures = report.findings.filter((finding) => finding.level === "fail");
  if (schemaFailures.length > 0) {
    const lines = schemaFailures.map((finding) => `✗ ${finding.id}: ${finding.detail}`);
    return { exitCode: 1, stdout: "", stderr: `${lines.join("\n")}\n` };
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

  return { exitCode: 0, stdout: `${lines.join("\n")}\n`, stderr: "" };
}
