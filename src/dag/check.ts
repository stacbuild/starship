import { realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  CompiledPolicy,
  CompiledWorkspace,
  PolicyFinding,
  RuleMeta,
  StarshipConfig,
} from "../core/index.ts";
import {
  compilePolicy,
  CORE_RULE_META,
  evaluateDependency,
  evaluateWorkspaces,
  evaluateZones,
  uiServerOf,
} from "../core/index.ts";
import { Array, Function, Order, Result, String } from "effect";
import { loadStarshipConfig, STARSHIP_CONFIG_FILE } from "./config.ts";
import { findCycles, MAX_REPORTED_CYCLES } from "./cycles.ts";
import type { DagRuleId } from "./meta.ts";
import { DAG_RULE_META } from "./meta.ts";
import { resolveDependency } from "./resolve.ts";
import type { DependencyField, DiscoveredWorkspace } from "./workspaces.ts";
import { DEPENDENCY_FIELDS, discoverWorkspaces, isProductionField } from "./workspaces.ts";

export type DagEdge = {
  readonly from: string;
  readonly to: string;
  readonly field: DependencyField;
};

export type DagFinding = {
  readonly rule: string;
  readonly file: string;
  readonly detail: string;
  readonly meta: RuleMeta;
  readonly edge?: DagEdge;
};

export type DagWorkspace = CompiledWorkspace | { readonly name: string; readonly dir: string };

export type DagReport = {
  readonly workspaces: ReadonlyArray<DagWorkspace>;
  readonly edges: ReadonlyArray<DagEdge>;
  readonly cycles: ReadonlyArray<ReadonlyArray<string>>;
  readonly cyclesTruncated: boolean;
  readonly findings: ReadonlyArray<DagFinding>;
  readonly policy?: CompiledPolicy;
};

function dagFinding(rule: DagRuleId, file: string, detail: string): DagFinding {
  return { rule, file, detail, meta: DAG_RULE_META[rule] };
}

function fromPolicy(finding: PolicyFinding, file: string): DagFinding {
  const base = {
    rule: finding.rule,
    file: String.replace(/^\.\//, "")(finding.file ?? file),
    detail: finding.detail,
  };
  return finding.edge === undefined
    ? { ...base, meta: finding.meta }
    : { ...base, meta: finding.meta, edge: finding.edge };
}

function serverPathsProblems(
  root: string,
  workspace: CompiledWorkspace,
  patterns: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const cwd = join(root, workspace.dir);
  return Array.flatMap(patterns, (pattern) => {
    const normalized = String.replace(
      /\/+$/,
      "",
    )(String.replace(/^\.\//, "")(String.replaceAll("\\", "/")(pattern)));
    const globs = [new Bun.Glob(normalized), new Bun.Glob(`${normalized}/**`)];
    for (const glob of globs) {
      for (const file of glob.scanSync({ cwd, onlyFiles: true })) {
        if (!String.split(String.replaceAll("\\", "/")(file), "/").includes("node_modules")) {
          return [];
        }
      }
    }
    return [`ui.serverPaths entry "${pattern}" matches no file in ${workspace.dir}`];
  });
}

function canonicalPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function fieldOrder(field: DependencyField): number {
  return DEPENDENCY_FIELDS.indexOf(field);
}

type UniqueWorkspaces = {
  readonly nodes: ReadonlyMap<string, DiscoveredWorkspace>;
  readonly findings: ReadonlyArray<DagFinding>;
};

function unique(workspaces: ReadonlyArray<DiscoveredWorkspace>): UniqueWorkspaces {
  const nodes = new Map<string, DiscoveredWorkspace>();
  const findings: Array<DagFinding> = [];
  for (const workspace of workspaces) {
    const existing = nodes.get(workspace.name);
    if (existing === undefined) {
      nodes.set(workspace.name, workspace);
    } else {
      findings.push(
        dagFinding(
          "starship/duplicate-name",
          workspace.packageJson,
          `package name "${workspace.name}" is also declared by ${existing.packageJson}`,
        ),
      );
    }
  }
  return { nodes, findings };
}

function summaryOf(workspace: DiscoveredWorkspace) {
  return { name: workspace.name, dir: workspace.dir, exports: [...workspace.exports.keys()] };
}

const localeOrder: Order.Order<string> = (a, b) => String.localeCompare(b)(a);

const workspaceOrder = Order.mapInput(localeOrder, (workspace: DagWorkspace) => workspace.name);

const edgeOrder = Order.combine(
  Order.mapInput(localeOrder, (edge: DagEdge) => edge.from),
  Order.combine(
    Order.mapInput(Order.Number, (edge: DagEdge) => fieldOrder(edge.field)),
    Order.mapInput(localeOrder, (edge: DagEdge) => edge.to),
  ),
);

export const checkDag: {
  (config?: StarshipConfig): (root: string) => DagReport;
  (root: string, config?: StarshipConfig): DagReport;
} = Function.dual(
  (args) => typeof args[0] === "string",
  (root: string, config?: StarshipConfig): DagReport => {
    const discovery = discoverWorkspaces(root);
    const loaded = config === undefined ? loadStarshipConfig(root) : Result.succeed(config);
    const { nodes, findings: duplicates } = unique(discovery.workspaces);
    const findings: Array<DagFinding> = [
      ...Array.map(discovery.problems, (problem) =>
        dagFinding("starship/workspace-manifest", problem.file, problem.detail),
      ),
      ...duplicates,
      ...(Result.isFailure(loaded)
        ? [dagFinding("starship/config", STARSHIP_CONFIG_FILE, loaded.failure)]
        : []),
    ];
    const policy = Result.isSuccess(loaded)
      ? compilePolicy(loaded.success, Array.map([...nodes.values()], summaryOf))
      : undefined;
    const packageJsonOf = (name: string): string =>
      nodes.get(name)?.packageJson ?? STARSHIP_CONFIG_FILE;

    if (policy !== undefined) {
      findings.push(
        ...Array.map([...evaluateWorkspaces(policy), ...evaluateZones(policy)], (finding) =>
          fromPolicy(finding, STARSHIP_CONFIG_FILE),
        ),
      );
      for (const workspace of policy.workspaces) {
        for (const detail of serverPathsProblems(
          root,
          workspace,
          uiServerOf(workspace)?.serverPaths ?? [],
        )) {
          findings.push(dagFinding("starship/ui-server-paths", STARSHIP_CONFIG_FILE, detail));
        }
      }
    }

    const names = new Set(nodes.keys());
    const byCanonicalDir = new Map(
      Array.map(
        [...nodes.values()],
        (workspace) => [workspace.canonicalDir, workspace.name] as const,
      ),
    );
    const edges = new Map<string, DagEdge>();
    const graph = new Map<string, Array<string>>();
    for (const from of nodes.values()) {
      graph.set(from.name, []);
      for (const dependency of from.dependencies) {
        const resolved = resolveDependency(dependency, {
          names,
          byCanonicalDir,
          canonicalize: (path) => canonicalPath(resolve(root, from.dir, path)),
        });
        if (resolved.kind === "missing") {
          findings.push(
            dagFinding(
              "starship/unknown-dependency",
              from.packageJson,
              `${dependency.field} names "${resolved.name}" with "${dependency.spec}", but no workspace has that name`,
            ),
          );
          continue;
        }
        const to = resolved.kind === "workspace" ? resolved.name : dependency.name;
        if (resolved.kind === "workspace") {
          edges.set(`${from.name}\0${dependency.field}\0${to}`, {
            from: from.name,
            to,
            field: dependency.field,
          });
          if (isProductionField(dependency.field)) {
            graph.get(from.name)?.push(to);
          }
        }
        const found =
          policy === undefined
            ? undefined
            : evaluateDependency(policy, { from: from.name, to, field: dependency.field });
        if (found !== undefined) {
          findings.push(fromPolicy(found, from.packageJson));
        }
      }
    }

    const { cycles, truncated } = findCycles(graph);
    for (const cycle of cycles) {
      findings.push({
        rule: "starship/cycle",
        file: packageJsonOf(cycle[0] ?? ""),
        detail: `production dependency cycle: ${Array.join(cycle, " -> ")}`,
        meta: CORE_RULE_META["starship/cycle"],
      });
    }
    if (truncated) {
      findings.push({
        rule: "starship/cycle",
        file: "package.json",
        detail: `more than ${MAX_REPORTED_CYCLES} production dependency cycles; only the first ${MAX_REPORTED_CYCLES} are listed`,
        meta: CORE_RULE_META["starship/cycle"],
      });
    }

    const declared = new Map(
      Array.map(policy?.workspaces ?? [], (workspace) => [workspace.name, workspace]),
    );
    const report: DagReport = {
      workspaces: Array.sort(
        Array.map(
          [...nodes.values()],
          (node): DagWorkspace => declared.get(node.name) ?? { name: node.name, dir: node.dir },
        ),
        workspaceOrder,
      ),
      edges: Array.sort([...edges.values()], edgeOrder),
      cycles,
      cyclesTruncated: truncated,
      findings,
    };
    return policy === undefined ? report : { ...report, policy };
  },
);
