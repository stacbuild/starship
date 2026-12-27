import type { ContextReport, ProseReport } from "../context/index.ts";
import type { CompiledPolicy, PolicyFinding } from "../core/index.ts";
import { formatCliFinding } from "../core/index.ts";
import type { DagFinding, DagReport } from "../dag/index.ts";
import { summarizeDag } from "../dag/index.ts";
import type { DeadCodeReport } from "../deadcode/index.ts";
import { withKindMove } from "../lint/index.ts";
import type { PapercutsReport } from "../papercut/index.ts";
import type { SunsetEvaluation } from "../sunset/index.ts";
import type { TsconfigReport } from "../tsconfig/index.ts";
import type { SetupFinding, SetupReport } from "./setup.ts";

export type Section = {
  readonly lines: ReadonlyArray<string>;
  readonly failures: number;
};

export type DagVerdict = {
  readonly finding: DagFinding;
  readonly level: "fail" | "warn";
  readonly sunset?: string;
  readonly inactive?: { readonly sunset: string; readonly detail: string };
};

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}

function failureLine(step: string, finding: PolicyFinding): string {
  return `✗ ${step} ${indent(formatCliFinding(finding)).trimStart()}`;
}

export function setupLines(findings: ReadonlyArray<SetupFinding>): ReadonlyArray<string> {
  return findings.map((finding) => failureLine("setup", finding));
}

export function setupSection(report: SetupReport): Section {
  if (report.findings.length === 0) {
    return { lines: ["✓ setup: valid"], failures: 0 };
  }
  return {
    lines: setupLines(report.findings),
    failures: report.findings.length,
  };
}

function withEdgeMove(finding: DagFinding, policy: CompiledPolicy | undefined): DagFinding {
  const { edge } = finding;
  const workspaces = policy?.workspaces ?? [];
  const from = workspaces.find((workspace) => workspace.name === edge?.from);
  const to = workspaces.find((workspace) => workspace.name === edge?.to);
  return from === undefined || to === undefined
    ? finding
    : { ...finding, meta: withKindMove(finding.meta, { from, to }) };
}

export function dagLines(
  verdicts: ReadonlyArray<DagVerdict>,
  sunsetsFile: string,
  policy?: CompiledPolicy,
): ReadonlyArray<string> {
  return verdicts.flatMap((verdict) => {
    const { finding } = verdict;
    if (verdict.sunset !== undefined) {
      return [
        `! dag [${finding.file}] (${finding.rule}): ${finding.detail}`,
        `    sunset:  ${verdict.sunset} (${sunsetsFile})`,
      ];
    }
    return [
      failureLine("dag", withEdgeMove(finding, policy)),
      ...(verdict.inactive === undefined
        ? []
        : [
            `    sunset:  ${verdict.inactive.sunset} no longer waives this: ${verdict.inactive.detail}`,
          ]),
    ];
  });
}

export function sunsetSection(file: string, sunsets: SunsetEvaluation): Section {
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

export function papercutSection(file: string, papercuts: PapercutsReport): Section {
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

export function dagSection(
  dag: DagReport,
  verdicts: ReadonlyArray<DagVerdict>,
  sunsetsFile: string,
): Section {
  const failures = verdicts.filter((verdict) => verdict.level === "fail").length;
  return {
    lines: [
      ...(failures === 0 ? [`✓ dag: ${summarizeDag(dag)}`] : []),
      ...dagLines(verdicts, sunsetsFile, dag.policy),
    ],
    failures,
  };
}

export function tsconfigSection(report: TsconfigReport): Section {
  if (report.findings.length === 0) {
    return {
      lines: [`✓ tsconfig: ${report.checked.length} file(s) meet the floor`],
      failures: 0,
    };
  }
  return {
    lines: report.findings.map((finding) => failureLine("tsconfig", finding)),
    failures: report.findings.length,
  };
}

export function contextSection(context: ContextReport): Section {
  if (context.findings.length === 0) {
    return { lines: [`✓ context: ${context.checkedFiles.length} file(s) valid`], failures: 0 };
  }
  const failures = context.findings.filter((finding) => finding.level === "fail").length;
  return {
    lines: [
      ...(failures === 0 ? [`✓ context: ${context.checkedFiles.length} file(s) valid`] : []),
      ...context.findings.flatMap((finding) => [
        `${finding.level === "fail" ? "✗" : "!"} context [${finding.file}]: ${finding.detail}`,
        ...(finding.fix === undefined ? [] : [`    fix:     ${finding.fix}`]),
      ]),
    ],
    failures,
  };
}

export function proseSection(prose: ProseReport): Section {
  if (prose.findings.length === 0) {
    return {
      lines: [
        `✓ prose: clean across ${prose.scannedFiles} file(s) (${prose.markdownFiles} markdown)`,
      ],
      failures: 0,
    };
  }
  const rules = [...new Set(prose.findings.map((finding) => finding.rule))];
  return {
    lines: [
      ...prose.findings.flatMap((finding) => [
        `✗ prose [${finding.file}:${finding.line}] (${finding.rule}): ${finding.detail}`,
        `    fix:     ${finding.fix}`,
      ]),
      ...rules.map((rule) => `  explain: starship explain ${rule}`),
    ],
    failures: prose.findings.length,
  };
}

export function deadCodeSection(report: DeadCodeReport, sunsetsFile: string): Section {
  const failing = report.findings.filter((finding) => finding.level === "fail");
  const rules = [...new Set(failing.map((finding) => finding.rule))];
  return {
    lines: [
      ...(failing.length === 0
        ? [`✓ deadcode: ${report.reachable} file(s) reachable, 0 unused export(s)`]
        : []),
      ...report.findings.flatMap((finding) => [
        `${finding.level === "fail" ? "✗" : "!"} deadcode [${finding.file}] (${finding.rule}): ${finding.detail}`,
        ...(finding.sunset === undefined
          ? []
          : [`    sunset:  ${finding.sunset} (${sunsetsFile})`]),
      ]),
      ...rules.map((rule) => `  explain: starship explain ${rule}`),
      ...report.notes.map((note) => `- deadcode: ${note}`),
    ],
    failures: failing.length,
  };
}
