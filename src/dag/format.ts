import type { StarshipKind } from "../core/index.ts";
import { isUiLibrary, StarshipKind as Kinds, uiServerOf } from "../core/index.ts";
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
    parts.push(`ui.serverPaths ${JSON.stringify(server.serverPaths)}`);
  }
  if (isUiLibrary(workspace)) {
    parts.push("ui.library");
  }
  return parts.join(", ");
}

type KindGroup = {
  readonly title: string;
  readonly workspaces: ReadonlyArray<DagWorkspace>;
};

function groupByKind(report: DagReport): ReadonlyArray<KindGroup> {
  const groups: Array<KindGroup> = [];
  const byKind = (kind: StarshipKind | undefined): ReadonlyArray<DagWorkspace> =>
    report.workspaces.filter((workspace) => kindOf(workspace) === kind);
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

function productionTargets(report: DagReport, name: string): ReadonlyArray<string> {
  return [
    ...new Set(
      report.edges
        .filter((edge) => edge.from === name && isProductionField(edge.field))
        .map((edge) => edge.to),
    ),
  ].toSorted((a, b) => a.localeCompare(b));
}

export function summarizeDag(report: DagReport): string {
  const productionEdges = report.workspaces.reduce(
    (total, workspace) => total + productionTargets(report, workspace.name).length,
    0,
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
  const byName = new Map(report.workspaces.map((workspace) => [workspace.name, workspace]));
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
    lines.push("", `cycle: ${cycle.join(" -> ")}`);
  }
  return `${lines.join("\n")}\n`;
}

const MERMAID_RESERVED = new Set(['"', "#", "<", ">"]);

function mermaidChar(char: string): string {
  const code = char.charCodeAt(0);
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
  const ids = new Map(report.workspaces.map((workspace, index) => [workspace.name, `w${index}`]));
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
  return `${lines.join("\n")}\n`;
}

export function formatDag(report: DagReport, format: DagFormat): string {
  switch (format) {
    case "json":
      return `${JSON.stringify(
        {
          workspaces: report.workspaces,
          edges: report.edges,
          cycles: report.cycles,
          cyclesTruncated: report.cyclesTruncated,
          findings: report.findings,
        },
        null,
        2,
      )}\n`;
    case "mermaid":
      return formatMermaid(report);
    case "text":
      return formatText(report);
  }
}
