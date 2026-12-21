import { checkContext, checkProse } from "../context/index.ts";
import type { StarshipConfig } from "../core/index.ts";
import { compilePolicy } from "../core/index.ts";
import type { DagFinding, DagFormat } from "../dag/index.ts";
import {
  checkDag,
  discoverWorkspaces,
  formatDag,
  listRepoFiles,
  loadStarshipConfig,
} from "../dag/index.ts";
import type { DeadCodeWaiver } from "../deadcode/index.ts";
import { checkDeadCode } from "../deadcode/index.ts";
import type { LockWorkspace, OracleLockOptions } from "../oracle/lock.ts";
import { checkOracleLock } from "../oracle/lock.ts";
import { checkPapercuts, DEFAULT_PAPERCUTS_FILE, triagePapercuts } from "../papercut/index.ts";
import type {
  CheckSunsetsOptions,
  Sunset,
  SunsetEvaluation,
  SunsetsReport,
} from "../sunset/index.ts";
import { activeSunsets, checkSunsets, DEFAULT_SUNSETS_FILE } from "../sunset/index.ts";
import { checkTsconfigs } from "../tsconfig/index.ts";
import { Result } from "effect";
import type { CheckStep } from "./check-args.ts";
import { FAST_CHECK_STEPS } from "./check-args.ts";
import { checkE2e, e2eSection } from "./e2e.ts";
import { checkPlan, declaresOracle, oracleLockOf } from "./packs.ts";
import type { CliResult } from "./result.ts";
import type { DagVerdict, Section } from "./sections.ts";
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
import { checkSetup } from "./setup.ts";

export { CHECK_STEPS, FAST_CHECK_STEPS, parseCheckArgs, shouldWarnDue } from "./check-args.ts";
export type { CheckStep, ParsedCheckArgs } from "./check-args.ts";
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

const NO_SUNSETS: SunsetsReport = { count: 0, entries: [], findings: [] };

const FILE_STEPS: ReadonlyArray<CheckStep> = ["tsconfig", "prose", "deadcode", "e2e"];

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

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

type MutableSunsetsOptions = {
  today: string;
  file: string;
  runCommands?: boolean;
  warnDue?: boolean;
};

function sunsetOptions(file: string, today: string, options: RunCheckOptions): CheckSunsetsOptions {
  const sunsetsOptions: MutableSunsetsOptions = { today, file };
  if (options.runCommands !== undefined) {
    sunsetsOptions.runCommands = options.runCommands;
  }
  if (options.warnDue !== undefined) {
    sunsetsOptions.warnDue = options.warnDue;
  }
  return sunsetsOptions;
}

function lockSection(root: string, lock: OracleLockOptions): Section {
  const checked = checkOracleLock(root, lockWorkspaces(root), lock);
  return checked.status === "locked"
    ? { lines: [`✓ ${checked.file}: ${checked.count} law(s) locked`], failures: 0 }
    : { lines: [`✗ ${checked.message}`], failures: 1 };
}

export function enabledCheckSteps(config: StarshipConfig): ReadonlySet<CheckStep> {
  const plan = checkPlan(config);
  const steps = new Set<CheckStep>(["setup", "lint"]);
  const gates: ReadonlyArray<readonly [CheckStep, boolean]> = [
    ["ledgers", plan.sunsets !== undefined || plan.papercuts !== undefined],
    ["dag", plan.boundaries],
    ["tsconfig", plan.tsconfig !== undefined],
    ["context", plan.context !== undefined],
    ["prose", plan.prose !== undefined],
    ["deadcode", plan.deadCode !== undefined],
    ["e2e", plan.e2e !== undefined],
    ["lock", oracleLockOf(config) !== undefined],
    ["oracle", declaresOracle(config)],
  ];
  for (const [step, enabled] of gates) {
    if (enabled) {
      steps.add(step);
    }
  }
  return steps;
}

export type FastCheckResult = CliResult & {
  readonly config: StarshipConfig | undefined;
  readonly blocksAll: boolean;
  readonly blocksLint: boolean;
  readonly blocksOracle: boolean;
};

export function runFastCheck(root: string, options: RunCheckOptions = {}): FastCheckResult {
  const today = options.today ?? todayIsoDate();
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
  const setup = checkSetup(root, {
    checkLint: options.checkLint ?? wants.has("lint"),
    checkOracle: options.checkOracle ?? wants.has("oracle"),
    checkSkills: options.checkSkills,
    bunVersion: options.bunVersion,
    peerInstalled: options.peerInstalled,
  });

  if (setup.blocksAll || setup.config === undefined) {
    const enabled = setup.config === undefined ? undefined : enabledCheckSteps(setup.config);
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

  const config = setup.config;
  const enabled = enabledCheckSteps(config);
  for (const step of options.explicitOnly ?? []) {
    if (!enabled.has(step)) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: `starship check: step "${step}" is not enabled by starship.config.ts\n`,
        config,
        blocksAll: false,
        blocksLint: setup.blocksLint,
        blocksOracle: setup.blocksOracle,
      };
    }
  }

  const plan = checkPlan(config);
  const runs = (step: CheckStep): boolean => wants.has(step) && enabled.has(step);
  const needSunsets = wants.has("ledgers") || wants.has("dag") || runs("deadcode");
  const sunsets =
    needSunsets && plan.sunsets !== undefined
      ? {
          file: plan.sunsets,
          report: checkSunsets(root, sunsetOptions(plan.sunsets, today, options)),
        }
      : undefined;
  const sunsetsFile = sunsets?.file ?? DEFAULT_SUNSETS_FILE;
  const dag = runs("dag") || runs("context") ? checkDag(root, config) : undefined;
  const files = FILE_STEPS.some(runs) ? listRepoFiles(root) : [];
  const lock = runs("lock") ? oracleLockOf(config) : undefined;

  const sections: ReadonlyArray<Section> = [
    setupSection(setup),
    ...(runs("ledgers") && sunsets !== undefined
      ? [sunsetSection(sunsets.file, sunsets.report)]
      : []),
    ...(runs("ledgers") && plan.papercuts !== undefined
      ? [papercutSection(plan.papercuts, checkPapercuts(root, { today, file: plan.papercuts }))]
      : []),
    ...(runs("dag") && dag !== undefined
      ? [
          dagSection(
            dag,
            judgeDagFindings(dag.findings, sunsets?.report ?? NO_SUNSETS),
            sunsetsFile,
          ),
        ]
      : []),
    ...(runs("tsconfig") ? [tsconfigSection(checkTsconfigs(root, config, { files }))] : []),
    ...(runs("context") && plan.context !== undefined && dag !== undefined
      ? [contextSection(checkContext(root, dag.policy ?? { workspaces: [] }, plan.context))]
      : []),
    ...(runs("prose")
      ? [proseSection(checkProse(root, { exclude: plan.prose?.exclude, files }))]
      : []),
    ...(runs("deadcode")
      ? [
          deadCodeSection(
            checkDeadCode(root, config, { files, waivers: deadCodeWaivers(sunsets?.report) }),
            sunsetsFile,
          ),
        ]
      : []),
    ...(runs("e2e") && plan.e2e !== undefined
      ? [e2eSection(checkE2e(root, plan.e2e, compilePolicy(config, lockWorkspaces(root)), files))]
      : []),
    ...(lock === undefined ? [] : [lockSection(root, lock)]),
  ];

  const failures = sections.reduce((total, section) => total + section.failures, 0);
  const exitCode = setup.blocksLint || setup.blocksOracle ? 2 : failures === 0 ? 0 : 1;
  return {
    exitCode,
    stdout: `${sections.flatMap((section) => section.lines).join("\n")}\n`,
    stderr: "",
    config,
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
