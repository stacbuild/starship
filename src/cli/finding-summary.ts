import { Array, Function, Order, String } from "effect";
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
  const [first = ""] = String.split(message, "\n");
  return first.length > MAX_MESSAGE ? `${String.slice(0, MAX_MESSAGE)(first)}...` : first;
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
  return Array.join([...new Set([...byFile.values(), ...places])].slice(0, MAX_SAMPLES), ", ");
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
    Array.forEach(fresh, (finding) => count(finding, "fresh"));
  }
  for (const { inherited } of labeled) {
    Array.forEach(inherited, (finding) => count(finding, "inherited"));
  }
  const tallyOrder: Order.Order<Tally> = Order.make((a, b) =>
    a.fresh !== b.fresh
      ? a.fresh > b.fresh
        ? -1
        : 1
      : a.inherited !== b.inherited
        ? a.inherited > b.inherited
          ? -1
          : 1
        : String.localeCompare(b.name)(a.name),
  );
  return Array.sort([...byName.values()], tallyOrder);
}

function rows(
  counted: ReadonlyArray<Tally>,
  isCompared: boolean,
  textOf: (tally: Tally) => string,
): ReadonlyArray<string> {
  const width = (label: "fresh" | "inherited"): number =>
    Math.max(0, ...Array.map(counted, (tally) => globalThis.String(tally[label]).length));
  const [fresh, inherited] = [width("fresh"), width("inherited")];
  return Array.map(counted, (tally) => {
    const count = String.padStart(fresh)(globalThis.String(tally.fresh));
    return isCompared
      ? `  ${count} new, ${String.padStart(inherited)(globalThis.String(tally.inherited))} inherited  ${textOf(tally)}`
      : `  ${count}  ${textOf(tally)}`;
  });
}

function capped(lines: ReadonlyArray<string>, mark: string): ReadonlyArray<string> {
  const marked = Array.filter(lines, (line) => String.startsWith(`${mark} `)(line));
  const hidden = marked.length - MAX_NOTES;
  return [
    ...marked.slice(0, MAX_NOTES),
    ...(hidden > 0 ? [`${mark} ${hidden} more like these`] : []),
  ];
}

function statusLines(sections: ReadonlyArray<StepSection>): ReadonlyArray<string> {
  const lines = Array.flatMap(sections, (section) => section.lines);
  return [
    ...Array.filter(lines, (line) => String.startsWith("✓ ")(line)),
    ...capped(lines, "!"),
    ...capped(lines, "-"),
  ];
}

export const ruleSummary: {
  (isCompared: boolean): (labeled: LabeledFindings) => ReadonlyArray<string>;
  (labeled: LabeledFindings, isCompared: boolean): ReadonlyArray<string>;
} = Function.dual(2, (labeled: LabeledFindings, isCompared: boolean): ReadonlyArray<string> =>
  rows(
    tallies([labeled], ruleOf),
    isCompared,
    ({ name, findings }) => `${name}  ${samplesOf(findings)}`,
  ),
);

export const warningSummary: {
  (warnings: ReadonlyArray<SinceFinding>): (step: string) => ReadonlyArray<string>;
  (step: string, warnings: ReadonlyArray<SinceFinding>): ReadonlyArray<string>;
} = Function.dual(
  2,
  (step: string, warnings: ReadonlyArray<SinceFinding>): ReadonlyArray<string> =>
    warnings.length === 0
      ? []
      : [
          `! ${step}: ${warnings.length} warning(s)`,
          ...ruleSummary({ fresh: warnings, inherited: [] }, false),
        ],
);

function headerOf({ step, fresh, inherited, isCompared }: StepSummary): string {
  return isCompared
    ? `${fresh.length === 0 ? "-" : "✗"} ${step}: ${fresh.length} new, ${inherited.length} inherited`
    : `✗ ${step}: ${fresh.length} finding(s)`;
}

export function stepSummary(summary: StepSummary): ReadonlyArray<string> {
  const { step, fresh, inherited, isCompared, lock, exitCode } = summary;
  const sections = Array.filter(summary.sections, (section) => section.step === step);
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

export const workspaceSummary: {
  (
    workspaces: ReadonlyArray<LockWorkspace>,
    isCompared: boolean,
  ): (labeled: ReadonlyArray<LabeledFindings>) => ReadonlyArray<string>;
  (
    labeled: ReadonlyArray<LabeledFindings>,
    workspaces: ReadonlyArray<LockWorkspace>,
    isCompared: boolean,
  ): ReadonlyArray<string>;
} = Function.dual(
  3,
  (
    labeled: ReadonlyArray<LabeledFindings>,
    workspaces: ReadonlyArray<LockWorkspace>,
    isCompared: boolean,
  ): ReadonlyArray<string> => {
    const dirs = new Map(Array.map(workspaces, ({ name, dir }) => [name, dir]));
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
    const owned = Array.filter(counted, ({ name }) => name !== OUTSIDE);
    const shown = owned.slice(0, MAX_WORKSPACES);
    const rest = owned.slice(MAX_WORKSPACES);
    const hidden: Tally = {
      name: `in ${rest.length} more workspace(s)`,
      fresh: Array.reduce(rest, 0, (sum, { fresh }) => sum + fresh),
      inherited: Array.reduce(rest, 0, (sum, { inherited }) => sum + inherited),
      findings: [],
    };
    const top = rest.length > 0 ? `, top ${shown.length}` : "";
    return [
      `Workspaces with findings: ${owned.length} of ${workspaces.length}${top}`,
      ...rows(
        [
          ...shown,
          ...(rest.length > 0 ? [hidden] : []),
          ...Array.filter(counted, ({ name }) => name === OUTSIDE),
        ],
        isCompared,
        ({ name }) => {
          const dir = dirs.get(name);
          return dir === undefined ? name : `${name} (${dir})`;
        },
      ),
    ];
  },
);
