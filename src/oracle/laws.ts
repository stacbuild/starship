import { basename } from "node:path";
import type { StarshipKind } from "../core/index.ts";
import type { LockedLaw, OracleLawRecord, OracleLockDiff } from "./lock.ts";
import { diffOracleLock, oracleLockDirective, wordHunks, wrapLawText, wrapWords } from "./lock.ts";

type LawStatus = "locked" | "added" | "changed" | "removed" | "unlocked";

type LawView = {
  readonly id: string;
  readonly package: string;
  readonly kind: StarshipKind | undefined;
  readonly group: string | undefined;
  readonly file: string | undefined;
  readonly line: number | undefined;
  readonly status: LawStatus;
  readonly statement: string;
  readonly limits: string | undefined;
  readonly before: LockedLaw | undefined;
  readonly owns: ReadonlyArray<string>;
};

type LawsInput = {
  readonly laws: ReadonlyArray<OracleLawRecord>;
  readonly locked: ReadonlyArray<LockedLaw> | undefined;
  readonly kindOf: (pkg: string) => StarshipKind | undefined;
};

type LawsSummary = {
  readonly total: number;
  readonly locked: number;
  readonly added: number;
  readonly changed: number;
  readonly removed: number;
};

export type LawsDetail = "brief" | "statement" | "full";

type LawsReport = {
  readonly repo: string;
  readonly lockFile: string | undefined;
  readonly views: ReadonlyArray<LawView>;
  readonly pendingOnly: boolean;
};

const LAYERS: ReadonlyArray<StarshipKind> = [
  "domain",
  "vendor",
  "shared",
  "platform",
  "service",
  "ui",
  "tooling",
];

const UNDECLARED = "UNDECLARED";

const REMOVED_GROUP = "(no longer in an oracle file)";

const WIDTH = 96;

const INDENT = " ".repeat(10);

const LABEL_WIDTH = 8;

const ORACLE_SUFFIX = /\.oracle\.test\.[cm]?[jt]sx?$/i;

const BADGES: Readonly<Record<LawStatus, string>> = {
  locked: "",
  unlocked: "",
  added: "[NEW]",
  changed: "[CHANGED]",
  removed: "[REMOVED]",
};

function lawGroup(file: string): string {
  return basename(file).replace(ORACLE_SUFFIX, "");
}

function packageSlug(name: string): string {
  return name.slice(name.lastIndexOf("/") + 1);
}

export function matchesPackage(name: string, filter: string): boolean {
  return name === filter || packageSlug(name) === filter;
}

function statusOf(id: string, diff: OracleLockDiff | undefined): LawStatus {
  if (diff === undefined) {
    return "unlocked";
  }
  if (diff.added.some((law) => law.id === id)) {
    return "added";
  }
  return diff.changed.some((change) => change.after.id === id) ? "changed" : "locked";
}

export function lawViews(input: LawsInput): ReadonlyArray<LawView> {
  const diff = input.locked === undefined ? undefined : diffOracleLock(input.locked, input.laws);
  const changed = new Map((diff?.changed ?? []).map((change) => [change.after.id, change.before]));
  const current = input.laws.map((law): LawView => ({
    id: law.id,
    package: law.package,
    kind: input.kindOf(law.package),
    group: lawGroup(law.file),
    file: law.file,
    line: law.line,
    status: statusOf(law.id, diff),
    statement: law.statement,
    limits: law.limits,
    before: changed.get(law.id),
    owns: law.owns,
  }));
  const removed = (diff?.removed ?? []).map((law): LawView => ({
    id: law.id,
    package: law.package,
    kind: input.kindOf(law.package),
    group: undefined,
    file: undefined,
    line: undefined,
    status: "removed",
    statement: law.statement,
    limits: law.limits,
    before: undefined,
    owns: [],
  }));
  return [...current, ...removed].toSorted(byPlace);
}

function layerRank(kind: StarshipKind | undefined): number {
  const rank = kind === undefined ? -1 : LAYERS.indexOf(kind);
  return rank < 0 ? LAYERS.length : rank;
}

function byPlace(a: LawView, b: LawView): number {
  return (
    layerRank(a.kind) - layerRank(b.kind) ||
    a.package.localeCompare(b.package) ||
    Number(a.status === "removed") - Number(b.status === "removed") ||
    (a.group ?? "").localeCompare(b.group ?? "") ||
    (a.line ?? 0) - (b.line ?? 0) ||
    a.id.localeCompare(b.id)
  );
}

function isPending(view: LawView): boolean {
  return view.status === "added" || view.status === "changed" || view.status === "removed";
}

function summarizeLaws(views: ReadonlyArray<LawView>): LawsSummary {
  const count = (status: LawStatus): number =>
    views.filter((view) => view.status === status).length;
  return {
    total: views.filter((view) => view.status !== "removed").length,
    locked: count("locked"),
    added: count("added"),
    changed: count("changed"),
    removed: count("removed"),
  };
}

function pendingOf(summary: LawsSummary): number {
  return summary.added + summary.changed + summary.removed;
}

function header(report: LawsReport, summary: LawsSummary): string {
  const pending = pendingOf(summary);
  const parts = [
    ["new", summary.added],
    ["changed", summary.changed],
    ["removed", summary.removed],
  ].flatMap(([label, value]) => (value === 0 ? [] : [`${value} ${label}`]));
  const counts =
    report.lockFile === undefined
      ? `${summary.total} law(s), no lock file`
      : `${summary.locked} locked, ${pending} pending${parts.length === 0 ? "" : `: ${parts.join(", ")}`}`;
  return `STARSHIP LAWS  ${report.repo}  (${counts})`;
}

function displayId(view: LawView): string {
  const prefix = `${packageSlug(view.package)}-`;
  return view.id.startsWith(prefix) && view.id.length > prefix.length
    ? view.id.slice(prefix.length)
    : view.id;
}

function bulletLine(view: LawView): string {
  const owns = view.status === "removed" ? "" : `  [${view.owns.length} owns]`;
  const badge = BADGES[view.status];
  return `      • ${displayId(view)}${owns}${badge.length === 0 ? "" : `  ${badge}`}`;
}

function indented(prefix: string, line: string): string {
  return line.length === 0 ? prefix.trimEnd() : `${prefix}${line}`;
}

function wrapped(text: string, indent: string, width = WIDTH): ReadonlyArray<string> {
  return wrapLawText(text, width - indent.length).map((line) => indented(indent, line));
}

function signed(sign: "-" | "+", text: string): ReadonlyArray<string> {
  return wrapLawText(text.length === 0 ? "(none)" : text, WIDTH - INDENT.length - 2).map(
    (line, index) => indented(`${INDENT}${index === 0 ? sign : " "} `, line),
  );
}

function labeled(label: string, items: ReadonlyArray<string>): ReadonlyArray<string> {
  const prefix = `${label}:`;
  const first = prefix.length >= LABEL_WIDTH ? `${prefix} ` : prefix.padEnd(LABEL_WIDTH);
  const pad = " ".repeat(first.length);
  return items.map((item, index) => indented(`${INDENT}${index === 0 ? first : pad}`, item));
}

function labeledText(label: string, text: string): ReadonlyArray<string> {
  return labeled(label, wrapLawText(text, WIDTH - INDENT.length - LABEL_WIDTH));
}

function textChange(before: string, after: string): ReadonlyArray<string> {
  const hunks =
    before.length === 0 || after.length === 0
      ? []
      : wordHunks(before, after).flatMap((hunk) =>
          wrapWords(hunk, WIDTH - INDENT.length - LABEL_WIDTH),
        );
  return [...signed("-", before), ...signed("+", after), ...labeled("words", hunks)];
}

function changeLines(view: LawView, before: LockedLaw): ReadonlyArray<string> {
  const limitsChanged = (before.limits ?? "") !== (view.limits ?? "");
  return [
    ...(before.package === view.package
      ? []
      : labeled("package", [`- ${before.package}`, `+ ${view.package}`])),
    ...(before.statement === view.statement
      ? wrapped(view.statement, INDENT)
      : textChange(before.statement, view.statement)),
    ...(limitsChanged
      ? [`${INDENT}limits:`, ...textChange(before.limits ?? "", view.limits ?? "")]
      : []),
  ];
}

function fullLines(view: LawView): ReadonlyArray<string> {
  const limitsShown =
    view.before !== undefined && (view.before.limits ?? "") !== (view.limits ?? "");
  return [
    ...(view.limits === undefined || limitsShown ? [] : labeledText("limits", view.limits)),
    ...(view.status === "removed"
      ? []
      : labeled("owns", view.owns.length === 0 ? ["(none)"] : view.owns)),
    ...(view.file === undefined ? [] : labeled("at", [`${view.file}:${view.line ?? 1}`])),
  ];
}

function lawLines(view: LawView, detail: LawsDetail): ReadonlyArray<string> {
  if (detail === "brief") {
    return [bulletLine(view)];
  }
  return [
    bulletLine(view),
    ...(view.before === undefined
      ? wrapped(view.statement, INDENT)
      : changeLines(view, view.before)),
    ...(detail === "full" ? fullLines(view) : []),
    "",
  ];
}

function layerName(kind: StarshipKind | undefined): string {
  return kind === undefined ? UNDECLARED : kind.toUpperCase();
}

function treeLines(views: ReadonlyArray<LawView>, detail: LawsDetail): ReadonlyArray<string> {
  const lines: Array<string> = [];
  let layer: string | undefined;
  let pkg: string | undefined;
  let group: string | undefined;
  for (const view of views) {
    if (layerName(view.kind) !== layer) {
      layer = layerName(view.kind);
      pkg = undefined;
      lines.push(...(detail === "brief" ? [""] : []), layer);
    }
    if (view.package !== pkg) {
      pkg = view.package;
      group = undefined;
      lines.push(`  ${pkg}`);
    }
    if ((view.group ?? REMOVED_GROUP) !== group) {
      group = view.group ?? REMOVED_GROUP;
      lines.push(`    ${group}`);
    }
    lines.push(...lawLines(view, detail));
  }
  return lines;
}

export function renderLawsText(report: LawsReport, detail: LawsDetail): string {
  const summary = summarizeLaws(report.views);
  const pending = pendingOf(summary);
  if (report.pendingOnly && pending === 0) {
    return `✓ ${report.lockFile ?? "oracles.lock"}: ${summary.locked} law(s) locked, 0 pending\n`;
  }
  const shown = report.pendingOnly ? report.views.filter(isPending) : report.views;
  const lines = [
    header(report, summary),
    ...(detail === "brief" ? [] : [""]),
    ...treeLines(shown, detail),
  ];
  if (pending > 0 && report.lockFile !== undefined) {
    lines.push(...(detail === "brief" ? [""] : []), oracleLockDirective(report.lockFile));
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

type JsonLaw = {
  readonly id: string;
  readonly package: string;
  readonly kind: StarshipKind | null;
  readonly group: string | null;
  readonly file: string | null;
  readonly line: number | null;
  readonly status: LawStatus;
  readonly statement: string;
  readonly owns: ReadonlyArray<string>;
  beforeStatement?: string;
  limits?: string;
  beforeLimits?: string;
  beforePackage?: string;
};

function jsonLaw(view: LawView): JsonLaw {
  const json: JsonLaw = {
    id: view.id,
    package: view.package,
    kind: view.kind ?? null,
    group: view.group ?? null,
    file: view.file ?? null,
    line: view.line ?? null,
    status: view.status,
    statement: view.statement,
    owns: view.owns,
  };
  const before = view.before;
  if (before !== undefined && before.statement !== view.statement) {
    json.beforeStatement = before.statement;
  }
  if (view.limits !== undefined) {
    json.limits = view.limits;
  }
  if (before !== undefined && (before.limits ?? "") !== (view.limits ?? "")) {
    json.beforeLimits = before.limits ?? "";
  }
  if (before !== undefined && before.package !== view.package) {
    json.beforePackage = before.package;
  }
  return json;
}

export function renderLawsJson(report: LawsReport): string {
  const shown = report.pendingOnly ? report.views.filter(isPending) : report.views;
  return `${JSON.stringify(
    {
      repo: report.repo,
      lockFile: report.lockFile ?? null,
      summary: summarizeLaws(report.views),
      laws: shown.map(jsonLaw),
    },
    null,
    2,
  )}\n`;
}
