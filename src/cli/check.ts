import type { ContextReport, ProseReport } from "../context/index.ts";
import { checkContext, checkProse } from "../context/index.ts";
import { formatCliFinding } from "../core/index.ts";
import type { DagFinding, DagFormat, DagReport } from "../dag/index.ts";
import {
  checkDag,
  discoverWorkspaces,
  formatDag,
  loadStarshipConfig,
  summarizeDag,
} from "../dag/index.ts";
import type { LockWorkspace, OracleLockOptions } from "../oracle/lock.ts";
import { checkOracleLock } from "../oracle/lock.ts";
import type { PapercutsReport } from "../papercut/index.ts";
import { checkPapercuts, DEFAULT_PAPERCUTS_FILE, triagePapercuts } from "../papercut/index.ts";
import type {
  CheckSunsetsOptions,
  Sunset,
  SunsetEvaluation,
  SunsetsReport,
} from "../sunset/index.ts";
import { activeSunsets, checkSunsets, DEFAULT_SUNSETS_FILE } from "../sunset/index.ts";
import { Result } from "effect";
import { checkPlan, oracleLockOf } from "./packs.ts";
import type { CliResult } from "./result.ts";

export type RunCheckOptions = {
  readonly today?: string;
  readonly runCommands?: boolean;
  readonly warnDue?: boolean;
};

export type RunDagOptions = {
  readonly today?: string;
  readonly runCommands?: boolean;
};

export type DagVerdict = {
  readonly finding: DagFinding;
  readonly level: "fail" | "warn";
  readonly sunset?: string;
  readonly inactive?: { readonly sunset: string; readonly detail: string };
};

type Section = {
  readonly lines: ReadonlyArray<string>;
  readonly failures: number;
};

const NO_SUNSETS: SunsetsReport = { count: 0, entries: [], findings: [] };

export function todayIsoDate(): string {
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

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}

function dagLines(verdicts: ReadonlyArray<DagVerdict>, sunsetsFile: string): ReadonlyArray<string> {
  return verdicts.flatMap((verdict) => {
    const { finding } = verdict;
    if (verdict.sunset !== undefined) {
      return [
        `! dag [${finding.file}] (${finding.rule}): ${finding.detail}`,
        `    sunset:  ${verdict.sunset} (${sunsetsFile})`,
      ];
    }
    return [
      `✗ dag ${indent(formatCliFinding(finding)).trimStart()}`,
      ...(verdict.inactive === undefined
        ? []
        : [
            `    sunset:  ${verdict.inactive.sunset} no longer waives this: ${verdict.inactive.detail}`,
          ]),
    ];
  });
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

function sunsetSection(file: string, sunsets: SunsetEvaluation): Section {
  if (sunsets.findings.length === 0) {
    return { lines: [`✓ ${file}: ${sunsets.count} active, none due`], failures: 0 };
  }
  return {
    lines: sunsets.findings.flatMap((finding) => [
      `${finding.level === "fail" ? "✗" : "!"} sunset [${finding.id}]: ${finding.detail}`,
      ...(finding.owner === undefined ? [] : [`    owner:   ${finding.owner}`]),
      ...(finding.reason === undefined ? [] : [`    reason:  ${finding.reason}`]),
      ...(finding.remove === undefined ? [] : [`    remove:  ${finding.remove}`]),
      ...(finding.handoff === undefined ? [] : [`    action:  ${finding.handoff}`]),
    ]),
    failures: sunsets.findings.filter((finding) => finding.level === "fail").length,
  };
}

function papercutSection(file: string, papercuts: PapercutsReport): Section {
  if (papercuts.findings.length === 0) {
    return { lines: [`✓ ${file}: ${papercuts.count} open, schema valid`], failures: 0 };
  }
  return {
    lines: papercuts.findings.flatMap((finding) => [
      `${finding.level === "fail" ? "✗" : "!"} papercut [${finding.id}]: ${finding.detail}`,
      ...(finding.fix === undefined ? [] : [`    fix:     ${finding.fix}`]),
    ]),
    failures: papercuts.findings.filter((finding) => finding.level === "fail").length,
  };
}

function dagSection(
  dag: DagReport,
  verdicts: ReadonlyArray<DagVerdict>,
  sunsetsFile: string,
): Section {
  const failures = verdicts.filter((verdict) => verdict.level === "fail").length;
  return {
    lines: [
      ...(failures === 0 ? [`✓ dag: ${summarizeDag(dag)}`] : []),
      ...dagLines(verdicts, sunsetsFile),
    ],
    failures,
  };
}

function contextSection(context: ContextReport): Section {
  if (context.findings.length === 0) {
    return { lines: [`✓ context: ${context.checkedFiles.length} file(s) valid`], failures: 0 };
  }
  return {
    lines: context.findings.flatMap((finding) => [
      `${finding.level === "fail" ? "✗" : "!"} context [${finding.file}]: ${finding.detail}`,
      ...(finding.fix === undefined ? [] : [`    fix:     ${finding.fix}`]),
    ]),
    failures: context.findings.filter((finding) => finding.level === "fail").length,
  };
}

function proseSection(prose: ProseReport): Section {
  if (prose.findings.length === 0) {
    return {
      lines: [
        `✓ prose: clean across ${prose.scannedFiles} file(s) (${prose.markdownFiles} markdown)`,
      ],
      failures: 0,
    };
  }
  return {
    lines: prose.findings.flatMap((finding) => [
      `✗ prose [${finding.file}:${finding.line}] (${finding.rule}): ${finding.detail}`,
      `    fix:     ${finding.fix}`,
    ]),
    failures: prose.findings.length,
  };
}

function lockSection(root: string, lock: OracleLockOptions): Section {
  const checked = checkOracleLock(root, lockWorkspaces(root), lock);
  return checked.status === "locked"
    ? { lines: [`✓ ${checked.file}: ${checked.count} law(s) locked`], failures: 0 }
    : { lines: [`✗ ${checked.message}`], failures: 1 };
}

export function runCheck(root: string, options: RunCheckOptions = {}): CliResult {
  const today = options.today ?? todayIsoDate();
  const config = Result.getOrUndefined(loadStarshipConfig(root));
  const plan = checkPlan(config);
  const sunsets =
    plan.sunsets === undefined
      ? undefined
      : {
          file: plan.sunsets,
          report: checkSunsets(root, sunsetOptions(plan.sunsets, today, options)),
        };
  const dag = checkDag(root, config);
  const lock = oracleLockOf(config);
  const sections: ReadonlyArray<Section> = [
    ...(sunsets === undefined ? [] : [sunsetSection(sunsets.file, sunsets.report)]),
    ...(plan.papercuts === undefined
      ? []
      : [papercutSection(plan.papercuts, checkPapercuts(root, { today, file: plan.papercuts }))]),
    dagSection(
      dag,
      judgeDagFindings(dag.findings, sunsets?.report ?? NO_SUNSETS),
      sunsets?.file ?? DEFAULT_SUNSETS_FILE,
    ),
    ...(plan.context === undefined
      ? []
      : [
          contextSection(checkContext(root, dag.policy ?? { workspaces: [] }, plan.context)),
          proseSection(checkProse(root)),
        ]),
    ...(lock === undefined ? [] : [lockSection(root, lock)]),
  ];
  const failures = sections.reduce((total, section) => total + section.failures, 0);
  return {
    exitCode: failures === 0 ? 0 : 1,
    stdout: `${sections.flatMap((section) => section.lines).join("\n")}\n`,
    stderr: "",
  };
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
        : `${dagLines(verdicts, file ?? DEFAULT_SUNSETS_FILE).join("\n")}\n`,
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
