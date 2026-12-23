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

export function declaredFiles(
  root: string,
  config: StarshipConfig,
  files: ReadonlyArray<string> = listRepoFiles(root),
): DeclaredFiles {
  const exclude = packLayers(config).tsconfig?.exclude ?? [];
  const discovered = discoverWorkspaces(root).workspaces;
  const dirs = discovered.map((workspace) => workspace.dir);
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
    workspaces: compilePolicy(
      config,
      discovered.map(({ name, dir }) => ({ name, dir })),
    ).workspaces.map((workspace) => ({ workspace, files: owned.get(workspace.dir) ?? [] })),
    excluded: (file) => exclude.some((pattern) => matchGlobWithin(pattern, file)),
  };
}
