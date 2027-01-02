import { Array, Function, Option, String } from "effect";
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
  return Array.join(
    Array.map(String.split(text, "\n"), (line) => `  ${line}`),
    "\n",
  );
}

function failureLine(step: string, finding: PolicyFinding): string {
  return `✗ ${step} ${String.trimStart(indent(formatCliFinding(finding)))}`;
}

export function setupLines(findings: ReadonlyArray<SetupFinding>): ReadonlyArray<string> {
  return Array.map(findings, (finding) => failureLine("setup", finding));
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
  const from = Option.getOrUndefined(
    Array.findFirst(workspaces, (workspace) => workspace.name === edge?.from),
  );
  const to = Option.getOrUndefined(
    Array.findFirst(workspaces, (workspace) => workspace.name === edge?.to),
  );
  return from === undefined || to === undefined
    ? finding
    : { ...finding, meta: withKindMove(finding.meta, { from, to }) };
}

export const dagLines: {
  (
    sunsetsFile: string,
    policy?: CompiledPolicy,
  ): (verdicts: ReadonlyArray<DagVerdict>) => ReadonlyArray<string>;
  (
    verdicts: ReadonlyArray<DagVerdict>,
    sunsetsFile: string,
    policy?: CompiledPolicy,
  ): ReadonlyArray<string>;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  (
    verdicts: ReadonlyArray<DagVerdict>,
    sunsetsFile: string,
    policy?: CompiledPolicy,
  ): ReadonlyArray<string> =>
    Array.flatMap(verdicts, (verdict) => {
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
    }),
);

export const sunsetSection: {
  (sunsets: SunsetEvaluation): (file: string) => Section;
  (file: string, sunsets: SunsetEvaluation): Section;
} = Function.dual(2, (file: string, sunsets: SunsetEvaluation): Section => {
  if (sunsets.findings.length === 0) {
    return { lines: [`✓ ${file}: ${sunsets.count} active, none due`], failures: 0 };
  }
  return {
    lines: Array.flatMap(sunsets.findings, (finding) => [
      `${finding.level === "fail" ? "✗" : "!"} sunset [${finding.id}]: ${finding.detail}`,
      ...(finding.owner === undefined ? [] : [`    owner:   ${finding.owner}`]),
      ...(finding.reason === undefined ? [] : [`    reason:  ${finding.reason}`]),
      ...(finding.remove === undefined ? [] : [`    remove:  ${finding.remove}`]),
      ...(finding.handoff === undefined ? [] : [`    action:  ${finding.handoff}`]),
    ]),
    failures: Array.filter(sunsets.findings, (finding) => finding.level === "fail").length,
  };
});

export const papercutSection: {
  (papercuts: PapercutsReport): (file: string) => Section;
  (file: string, papercuts: PapercutsReport): Section;
} = Function.dual(2, (file: string, papercuts: PapercutsReport): Section => {
  if (papercuts.findings.length === 0) {
    return { lines: [`✓ ${file}: ${papercuts.count} open, schema valid`], failures: 0 };
  }
  return {
    lines: Array.flatMap(papercuts.findings, (finding) => [
      `${finding.level === "fail" ? "✗" : "!"} papercut [${finding.id}]: ${finding.detail}`,
      ...(finding.fix === undefined ? [] : [`    fix:     ${finding.fix}`]),
    ]),
    failures: Array.filter(papercuts.findings, (finding) => finding.level === "fail").length,
  };
});

export const dagSection: {
  (verdicts: ReadonlyArray<DagVerdict>, sunsetsFile: string): (dag: DagReport) => Section;
  (dag: DagReport, verdicts: ReadonlyArray<DagVerdict>, sunsetsFile: string): Section;
} = Function.dual(
  3,
  (dag: DagReport, verdicts: ReadonlyArray<DagVerdict>, sunsetsFile: string): Section => {
    const failures = Array.filter(verdicts, (verdict) => verdict.level === "fail").length;
    return {
      lines: [
        ...(failures === 0 ? [`✓ dag: ${summarizeDag(dag)}`] : []),
        ...dagLines(verdicts, sunsetsFile, dag.policy),
      ],
      failures,
    };
  },
);

export const tsconfigSection: {
  (sunsetsFile: string): (report: TsconfigReport) => Section;
  (report: TsconfigReport, sunsetsFile: string): Section;
} = Function.dual(2, (report: TsconfigReport, sunsetsFile: string): Section => {
  const failures = Array.filter(report.findings, ({ level }) => level === "fail").length;
  return {
    lines: [
      ...(failures === 0 ? [`✓ tsconfig: ${report.checked.length} file(s) meet the floor`] : []),
      ...Array.flatMap(report.findings, (finding) =>
        finding.sunset === undefined
          ? [failureLine("tsconfig", finding)]
          : [
              `! tsconfig [${finding.file}] (${finding.rule}): ${finding.detail}`,
              `    sunset:  ${finding.sunset} (${sunsetsFile})`,
            ],
      ),
    ],
    failures,
  };
});

export const contextSection: {
  (sunsetsFile: string): (context: ContextReport) => Section;
  (context: ContextReport, sunsetsFile: string): Section;
} = Function.dual(2, (context: ContextReport, sunsetsFile: string): Section => {
  const failing = Array.filter(context.findings, (finding) => finding.level === "fail");
  const rules = [
    ...new Set(Array.flatMap(failing, ({ rule }) => (rule === undefined ? [] : [rule]))),
  ];
  return {
    lines: [
      ...(failing.length === 0 ? [`✓ context: ${context.checkedFiles.length} file(s) valid`] : []),
      ...Array.flatMap(context.findings, (finding) => [
        `${finding.level === "fail" ? "✗" : "!"} context [${finding.file}]${finding.rule === undefined ? "" : ` (${finding.rule})`}: ${finding.detail}`,
        ...(finding.fix === undefined ? [] : [`    fix:     ${finding.fix}`]),
        ...(finding.sunset === undefined
          ? []
          : [`    sunset:  ${finding.sunset} (${sunsetsFile})`]),
      ]),
      ...Array.map(rules, (rule) => `  explain: starship explain ${rule}`),
    ],
    failures: failing.length,
  };
});

export function proseSection(prose: ProseReport): Section {
  if (prose.findings.length === 0) {
    return {
      lines: [
        `✓ prose: clean across ${prose.scannedFiles} file(s) (${prose.markdownFiles} markdown)`,
      ],
      failures: 0,
    };
  }
  const rules = [...new Set(Array.map(prose.findings, (finding) => finding.rule))];
  return {
    lines: [
      ...Array.flatMap(prose.findings, (finding) => [
        `✗ prose [${finding.file}:${finding.line}] (${finding.rule}): ${finding.detail}`,
        `    fix:     ${finding.fix}`,
      ]),
      ...Array.map(rules, (rule) => `  explain: starship explain ${rule}`),
    ],
    failures: prose.findings.length,
  };
}

export const deadCodeSection: {
  (sunsetsFile: string): (report: DeadCodeReport) => Section;
  (report: DeadCodeReport, sunsetsFile: string): Section;
} = Function.dual(2, (report: DeadCodeReport, sunsetsFile: string): Section => {
  const failing = Array.filter(report.findings, (finding) => finding.level === "fail");
  const rules = [...new Set(Array.map(failing, (finding) => finding.rule))];
  return {
    lines: [
      ...(failing.length === 0
        ? [`✓ deadcode: ${report.reachable} file(s) reachable, 0 unused export(s)`]
        : []),
      ...Array.flatMap(report.findings, (finding) => [
        `${finding.level === "fail" ? "✗" : "!"} deadcode [${finding.file}] (${finding.rule}): ${finding.detail}`,
        ...(finding.sunset === undefined
          ? []
          : [`    sunset:  ${finding.sunset} (${sunsetsFile})`]),
      ]),
      ...Array.map(rules, (rule) => `  explain: starship explain ${rule}`),
      ...Array.map(report.notes, (note) => `- deadcode: ${note}`),
    ],
    failures: failing.length,
  };
});
