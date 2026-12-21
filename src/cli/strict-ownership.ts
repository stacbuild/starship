import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Result } from "effect";
import type {
  CompiledPolicy,
  CompiledWorkspace,
  StarshipConfig,
  StrictOwnership,
} from "../core/index.ts";
import { isProductionFile, strictOwnershipOf } from "../core/index.ts";
import { holds, listRepoFiles, ownerDir } from "../dag/index.ts";
import type { AdapterLockOptions } from "../lint/index.ts";
import { evaluateAdapterLocks } from "../lint/index.ts";
import { sunsetOwnershipWaivers } from "../sunset/index.ts";
import { ioWallsOf, sunsetsFileOf } from "./packs.ts";

const ADAPTER_DIRS: ReadonlyArray<string> = ["src/repo/", "src/http/"];

const GLOB_SEGMENT = /[*?[\]{}!]/;

function literalPrefix(path: string): string {
  const segments = path.split("/");
  const stop = segments.findIndex((segment) => GLOB_SEGMENT.test(segment));
  return (stop === -1 ? segments : segments.slice(0, stop)).join("/");
}

function workspaceRelative(dir: string, file: string): string {
  return dir === "." ? file : file.slice(dir.length + 1);
}

export function ownershipWaiversOf(
  dir: string,
  dirs: ReadonlyArray<string>,
  waivers: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return waivers.flatMap((path) => {
    if (dir !== "." && (path === dir || dir.startsWith(`${path}/`))) {
      return ["**"];
    }
    const prefix = literalPrefix(path);
    return holds(dir, path) && ownerDir(dirs, prefix.length === 0 ? "." : prefix) === dir
      ? [workspaceRelative(dir, path)]
      : [];
  });
}

function passingAdapters(
  root: string,
  dir: string,
  owned: ReadonlyArray<string>,
  options: AdapterLockOptions,
): ReadonlyArray<string> {
  return owned.flatMap((file) => {
    const relative = workspaceRelative(dir, file);
    return ADAPTER_DIRS.some((adapter) => relative.startsWith(adapter)) &&
      isProductionFile(relative) &&
      evaluateAdapterLocks(readFileSync(join(root, file), "utf8"), relative, options).passes
      ? [relative]
      : [];
  });
}

function adapterOptions(config: StarshipConfig, policy: CompiledPolicy): AdapterLockOptions {
  const ioWalls = ioWallsOf(config);
  return {
    databasePackage: policy.database?.package,
    ormPackages: policy.ormPackages,
    httpPackages: ioWalls?.httpPackages,
    maxBranches: ioWalls?.adapters?.maxBranches,
    maxFileBranches: ioWalls?.adapters?.maxFileBranches,
  };
}

function readOwnershipWaivers(
  root: string,
  config: StarshipConfig,
): Result.Result<ReadonlyArray<string>, string> {
  const file = sunsetsFileOf(config);
  if (file === undefined) {
    return Result.succeed([]);
  }
  try {
    return Result.succeed(sunsetOwnershipWaivers(root, file));
  } catch (error) {
    return Result.fail(error instanceof Error ? error.message : String(error));
  }
}

const hasAdapters = (workspace: CompiledWorkspace): boolean =>
  workspace.kind === "domain" || workspace.kind === "vendor";

export function strictPackagesOf(
  root: string,
  config: StarshipConfig,
  policy: CompiledPolicy,
): Result.Result<ReadonlyMap<string, StrictOwnership>, string> {
  const strict = policy.workspaces.flatMap((workspace) => {
    const ownership = strictOwnershipOf(config, workspace);
    return ownership === undefined ? [] : [{ workspace, ownership }];
  });
  if (strict.length === 0) {
    return Result.succeed(new Map());
  }
  const waivers = readOwnershipWaivers(root, config);
  if (Result.isFailure(waivers)) {
    return Result.fail(waivers.failure);
  }
  const dirs = policy.workspaces.map((workspace) => workspace.dir);
  const files = strict.some(({ workspace }) => hasAdapters(workspace)) ? listRepoFiles(root) : [];
  const options = adapterOptions(config, policy);
  return Result.succeed(
    new Map(
      strict.map(({ workspace, ownership }) => {
        const owned = hasAdapters(workspace)
          ? files.filter((file) => ownerDir(dirs, file) === workspace.dir)
          : [];
        const exclude = [
          ...ownership.exclude,
          ...passingAdapters(root, workspace.dir, owned, options),
          ...ownershipWaiversOf(workspace.dir, dirs, waivers.success),
        ];
        return [workspace.name, { exclude: [...new Set(exclude)] }] as const;
      }),
    ),
  );
}
