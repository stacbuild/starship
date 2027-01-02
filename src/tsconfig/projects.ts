import { Array, Function, Order, Predicate } from "effect";
import { basename, posix } from "node:path";
import type { StarshipConfig } from "../core/index.ts";
import type { CheckTsconfigsOptions } from "./check.ts";
import { tsconfigResolver } from "./resolve.ts";
import { declaredFiles } from "./workspace-files.ts";

const PROJECT_FILE = "tsconfig.json";

export const typecheckProjects: {
  (
    config: StarshipConfig,
    options?: CheckTsconfigsOptions,
  ): (root: string) => ReadonlyArray<string>;
  (root: string, config: StarshipConfig, options?: CheckTsconfigsOptions): ReadonlyArray<string>;
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  (
    root: string,
    config: StarshipConfig,
    options: CheckTsconfigsOptions = {},
  ): ReadonlyArray<string> => {
    const { workspaces, excluded } = declaredFiles(root, config, options.files);
    const files = Array.filter(
      Array.flatMap(workspaces, (entry) => entry.files),
      (file) => !excluded(file),
    );
    const known = new Set(files);
    const resolveTsconfig = tsconfigResolver(root);
    const pending = Array.filter(files, (file) => basename(file) === PROJECT_FILE);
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
        pending.push(
          ...Array.filter([target, posix.join(target, PROJECT_FILE)], (path) => known.has(path)),
        );
      }
    }
    return Array.sort(projects, Order.String);
  },
);
