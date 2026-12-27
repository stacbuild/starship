import type { CompiledPolicy, FileBudget, FileSizePack, StarshipKind } from "../../core/index.ts";
import { SHELL_KINDS } from "../../core/index.ts";

const DEFAULT_APP_MAX_LINES = 350;

const DEFAULT_PACKAGE_MAX_LINES = 500;

const DEFAULT_ENTRY_MAX_LINES = 50;

const ENTRY_FILES: ReadonlyArray<string> = ["src/index.ts", "src/index.tsx"];

type LineBudget = { readonly max: number; readonly paths: ReadonlyArray<string> };

export function fileBudgets(
  pack: FileSizePack,
  policy: CompiledPolicy,
): ReadonlyArray<LineBudget | FileBudget> {
  const under = (isShell: boolean, paths: ReadonlyArray<string>): ReadonlyArray<string> => {
    const ofKind = (kind: StarshipKind): boolean => SHELL_KINDS.includes(kind) === isShell;
    return policy.workspaces.flatMap(({ kind, dir }) =>
      ofKind(kind) ? paths.map((path) => (dir === "." ? path : `${dir}/${path}`)) : [],
    );
  };
  return [
    { max: DEFAULT_PACKAGE_MAX_LINES, paths: under(false, ["src/**"]) },
    { max: DEFAULT_APP_MAX_LINES, paths: under(true, ["src/**"]) },
    { max: DEFAULT_ENTRY_MAX_LINES, paths: under(true, ENTRY_FILES) },
    ...(pack.budgets ?? []),
  ].filter(({ paths }) => paths.length > 0);
}
