import { NEXT_RULES } from "../core/index.ts";
import { owningWorkspace } from "../lint/rules/scope.ts";
import type { LockWorkspace, OracleLockCheck } from "../oracle/lock.ts";
import { oracleLockDirective } from "../oracle/lock.ts";
import type { StepSection } from "./check.ts";
import type { CheckStep } from "./check-args.ts";
import type { LabeledFindings, SinceFinding } from "./since-findings.ts";

type StepSummary = LabeledFindings & {
  readonly step: CheckStep;
  readonly warnings: ReadonlyArray<SinceFinding>;
  readonly exitCode: number;
  readonly isCompared: boolean;
  readonly sections: ReadonlyArray<StepSection>;
  readonly lock: OracleLockCheck | undefined;
};

type Tally = {
  readonly name: string;
  fresh: number;
  inherited: number;
  readonly findings: Array<SinceFinding>;
};

const MAX_SAMPLES = 3;

const MAX_NOTES = 3;

const MAX_WORKSPACES = 20;

const MAX_MESSAGE = 80;

const OUTSIDE = "outside every workspace";

const TYPE_CODE = /(?:^|: )(?:error|warning|suggestion|message) (TS\d+):/;

export const DETAILS_HINT =
  "Run the same command without --summary for every finding, and `starship explain <rule-id>` for the fix of a rule.";

function ruleOf({ step, rule, message }: SinceFinding): string {
  const code = rule === NEXT_RULES.typeError ? TYPE_CODE.exec(message)?.[1] : undefined;
  return code ?? rule ?? (step === "lock" ? "law change" : "unreadable report");
}

function placeOf({ file, line, message }: SinceFinding): string {
  if (file !== undefined) {
    return line === undefined ? file : `${file}:${line}`;
  }
  const [first = ""] = message.split("\n", 1);
  return first.length > MAX_MESSAGE ? `${first.slice(0, MAX_MESSAGE)}...` : first;
}

function samplesOf(findings: ReadonlyArray<SinceFinding>): string {
  const byFile = new Map<string, string>();
  const places = new Set<string>();
  for (const finding of findings) {
    const place = placeOf(finding);
    places.add(place);
    const file = finding.file ?? place;
    if (!byFile.has(file)) {
      byFile.set(file, place);
    }
    if (byFile.size === MAX_SAMPLES) {
      break;
    }
  }
  return [...new Set([...byFile.values(), ...places])].slice(0, MAX_SAMPLES).join(", ");
}

function tallies(
  labeled: ReadonlyArray<LabeledFindings>,
  nameOf: (finding: SinceFinding) => string,
): ReadonlyArray<Tally> {
  const byName = new Map<string, Tally>();
  const count = (finding: SinceFinding, label: "fresh" | "inherited"): void => {
    const name = nameOf(finding);
    const tally = byName.get(name) ?? { name, fresh: 0, inherited: 0, findings: [] };
    byName.set(name, tally);
    tally[label] += 1;
    tally.findings.push(finding);
  };
  for (const { fresh } of labeled) {
    fresh.forEach((finding) => count(finding, "fresh"));
  }
  for (const { inherited } of labeled) {
    inherited.forEach((finding) => count(finding, "inherited"));
  }
  return [...byName.values()].toSorted(
    (a, b) => b.fresh - a.fresh || b.inherited - a.inherited || a.name.localeCompare(b.name),
  );
}

function rows(
  counted: ReadonlyArray<Tally>,
  isCompared: boolean,
  textOf: (tally: Tally) => string,
): ReadonlyArray<string> {
  const width = (label: "fresh" | "inherited"): number =>
    Math.max(0, ...counted.map((tally) => String(tally[label]).length));
  const [fresh, inherited] = [width("fresh"), width("inherited")];
  return counted.map((tally) => {
    const count = String(tally.fresh).padStart(fresh);
    return isCompared
      ? `  ${count} new, ${String(tally.inherited).padStart(inherited)} inherited  ${textOf(tally)}`
      : `  ${count}  ${textOf(tally)}`;
  });
}

function capped(lines: ReadonlyArray<string>, mark: string): ReadonlyArray<string> {
  const marked = lines.filter((line) => line.startsWith(`${mark} `));
  const hidden = marked.length - MAX_NOTES;
  return [
    ...marked.slice(0, MAX_NOTES),
    ...(hidden > 0 ? [`${mark} ${hidden} more like these`] : []),
  ];
}

function statusLines(sections: ReadonlyArray<StepSection>): ReadonlyArray<string> {
  const lines = sections.flatMap((section) => section.lines);
  return [
    ...lines.filter((line) => line.startsWith("✓ ")),
    ...capped(lines, "!"),
    ...capped(lines, "-"),
  ];
}

export function ruleSummary(labeled: LabeledFindings, isCompared: boolean): ReadonlyArray<string> {
  return rows(
    tallies([labeled], ruleOf),
    isCompared,
    ({ name, findings }) => `${name}  ${samplesOf(findings)}`,
  );
}

export function warningSummary(
  step: string,
  warnings: ReadonlyArray<SinceFinding>,
): ReadonlyArray<string> {
  return warnings.length === 0
    ? []
    : [
        `! ${step}: ${warnings.length} warning(s)`,
        ...ruleSummary({ fresh: warnings, inherited: [] }, false),
      ];
}

function headerOf({ step, fresh, inherited, isCompared }: StepSummary): string {
  return isCompared
    ? `${fresh.length === 0 ? "-" : "✗"} ${step}: ${fresh.length} new, ${inherited.length} inherited`
    : `✗ ${step}: ${fresh.length} finding(s)`;
}

export function stepSummary(summary: StepSummary): ReadonlyArray<string> {
  const { step, fresh, inherited, isCompared, lock, exitCode } = summary;
  const sections = summary.sections.filter((section) => section.step === step);
  const warnings = warningSummary(step, summary.warnings);
  if (fresh.length + inherited.length === 0) {
    return exitCode > 0
      ? [`✗ ${step}: exited ${exitCode} without a finding`, ...statusLines(sections)]
      : [
          ...(sections.length > 0 ? statusLines(sections) : [`✓ ${step}: no findings`]),
          ...warnings,
        ];
  }
  return [
    headerOf(summary),
    ...ruleSummary({ fresh, inherited }, isCompared),
    ...(step === "lock" && lock?.status === "differs" ? [oracleLockDirective(lock.file)] : []),
    ...statusLines(sections),
    ...warnings,
  ];
}

export function workspaceSummary(
  labeled: ReadonlyArray<LabeledFindings>,
  workspaces: ReadonlyArray<LockWorkspace>,
  isCompared: boolean,
): ReadonlyArray<string> {
  const dirs = new Map(workspaces.map(({ name, dir }) => [name, dir]));
  const owners = new Map<string, string>();
  const ownerOf = ({ file, workspace }: SinceFinding): string => {
    if (workspace !== undefined && dirs.has(workspace)) {
      return workspace;
    }
    if (file === undefined) {
      return OUTSIDE;
    }
    const owner = owners.get(file) ?? owningWorkspace(workspaces, file)?.name ?? OUTSIDE;
    owners.set(file, owner);
    return owner;
  };
  const counted = tallies(labeled, ownerOf);
  const owned = counted.filter(({ name }) => name !== OUTSIDE);
  const shown = owned.slice(0, MAX_WORKSPACES);
  const rest = owned.slice(MAX_WORKSPACES);
  const hidden: Tally = {
    name: `in ${rest.length} more workspace(s)`,
    fresh: rest.reduce((sum, { fresh }) => sum + fresh, 0),
    inherited: rest.reduce((sum, { inherited }) => sum + inherited, 0),
    findings: [],
  };
  const top = rest.length > 0 ? `, top ${shown.length}` : "";
  return [
    `Workspaces with findings: ${owned.length} of ${workspaces.length}${top}`,
    ...rows(
      [
        ...shown,
        ...(rest.length > 0 ? [hidden] : []),
        ...counted.filter(({ name }) => name === OUTSIDE),
      ],
      isCompared,
      ({ name }) => {
        const dir = dirs.get(name);
        return dir === undefined ? name : `${name} (${dir})`;
      },
    ),
  ];
}
