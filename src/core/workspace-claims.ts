import { Array, Option } from "effect";
import { CORE_RULE_META } from "./diagnostics.ts";
import type { PolicyFinding } from "./diagnostics.ts";
import type { CompiledWorkspace } from "./schema.ts";

type Workspaces = ReadonlyArray<CompiledWorkspace>;

function claimFinding(
  rule: "starship/db-unique-owner" | "starship/features-from",
  { dir }: CompiledWorkspace,
  detail: string,
): PolicyFinding {
  return { rule, file: `${dir}/package.json`, detail, meta: CORE_RULE_META[rule] };
}

export function duplicateOwners(workspaces: Workspaces): ReadonlyArray<PolicyFinding> {
  const owners = new Map<string, CompiledWorkspace>();
  const findings: Array<PolicyFinding> = [];
  for (const workspace of workspaces) {
    const db = workspace.db;
    if (db === undefined) {
      continue;
    }
    const owner = owners.get(db);
    if (owner === undefined) {
      owners.set(db, workspace);
    } else {
      findings.push(
        claimFinding(
          "starship/db-unique-owner",
          workspace,
          `${workspace.name} declares db slice "${db}", which ${owner.name} already owns`,
        ),
      );
    }
  }
  return findings;
}

function featureSourceProblem(
  { name, featuresFrom }: CompiledWorkspace,
  workspaces: Workspaces,
): string | undefined {
  if (featuresFrom === undefined) {
    return undefined;
  }
  if (featuresFrom === name) {
    return `${name} names itself in featuresFrom`;
  }
  const source = Option.getOrUndefined(
    Array.findFirst(workspaces, (workspace) => workspace.name === featuresFrom),
  );
  if (source === undefined) {
    return `${name} has featuresFrom ${featuresFrom}, which is not a declared workspace`;
  }
  return source.featuresFrom === undefined
    ? undefined
    : `${name} has featuresFrom ${featuresFrom}, which has featuresFrom ${source.featuresFrom}`;
}

export function featureSourceFindings(workspaces: Workspaces): ReadonlyArray<PolicyFinding> {
  return Array.flatMap(workspaces, (workspace) => {
    const problem = featureSourceProblem(workspace, workspaces);
    return problem === undefined
      ? []
      : [claimFinding("starship/features-from", workspace, problem)];
  });
}
