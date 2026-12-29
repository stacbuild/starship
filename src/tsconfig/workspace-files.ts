import { Array, Function, Predicate } from "effect";
import type { CompiledPolicy, StarshipConfig } from "../core/index.ts";
import { compilePolicy, matchGlobWithin, packLayers } from "../core/index.ts";
import { discoverWorkspaces, listRepoFiles, ownerDir } from "../dag/index.ts";

type WorkspaceFiles = {
  readonly workspace: CompiledPolicy["workspaces"][number];
  readonly files: ReadonlyArray<string>;
};

type DeclaredFiles = {
  readonly workspaces: ReadonlyArray<WorkspaceFiles>;
  readonly excluded: (file: string) => boolean;
};

export const declaredFiles: {
  (config: StarshipConfig, files?: ReadonlyArray<string>): (root: string) => DeclaredFiles;
  (root: string, config: StarshipConfig, files?: ReadonlyArray<string>): DeclaredFiles;
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  (
    root: string,
    config: StarshipConfig,
    files: ReadonlyArray<string> = listRepoFiles(root),
  ): DeclaredFiles => {
    const exclude = packLayers(config).tsconfig?.exclude ?? [];
    const discovered = discoverWorkspaces(root).workspaces;
    const dirs = Array.map(discovered, (workspace) => workspace.dir);
    const owned = new Map<string, Array<string>>();
    for (const file of files) {
      const owner = ownerDir(dirs, file);
      if (owner !== undefined) {
        const list = owned.get(owner) ?? [];
        list.push(file);
        owned.set(owner, list);
      }
    }
    return {
      workspaces: Array.map(
        compilePolicy(
          config,
          Array.map(discovered, ({ name, dir }) => ({ name, dir })),
        ).workspaces,
        (workspace) => ({ workspace, files: owned.get(workspace.dir) ?? [] }),
      ),
      excluded: (file) => Array.some(exclude, (pattern) => matchGlobWithin(pattern, file)),
    };
  },
);
