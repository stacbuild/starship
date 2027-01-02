import { Array, Function, Option, Result, Schema, String } from "effect";
import type { Order } from "effect";
import type { StarshipKind } from "../core/index.ts";
import { isServiceOnly, isUiLibrary, StarshipKind as Kinds, uiServerOf } from "../core/index.ts";
import type { DagReport, DagWorkspace } from "./check.ts";
import { isProductionField } from "./workspaces.ts";

export type DagFormat = "text" | "json" | "mermaid";

function kindOf(workspace: DagWorkspace): StarshipKind | undefined {
  return "kind" in workspace ? workspace.kind : undefined;
}

function traits(workspace: DagWorkspace): string {
  if (!("kind" in workspace)) {
    return "undeclared";
  }
  const parts: Array<string> = [workspace.kind];
  if (workspace.db !== undefined) {
    parts.push(`db "${workspace.db}"`);
  }
  const server = uiServerOf(workspace);
  if (server !== undefined) {
    parts.push(
      `ui.serverPaths ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(server.serverPaths))}`,
    );
  }
  if (isUiLibrary(workspace)) {
    parts.push("ui.library");
  }
  if (isServiceOnly(workspace)) {
    parts.push("platform.serviceOnly");
  }
  return Array.join(parts, ", ");
}

type KindGroup = {
  readonly title: string;
  readonly workspaces: ReadonlyArray<DagWorkspace>;
};

function groupByKind(report: DagReport): ReadonlyArray<KindGroup> {
  const groups: Array<KindGroup> = [];
  const byKind = (kind: StarshipKind | undefined): ReadonlyArray<DagWorkspace> =>
    Array.filter(report.workspaces, (workspace) => kindOf(workspace) === kind);
  for (const kind of Kinds.literals) {
    const workspaces = byKind(kind);
    if (workspaces.length > 0) {
      groups.push({ title: kind, workspaces });
    }
  }
  const undeclared = byKind(undefined);
  if (undeclared.length > 0) {
    groups.push({ title: "undeclared", workspaces: undeclared });
  }
  return groups;
}

const localeOrder: Order.Order<string> = (a, b) => String.localeCompare(b)(a);

function productionTargets(report: DagReport, name: string): ReadonlyArray<string> {
  return Array.sort(
    [
      ...new Set(
        Array.map(
          Array.filter(report.edges, (edge) => edge.from === name && isProductionField(edge.field)),
          (edge) => edge.to,
        ),
      ),
    ],
    localeOrder,
  );
}

export function summarizeDag(report: DagReport): string {
  const productionEdges = Array.reduce(
    report.workspaces,
    0,
    (total, workspace) => total + productionTargets(report, workspace.name).length,
  );
  const cycles =
    report.cycles.length === 0
      ? "acyclic"
      : report.cyclesTruncated
        ? `more than ${report.cycles.length} cycle(s)`
        : `${report.cycles.length} cycle(s)`;
  return `${report.workspaces.length} workspace(s), ${productionEdges} production edge(s), ${cycles}`;
}

function formatText(report: DagReport): string {
  const byName = new Map(Array.map(report.workspaces, (workspace) => [workspace.name, workspace]));
  const lines: Array<string> = [`Workspace DAG: ${summarizeDag(report)}`];
  for (const group of groupByKind(report)) {
    lines.push("", group.title);
    for (const workspace of group.workspaces) {
      lines.push(`  ${workspace.name} (${workspace.dir}; ${traits(workspace)})`);
      for (const target of productionTargets(report, workspace.name)) {
        const targetWorkspace = byName.get(target);
        const label = targetWorkspace === undefined ? "" : ` [${traits(targetWorkspace)}]`;
        lines.push(`    -> ${target}${label}`);
      }
    }
  }
  for (const cycle of report.cycles) {
    lines.push("", `cycle: ${Array.join(cycle, " -> ")}`);
  }
  return `${Array.join(lines, "\n")}\n`;
}

const MERMAID_RESERVED = new Set(['"', "#", "<", ">"]);

function mermaidChar(char: string): string {
  const code = Option.getOrElse(String.charCodeAt(0)(char), () => Number.NaN);
  return MERMAID_RESERVED.has(char) || code < 0x20 || code === 0x7f ? `#${code};` : char;
}

export function mermaidLabel(text: string): string {
  let escaped = "";
  for (const char of text) {
    escaped += mermaidChar(char);
  }
  return `"${escaped}"`;
}

function formatMermaid(report: DagReport): string {
  const ids = new Map(
    Array.map(report.workspaces, (workspace, index) => [workspace.name, `w${index}`]),
  );
  const lines: Array<string> = ["graph TD"];
  for (const group of groupByKind(report)) {
    lines.push(`  subgraph kind_${group.title}[${mermaidLabel(group.title)}]`);
    for (const workspace of group.workspaces) {
      lines.push(`    ${ids.get(workspace.name) ?? ""}[${mermaidLabel(workspace.name)}]`);
    }
    lines.push("  end");
  }
  for (const workspace of report.workspaces) {
    for (const target of productionTargets(report, workspace.name)) {
      lines.push(`  ${ids.get(workspace.name) ?? ""} --> ${ids.get(target) ?? ""}`);
    }
  }
  return `${Array.join(lines, "\n")}\n`;
}

export const formatDag: {
  (format: DagFormat): (report: DagReport) => string;
  (report: DagReport, format: DagFormat): string;
} = Function.dual(2, (report: DagReport, format: DagFormat): string => {
  switch (format) {
    case "json":
      return `${Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))({
          workspaces: report.workspaces,
          edges: report.edges,
          cycles: report.cycles,
          cyclesTruncated: report.cyclesTruncated,
          findings: report.findings,
        }),
      )}\n`;
    case "mermaid":
      return formatMermaid(report);
    case "text":
      return formatText(report);
  }
});
