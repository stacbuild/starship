import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Result } from "effect";
import type { CompiledPolicy, CompiledWorkspace, StarshipConfig } from "../core/index.ts";
import {
  isProductionFile,
  matchGlob,
  matchGlobWithin,
  STRICT_KINDS,
  strictOwnershipOf,
} from "../core/index.ts";
import { holds, listRepoFiles, ownerDir } from "../dag/index.ts";
import type { AdapterLockOptions } from "../lint/index.ts";
import {
  databaseReexporters,
  discoverLintWorkspaces,
  evaluateAdapterLocks,
} from "../lint/index.ts";
import type { StrictOwnership } from "../oracle/runner.ts";
import { discoverOracleFiles, productionSources } from "../oracle/runner.ts";
import { sunsetOwnershipWaivers } from "../sunset/index.ts";
import { declaresOracle, ioWallsOf, sunsetsFileOf } from "./packs.ts";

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

function globReaches(path: string, base: string, dir: string): boolean {
  return base !== path && holds(base, dir);
}

export function ownershipWaiversOf(
  dir: string,
  dirs: ReadonlyArray<string>,
  waivers: ReadonlyArray<string>,
  owned: ReadonlyArray<string> = [],
): ReadonlyArray<string> {
  return waivers.flatMap((path) => {
    if (dir !== "." && (path === dir || dir.startsWith(`${path}/`))) {
      return ["**"];
    }
    const prefix = literalPrefix(path);
    const base = prefix.length === 0 ? "." : prefix;
    if (holds(dir, path) && ownerDir(dirs, base) === dir) {
      return [workspaceRelative(dir, path)];
    }
    return globReaches(path, base, dir)
      ? owned.flatMap((file) =>
          matchGlob(path, file) || matchGlobWithin(path, file)
            ? [workspaceRelative(dir, file)]
            : [],
        )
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

function adapterOptions(
  root: string,
  config: StarshipConfig,
  policy: CompiledPolicy,
): AdapterLockOptions {
  const ioWalls = ioWallsOf(config);
  return {
    databasePackage: policy.database?.package,
    ormPackages: [
      ...policy.ormPackages,
      ...databaseReexporters(root, discoverLintWorkspaces(root), policy.ormPackages),
    ],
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

const isGlob = (path: string): boolean => literalPrefix(path) !== path;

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
  const walled = strict.some(({ workspace }) => hasAdapters(workspace));
  const files = walled || waivers.success.some(isGlob) ? listRepoFiles(root) : [];
  const options = walled ? adapterOptions(root, config, policy) : {};
  return Result.succeed(
    new Map(
      strict.map(({ workspace, ownership }) => {
        const owned = files.filter(
          (file) =>
            ownerDir(dirs, file) === workspace.dir &&
            isProductionFile(workspaceRelative(workspace.dir, file)),
        );
        const exclude = [
          ...ownership.exclude,
          ...(hasAdapters(workspace) ? passingAdapters(root, workspace.dir, owned, options) : []),
          ...ownershipWaiversOf(workspace.dir, dirs, waivers.success, owned),
        ];
        return [
          workspace.name,
          {
            exclude: [...new Set(exclude)],
            isStrictKind: STRICT_KINDS.includes(workspace.kind),
          },
        ] as const;
      }),
    ),
  );
}

type UnstrictOraclePackage = {
  readonly workspace: CompiledWorkspace;
  readonly oracleFiles: ReadonlyArray<string>;
};

function isWaived(
  root: string,
  { dir }: CompiledWorkspace,
  dirs: ReadonlyArray<string>,
  waivers: ReadonlyArray<string>,
): boolean {
  const sources = productionSources(join(root, dir));
  const owned = dir === "." ? sources : sources.map((source) => `${dir}/${source}`);
  const waived = ownershipWaiversOf(dir, dirs, waivers, owned);
  return (
    waived.includes("**") ||
    (sources.length > 0 &&
      sources.every((source) =>
        waived.some((path) => matchGlob(path, source) || matchGlobWithin(path, source)),
      ))
  );
}

export function unstrictOraclePackages(
  root: string,
  config: StarshipConfig,
  policy: CompiledPolicy,
): ReadonlyArray<UnstrictOraclePackage> {
  if (!declaresOracle(config)) {
    return [];
  }
  const dirs = policy.workspaces.map(({ dir }) => dir);
  const found = policy.workspaces.flatMap((workspace) => {
    const isOptIn = workspace.kind === "platform" || workspace.kind === "tooling";
    const oracleFiles =
      isOptIn && strictOwnershipOf(config, workspace) === undefined
        ? discoverOracleFiles(join(root, workspace.dir))
        : [];
    return oracleFiles.length === 0 ? [] : [{ workspace, oracleFiles }];
  });
  if (found.length === 0) {
    return [];
  }
  const waivers = Result.getOrElse(readOwnershipWaivers(root, config), () => []);
  return found.filter(({ workspace }) => !isWaived(root, workspace, dirs, waivers));
}
