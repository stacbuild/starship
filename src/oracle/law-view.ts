import { basename } from "node:path";
import type { StarshipKind } from "../core/index.ts";
import { changeOf } from "./law-diff.ts";
import type { TextChange } from "./law-diff.ts";
import type { LockedLaw, OracleLawRecord, OracleLockDiff } from "./lock.ts";
import { diffOracleLock, lawBodyDrift } from "./lock.ts";

export type LawStatus = "locked" | "added" | "changed" | "removed" | "unlocked";

export type LawView = {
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
  readonly bodyChanged: boolean;
};

type LawsInput = {
  readonly laws: ReadonlyArray<OracleLawRecord>;
  readonly locked: ReadonlyArray<LockedLaw> | undefined;
  readonly kindOf: (pkg: string) => StarshipKind | undefined;
};

export type LawsSummary = {
  readonly total: number;
  readonly locked: number;
  readonly added: number;
  readonly changed: number;
  readonly removed: number;
};

export type LawsReport = {
  readonly repo: string;
  readonly lockFile: string | undefined;
  readonly views: ReadonlyArray<LawView>;
  readonly pendingOnly: boolean;
  readonly pendingElsewhere: number;
  readonly maxStatementChars: number | undefined;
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

const ORACLE_SUFFIX = /\.oracle\.test\.[cm]?[jt]sx?$/i;

function lawGroup(file: string): string {
  return basename(file).replace(ORACLE_SUFFIX, "");
}

export function packageSlug(name: string): string {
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
  const drifted = new Set(lawBodyDrift(input.locked ?? [], input.laws).map((law) => law.id));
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
    bodyChanged: drifted.has(law.id),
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
    bodyChanged: false,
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

export function isPending(view: LawView): boolean {
  return view.status === "added" || view.status === "changed" || view.status === "removed";
}

export function placeOf(view: LawView): string {
  return `${view.file ?? ""}:${view.line ?? 1}`;
}

export function summarizeLaws(views: ReadonlyArray<LawView>): LawsSummary {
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

export function pendingOf(summary: LawsSummary): number {
  return summary.added + summary.changed + summary.removed;
}

export function layerName(kind: StarshipKind | undefined): string {
  return kind === undefined ? UNDECLARED : kind.toUpperCase();
}

export function packageBefore(view: LawView): string | undefined {
  return view.before === undefined || view.before.package === view.package
    ? undefined
    : view.before.package;
}

type LawReview = { readonly statement: TextChange; readonly limits: TextChange };

export function reviewLaw(view: LawView): LawReview {
  if (view.status === "removed") {
    return { statement: changeOf(view.statement), limits: changeOf(view.limits) };
  }
  const { before } = view;
  return {
    statement: changeOf(before?.statement, view.statement),
    limits: changeOf(before?.limits, view.limits),
  };
}

export function statementSize(view: LawView, cap: number | undefined): string {
  const size = view.statement.length;
  if (view.status === "removed") {
    return `${size} chars`;
  }
  const change = size - (view.before?.statement.length ?? size);
  const delta = change === 0 ? "" : ` (${change > 0 ? "+" : ""}${change})`;
  return `${size}${cap === undefined ? "" : `/${cap}`} chars${delta}`;
}
