import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Array, Function, Option, Predicate, Result, String } from "effect";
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
  const segments = String.split(path, "/");
  const stop = Option.getOrElse(
    Array.findFirstIndex(segments, (segment) => GLOB_SEGMENT.test(segment)),
    () => -1,
  );
  return Array.join(stop === -1 ? segments : segments.slice(0, stop), "/");
}

function workspaceRelative(dir: string, file: string): string {
  return dir === "." ? file : String.slice(dir.length + 1)(file);
}

function globReaches(path: string, base: string, dir: string): boolean {
  return base !== path && holds(base, dir);
}

export const ownershipWaiversOf: {
  (
    dirs: ReadonlyArray<string>,
    waivers: ReadonlyArray<string>,
    owned?: ReadonlyArray<string>,
  ): (dir: string) => ReadonlyArray<string>;
  (
    dir: string,
    dirs: ReadonlyArray<string>,
    waivers: ReadonlyArray<string>,
    owned?: ReadonlyArray<string>,
  ): ReadonlyArray<string>;
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  (
    dir: string,
    dirs: ReadonlyArray<string>,
    waivers: ReadonlyArray<string>,
    owned: ReadonlyArray<string> = [],
  ): ReadonlyArray<string> =>
    Array.flatMap(waivers, (path) => {
      if (dir !== "." && (path === dir || String.startsWith(`${path}/`)(dir))) {
        return ["**"];
      }
      const prefix = literalPrefix(path);
      const base = prefix.length === 0 ? "." : prefix;
      if (holds(dir, path) && ownerDir(dirs, base) === dir) {
        return [workspaceRelative(dir, path)];
      }
      return globReaches(path, base, dir)
        ? Array.flatMap(owned, (file) =>
            matchGlob(path, file) || matchGlobWithin(path, file)
              ? [workspaceRelative(dir, file)]
              : [],
          )
        : [];
    }),
);

function passingAdapters(
  root: string,
  dir: string,
  owned: ReadonlyArray<string>,
  options: AdapterLockOptions,
): ReadonlyArray<string> {
  return Array.flatMap(owned, (file) => {
    const relative = workspaceRelative(dir, file);
    return Array.some(ADAPTER_DIRS, (adapter) => String.startsWith(adapter)(relative)) &&
      isProductionFile(relative) &&
      evaluateAdapterLocks(readFileSync(join(root, file), "utf8"), relative, { ...options, dir })
        .passes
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
    workspaces: policy.workspaces,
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
    return Result.fail(error instanceof Error ? error.message : globalThis.String(error));
  }
}

const hasAdapters = (workspace: CompiledWorkspace): boolean =>
  workspace.kind === "domain" || workspace.kind === "vendor";

const isGlob = (path: string): boolean => literalPrefix(path) !== path;

export const strictPackagesOf: {
  (
    config: StarshipConfig,
    policy: CompiledPolicy,
  ): (root: string) => Result.Result<ReadonlyMap<string, StrictOwnership>, string>;
  (
    root: string,
    config: StarshipConfig,
    policy: CompiledPolicy,
  ): Result.Result<ReadonlyMap<string, StrictOwnership>, string>;
} = Function.dual(
  3,
  (
    root: string,
    config: StarshipConfig,
    policy: CompiledPolicy,
  ): Result.Result<ReadonlyMap<string, StrictOwnership>, string> => {
    const strict = Array.flatMap(policy.workspaces, (workspace) => {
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
    const dirs = Array.map(policy.workspaces, (workspace) => workspace.dir);
    const walled = Array.some(strict, ({ workspace }) => hasAdapters(workspace));
    const files = walled || Array.some(waivers.success, isGlob) ? listRepoFiles(root) : [];
    const options = walled ? adapterOptions(root, config, policy) : {};
    return Result.succeed(
      new Map(
        Array.map(strict, ({ workspace, ownership }) => {
          const owned = Array.filter(
            files,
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
  },
);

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
  const owned = dir === "." ? sources : Array.map(sources, (source) => `${dir}/${source}`);
  const waived = ownershipWaiversOf(dir, dirs, waivers, owned);
  return (
    waived.includes("**") ||
    (sources.length > 0 &&
      Array.every(sources, (source) =>
        Array.some(waived, (path) => matchGlob(path, source) || matchGlobWithin(path, source)),
      ))
  );
}

export const unstrictOraclePackages: {
  (
    config: StarshipConfig,
    policy: CompiledPolicy,
  ): (root: string) => ReadonlyArray<UnstrictOraclePackage>;
  (
    root: string,
    config: StarshipConfig,
    policy: CompiledPolicy,
  ): ReadonlyArray<UnstrictOraclePackage>;
} = Function.dual(
  3,
  (
    root: string,
    config: StarshipConfig,
    policy: CompiledPolicy,
  ): ReadonlyArray<UnstrictOraclePackage> => {
    if (!declaresOracle(config)) {
      return [];
    }
    const dirs = Array.map(policy.workspaces, ({ dir }) => dir);
    const found = Array.flatMap(policy.workspaces, (workspace) => {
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
    return Array.filter(found, ({ workspace }) => !isWaived(root, workspace, dirs, waivers));
  },
);
