import { basename, posix } from "node:path";
import type { StarshipConfig } from "../core/index.ts";
import type { CheckTsconfigsOptions } from "./check.ts";
import { tsconfigResolver } from "./resolve.ts";
import { declaredFiles } from "./workspace-files.ts";

const PROJECT_FILE = "tsconfig.json";

export function typecheckProjects(
  root: string,
  config: StarshipConfig,
  options: CheckTsconfigsOptions = {},
): ReadonlyArray<string> {
  const { workspaces, excluded } = declaredFiles(root, config, options.files);
  const files = workspaces.flatMap((entry) => entry.files).filter((file) => !excluded(file));
  const known = new Set(files);
  const resolveTsconfig = tsconfigResolver(root);
  const pending = files.filter((file) => basename(file) === PROJECT_FILE);
  const seen = new Set<string>();
  const projects: Array<string> = [];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    const resolved = resolveTsconfig(file);
    if ("error" in resolved) {
      projects.push(file);
      continue;
    }
    if (!resolved.isSolution) {
      projects.push(file);
    }
    for (const reference of resolved.references) {
      const target = posix.join(posix.dirname(file), reference);
      pending.push(...[target, posix.join(target, PROJECT_FILE)].filter((path) => known.has(path)));
    }
  }
  return projects.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
