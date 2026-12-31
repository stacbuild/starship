import { Array, Function, Option, Order, String } from "effect";
import { basename } from "node:path";
import type { StarshipKind } from "../core/index.ts";
import { changeOf, visibleText } from "./law-diff.ts";
import type { TextChange } from "./law-diff.ts";
import type { LockedLaw, OracleLawRecord, OracleLockDiff } from "./lock.ts";
import { diffOracleLock, lawBodyDrift, NO_FEATURE } from "./lock.ts";

export type LawStatus = "locked" | "added" | "changed" | "removed" | "unlocked";

type FeatureInfo = {
  readonly slug: string;
  readonly name: string;
  readonly summary: string;
};

export type PackageFeatures = ReadonlyMap<string, ReadonlyMap<string, FeatureInfo>>;

export type LawView = {
  readonly id: string;
  readonly package: string;
  readonly feature: string | undefined;
  readonly featureInfo: FeatureInfo | undefined;
  readonly byFeature: boolean;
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
  readonly features?: PackageFeatures | undefined;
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

const REMOVED_GROUP = "(no longer in an oracle file)";

const UNDECLARED = "UNDECLARED";

const ORACLE_SUFFIX = /\.oracle\.test\.[cm]?[jt]sx?$/i;

function lawGroup(file: string): string {
  return String.replace(ORACLE_SUFFIX, "")(basename(file));
}

export function packageSlug(name: string): string {
  return String.slice(Option.getOrElse(String.lastIndexOf("/")(name), () => -1) + 1)(name);
}

export const matchesPackage: {
  (filter: string): (name: string) => boolean;
  (name: string, filter: string): boolean;
} = Function.dual(
  2,
  (name: string, filter: string): boolean => name === filter || packageSlug(name) === filter,
);

function statusOf(id: string, diff: OracleLockDiff | undefined): LawStatus {
  if (diff === undefined) {
    return "unlocked";
  }
  if (Array.some(diff.added, (law) => law.id === id)) {
    return "added";
  }
  return Array.some(diff.changed, (change) => change.after.id === id) ? "changed" : "locked";
}

export function lawViews(input: LawsInput): ReadonlyArray<LawView> {
  const diff = input.locked === undefined ? undefined : diffOracleLock(input.locked, input.laws);
  const changed = new Map(
    Array.map(diff?.changed ?? [], (change) => [change.after.id, change.before]),
  );
  const drifted = new Set(Array.map(lawBodyDrift(input.locked ?? [], input.laws), (law) => law.id));
  const tagged = new Set(
    Array.flatMap([...input.laws, ...(diff?.removed ?? [])], (law) =>
      law.feature === undefined ? [] : [law.package],
    ),
  );
  const featureFields = (law: LockedLaw) => ({
    feature: law.feature,
    featureInfo: input.features?.get(law.package)?.get(law.feature ?? ""),
    byFeature: tagged.has(law.package),
  });
  const current = Array.map(input.laws, (law): LawView => ({
    id: law.id,
    package: law.package,
    ...featureFields(law),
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
  const removed = Array.map(diff?.removed ?? [], (law): LawView => ({
    id: law.id,
    package: law.package,
    ...featureFields(law),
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
  return Array.sort(
    [...current, ...removed],
    Order.make<LawView>((left, right) => {
      const diff = byPlace(left, right);
      return diff < 0 ? -1 : diff > 0 ? 1 : 0;
    }),
  );
}

function layerRank(kind: StarshipKind | undefined): number {
  const rank = kind === undefined ? -1 : LAYERS.indexOf(kind);
  return rank < 0 ? LAYERS.length : rank;
}

function featureRank(view: LawView): number {
  if (view.feature !== undefined) {
    return 0;
  }
  return view.status === "removed" ? 2 : 1;
}

function byPlace(a: LawView, b: LawView): number {
  return (
    layerRank(a.kind) - layerRank(b.kind) ||
    String.localeCompare(b.package)(a.package) ||
    featureRank(a) - featureRank(b) ||
    String.localeCompare(b.feature ?? "")(a.feature ?? "") ||
    Number(a.status === "removed") - Number(b.status === "removed") ||
    String.localeCompare(b.group ?? "")(a.group ?? "") ||
    (a.line ?? 0) - (b.line ?? 0) ||
    String.localeCompare(b.id)(a.id)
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
    Array.filter(views, (view) => view.status === status).length;
  return {
    total: Array.filter(views, (view) => view.status !== "removed").length,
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
  return kind === undefined ? UNDECLARED : String.toUpperCase(kind);
}

export function packageBefore(view: LawView): string | undefined {
  return view.before === undefined || view.before.package === view.package
    ? undefined
    : view.before.package;
}

export function featureBefore(
  view: LawView,
): { readonly from: string; readonly to: string } | undefined {
  return view.before === undefined || view.before.feature === view.feature
    ? undefined
    : {
        from: visibleText(view.before.feature ?? NO_FEATURE),
        to: visibleText(view.feature ?? NO_FEATURE),
      };
}

export type LawSection = {
  readonly title: string;
  readonly slug: string | undefined;
  readonly count: string | undefined;
  readonly summary: string | undefined;
  readonly views: Array.NonEmptyReadonlyArray<LawView>;
};

function sectionKey(view: LawView): string {
  if (view.feature !== undefined) {
    return view.feature;
  }
  if (view.status === "removed") {
    return REMOVED_GROUP;
  }
  return view.byFeature ? NO_FEATURE : (view.group ?? REMOVED_GROUP);
}

export function lawSections(views: ReadonlyArray<LawView>): ReadonlyArray<LawSection> {
  if (!Array.isReadonlyArrayNonEmpty(views)) {
    return [];
  }
  return Array.map(
    Array.groupWith(views, (a, b) => a.package === b.package && sectionKey(a) === sectionKey(b)),
    (group): LawSection => {
      const [{ feature, featureInfo }] = group;
      const summary = visibleText(featureInfo?.summary ?? "");
      const title = visibleText(featureInfo?.name ?? sectionKey(group[0]));
      if (feature === undefined) {
        return { title, slug: undefined, count: undefined, summary: undefined, views: group };
      }
      return {
        title,
        slug: featureInfo === undefined ? undefined : visibleText(feature),
        count: `${group.length} law${group.length === 1 ? "" : "s"}`,
        summary: String.isEmpty(summary) ? undefined : summary,
        views: group,
      };
    },
  );
}

type LawReview = { readonly statement: TextChange; readonly limits: TextChange };

export function reviewLaw(view: LawView): LawReview {
  if (view.status === "removed") {
    return {
      statement: changeOf(view.statement, undefined),
      limits: changeOf(view.limits, undefined),
    };
  }
  const { before } = view;
  return {
    statement: changeOf(before?.statement, view.statement),
    limits: changeOf(before?.limits, view.limits),
  };
}

export const statementSize: {
  (cap: number | undefined): (view: LawView) => string;
  (view: LawView, cap: number | undefined): string;
} = Function.dual(2, (view: LawView, cap: number | undefined): string => {
  const size = view.statement.length;
  if (view.status === "removed") {
    return `${size} chars`;
  }
  const change = size - (view.before?.statement.length ?? size);
  const delta = change === 0 ? "" : ` (${change > 0 ? "+" : ""}${change})`;
  return `${size}${cap === undefined ? "" : `/${cap}`} chars${delta}`;
});
