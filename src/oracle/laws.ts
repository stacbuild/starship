import { Array, Function, Result, Schema, String } from "effect";
import type { StarshipKind } from "../core/index.ts";
import type { TextChange } from "./law-diff.ts";
import { countRules, UNCHANGED_TEXT, visibleText } from "./law-diff.ts";
import type { Field, Paint } from "./law-rows.ts";
import { fieldLines, LAW_INDENT, LAW_WIDTH, painter, rowLines } from "./law-rows.ts";
import type { LawSection, LawStatus, LawsReport, LawsSummary, LawView } from "./law-view.ts";
import {
  featureBefore,
  isPending,
  lawSections,
  layerName,
  packageBefore,
  packageSlug,
  pendingOf,
  placeOf,
  reviewLaw,
  statementSize,
  summarizeLaws,
} from "./law-view.ts";
import { wrapLawText, wrapWords } from "./law-wrap.ts";
import {
  BODY_DRIFT_ACTION,
  BODY_DRIFT_CHANGE,
  ORACLE_LOCK_COMMAND,
  oracleLockDirective,
} from "./lock.ts";

export type LawsDetail = "brief" | "statement" | "full";

type LawsStyle = { readonly detail: LawsDetail; readonly color: boolean };

const INDENT = String.repeat(10)(" ");

const PASS_FULL = "(pass --full to print)";

const LEGEND =
  "edit: adds, moves, or swaps words. trim: drops repeated words or changes fillers such as `the`.";

const PLAIN_LEGEND = "^ marks an added or dropped word, ~ a moved word or a filler.";

const LABEL_WIDTH = 8;

const BADGES: Readonly<Record<LawStatus, string>> = {
  locked: "",
  unlocked: "",
  added: "[NEW]",
  changed: "[CHANGED]",
  removed: "[REMOVED]",
};

function header(report: LawsReport, summary: LawsSummary): string {
  const pending = pendingOf(summary);
  const parts = Array.flatMap(
    [
      ["new", summary.added],
      ["changed", summary.changed],
      ["removed", summary.removed],
    ],
    ([label, value]) => (value === 0 ? [] : [`${value} ${label}`]),
  );
  const counts =
    report.lockFile === undefined
      ? `${summary.total} law(s), no lock file`
      : `${summary.locked} locked, ${pending} pending${parts.length === 0 ? "" : `: ${Array.join(parts, ", ")}`}`;
  return `STARSHIP LAWS  ${report.repo}  (${counts})`;
}

function displayId(view: LawView): string {
  const prefix = `${packageSlug(view.package)}-`;
  return String.startsWith(prefix)(view.id) && view.id.length > prefix.length
    ? String.slice(prefix.length)(view.id)
    : view.id;
}

function bulletLine(view: LawView, paint: Paint): string {
  const owns = view.status === "removed" ? "" : `  [${view.owns.length} owns]`;
  const { status } = view;
  const badge = BADGES[status];
  const tone = status === "locked" || status === "unlocked" ? "plain" : PENDING_SIGNS[status].tone;
  return `      • ${displayId(view)}${owns}${badge.length === 0 ? "" : `  ${paint(badge, tone, "bold")}`}`;
}

function indented(prefix: string, line: string): string {
  return line.length === 0 ? String.trimEnd(prefix) : `${prefix}${line}`;
}

function wrapped(text: string, indent: string, width = LAW_WIDTH): ReadonlyArray<string> {
  return Array.map(wrapLawText(text, width - indent.length), (line) => indented(indent, line));
}

function labeled(label: string, items: ReadonlyArray<string>): ReadonlyArray<string> {
  const prefix = `${label}:`;
  const first = prefix.length >= LABEL_WIDTH ? `${prefix} ` : String.padEnd(LABEL_WIDTH)(prefix);
  const pad = String.repeat(first.length)(" ");
  return Array.map(items, (item, index) => indented(`${INDENT}${index === 0 ? first : pad}`, item));
}

function labeledText(label: string, text: string): ReadonlyArray<string> {
  return labeled(label, wrapLawText(text, LAW_WIDTH - INDENT.length - LABEL_WIDTH));
}

function fullLines(view: LawView): ReadonlyArray<string> {
  return [
    ...(view.limits === undefined ? [] : labeledText("limits", view.limits)),
    ...labeled("owns", view.owns.length === 0 ? ["(none)"] : view.owns),
    ...labeled("at", [placeOf(view)]),
  ];
}

const PENDING_SIGNS = {
  added: { sign: "+", tone: "add" },
  changed: { sign: " ", tone: "move" },
  removed: { sign: "-", tone: "cut" },
} as const;

type PendingStatus = keyof typeof PENDING_SIGNS;

function statementLines(
  status: PendingStatus,
  { rows, state }: TextChange,
  { detail, color }: LawsStyle,
): ReadonlyArray<string> {
  const paint = painter(color);
  const labels = status === "changed";
  if (state !== "changed" && detail !== "full") {
    return fieldLines("rules", [{ text: `${UNCHANGED_TEXT[state]} ${PASS_FULL}` }], paint);
  }
  return [
    ...(labels ? [`${LAW_INDENT}${paint(`rules: ${countRules(rows)}`, "dim")}`] : []),
    ...Array.flatMap(rows, (row) => rowLines(row, { color, labels })),
  ];
}

function limitsLines(
  view: LawView,
  status: PendingStatus,
  { rows, state }: TextChange,
  { detail, color }: LawsStyle,
): ReadonlyArray<string> {
  const paint = painter(color);
  const field = (value: Field) => fieldLines("limits", [value], paint);
  if (rows.length === 0) {
    return field({ text: "none" });
  }
  const text = visibleText(view.limits ?? "");
  if (status !== "changed") {
    return field({ text, ...PENDING_SIGNS[status] });
  }
  if (state === "changed") {
    return [
      ...field({ text: countRules(rows) }),
      ...Array.flatMap(rows, (row) => rowLines(row, { color, labels: true })),
    ];
  }
  return field({ text: detail === "full" ? text : `${UNCHANGED_TEXT[state]} ${PASS_FULL}` });
}

function reviewLines(
  view: LawView,
  status: PendingStatus,
  style: LawsStyle,
  cap: number | undefined,
): ReadonlyArray<string> {
  const paint = painter(style.color);
  const { statement, limits } = reviewLaw(view);
  const from = packageBefore(view);
  const moved = featureBefore(view);
  const owns = view.owns.length === 0 ? ["no entries resolved statically"] : view.owns;
  return [
    `${LAW_INDENT}${paint(view.id, "bold")}  ${paint(BADGES[status], PENDING_SIGNS[status].tone, "bold")}  ${paint(statementSize(view, cap), "dim")}`,
    ...statementLines(status, statement, style),
    ...(from === undefined
      ? []
      : fieldLines(
          "package",
          [
            { text: from, sign: "-", tone: "cut" },
            { text: view.package, sign: "+", tone: "add" },
          ],
          paint,
        )),
    ...(moved === undefined
      ? []
      : fieldLines("feature", [{ text: `${moved.from} -> ${moved.to}`, tone: "move" }], paint)),
    ...limitsLines(view, status, limits, style),
    ...(status === "removed"
      ? []
      : [
          ...fieldLines(
            "owns",
            Array.map(owns, (text) => ({ text })),
            paint,
          ),
          ...fieldLines("at", [{ text: placeOf(view) }], paint),
        ]),
    "",
  ];
}

function lawLines(view: LawView, style: LawsStyle, cap: number | undefined): ReadonlyArray<string> {
  if (style.detail === "brief") {
    return [bulletLine(view, painter(style.color))];
  }
  if (view.status === "added" || view.status === "changed" || view.status === "removed") {
    return reviewLines(view, view.status, style, cap);
  }
  return [
    bulletLine(view, painter(style.color)),
    ...wrapped(view.statement, INDENT),
    ...(style.detail === "full" ? fullLines(view) : []),
    "",
  ];
}

function sectionHead(section: LawSection, paint: Paint): ReadonlyArray<string> {
  const { title, slug, count, summary } = section;
  const facts = Array.filter([slug, count], (fact) => fact !== undefined);
  return [
    `    ${title}${facts.length === 0 ? "" : ` (${Array.join(facts, ", ")})`}`,
    ...(summary === undefined
      ? []
      : Array.map(
          wrapWords(summary, LAW_WIDTH - LAW_INDENT.length),
          (line) => `${LAW_INDENT}${paint(line, "dim")}`,
        )),
  ];
}

function treeLines(
  views: ReadonlyArray<LawView>,
  style: LawsStyle,
  cap: number | undefined,
): ReadonlyArray<string> {
  const lines: Array<string> = [];
  let layer: string | undefined;
  let pkg: string | undefined;
  for (const section of lawSections(views)) {
    const [view] = section.views;
    if (layerName(view.kind) !== layer) {
      layer = layerName(view.kind);
      pkg = undefined;
      lines.push(...(style.detail === "brief" ? [""] : []), layer);
    }
    if (view.package !== pkg) {
      pkg = view.package;
      lines.push(`  ${pkg}`);
    }
    lines.push(
      ...sectionHead(section, painter(style.color)),
      ...Array.flatMap(section.views, (law) => lawLines(law, style, cap)),
    );
  }
  return lines;
}

function legendLines(shown: ReadonlyArray<LawView>, style: LawsStyle): ReadonlyArray<string> {
  if (style.detail === "brief") {
    return [];
  }
  return Array.some(shown, (view) => view.status === "changed")
    ? ["", ...wrapWords(LEGEND, LAW_WIDTH), ...(style.color ? [] : [PLAIN_LEGEND]), ""]
    : [""];
}

function bodyDriftLines(views: ReadonlyArray<LawView>, color: boolean): ReadonlyArray<string> {
  const drifted = Array.filter(views, (view) => view.bodyChanged);
  const paint = painter(color);
  return drifted.length === 0
    ? []
    : [
        "",
        paint(`! ${drifted.length} law(s) with unchanged text: ${BODY_DRIFT_CHANGE}`, "move"),
        ...Array.map(drifted, (view) => `    ${paint(view.id, "bold")}  ${placeOf(view)}`),
        ...wrapped(BODY_DRIFT_ACTION, "    "),
      ];
}

export const renderLawsText: {
  (style: LawsStyle): (report: LawsReport) => string;
  (report: LawsReport, style: LawsStyle): string;
} = Function.dual(2, (report: LawsReport, style: LawsStyle): string => {
  const summary = summarizeLaws(report.views);
  const pending = pendingOf(summary);
  const drift = bodyDriftLines(report.views, style.color);
  if (report.pendingOnly && pending === 0) {
    const locked = `✓ ${report.lockFile ?? "oracles.lock"}: ${summary.locked} law(s) locked, 0 pending`;
    return `${Array.join([locked, ...drift], "\n")}\n`;
  }
  const shown = report.pendingOnly ? Array.filter(report.views, isPending) : report.views;
  const lines = [
    header(report, summary),
    ...legendLines(shown, style),
    ...treeLines(shown, style, report.maxStatementChars),
  ];
  if (pending > 0 && report.lockFile !== undefined) {
    lines.push(
      ...(style.detail === "brief" ? [""] : []),
      ...hiddenPending(report),
      oracleLockDirective(report.lockFile),
    );
  }
  return `${Array.join([String.trimEnd(Array.join(lines, "\n")), ...drift], "\n")}\n`;
});

function hiddenPending({ pendingElsewhere }: LawsReport): ReadonlyArray<string> {
  return pendingElsewhere === 0
    ? []
    : [
        `--package hides ${pendingElsewhere} more pending law(s), which \`${ORACLE_LOCK_COMMAND}\` would lock too.`,
      ];
}

type JsonLaw = {
  readonly id: string;
  readonly package: string;
  readonly feature: string | null;
  readonly kind: StarshipKind | null;
  readonly group: string | null;
  readonly file: string | null;
  readonly line: number | null;
  readonly status: LawStatus;
  readonly statement: string;
  readonly owns: ReadonlyArray<string>;
  featureName?: string;
  featureSummary?: string;
  beforeStatement?: string;
  limits?: string;
  beforeLimits?: string;
  beforePackage?: string;
  beforeFeature?: string | null;
};

function jsonLaw(view: LawView): JsonLaw {
  const json: JsonLaw = {
    id: view.id,
    package: view.package,
    feature: view.feature ?? null,
    kind: view.kind ?? null,
    group: view.group ?? null,
    file: view.file ?? null,
    line: view.line ?? null,
    status: view.status,
    statement: view.statement,
    owns: view.owns,
  };
  if (view.featureInfo !== undefined) {
    json.featureName = view.featureInfo.name;
    json.featureSummary = view.featureInfo.summary;
  }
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
  if (before !== undefined && before.feature !== view.feature) {
    json.beforeFeature = before.feature ?? null;
  }
  return json;
}

export function renderLawsJson(report: LawsReport): string {
  const shown = report.pendingOnly ? Array.filter(report.views, isPending) : report.views;
  return `${Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))({
      repo: report.repo,
      lockFile: report.lockFile ?? null,
      summary: summarizeLaws(report.views),
      laws: Array.map(shown, jsonLaw),
      bodyDrift: Array.map(
        Array.filter(report.views, (view) => view.bodyChanged),
        ({ id, package: pkg, file, line }) => ({ id, package: pkg, file, line }),
      ),
    }),
  )}\n`;
}
