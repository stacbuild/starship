import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Option, Schema } from "effect";
import { parseSync } from "oxc-parser";
import type { RepoSignals, SignalWorkspace, StarshipConfig } from "../core/index.ts";
import {
  compilePolicy,
  isDeclarationFile,
  isOracleFile,
  isSourceFile,
  isTestSupportFile,
  matchGlob,
} from "../core/index.ts";
import type { DiscoveredWorkspace } from "../dag/index.ts";
import { discoverWorkspaces, listRepoFiles, ownerDir } from "../dag/index.ts";
import { branchSites, FUNCTION_TYPES, isAstNode, walkAst } from "../lint/rules/branches.ts";
import {
  missingOraclePeers,
  oraclePeerInstallCommand,
  oraclePeerInstalled,
} from "../oracle/peers.ts";

type RepoSignalOptions = {
  readonly budgets: boolean;
  readonly peerInstalled?: ((name: string) => boolean) | undefined;
};

const FILE_SIZE_PATHS = "**/src/**";

const THIN_SHELL_PATHS = "**/src/shell/**";

const SERVER_PATHS: ReadonlyArray<readonly [string, "directory" | "file"]> = [
  ["src/server", "directory"],
  ["src/server.ts", "file"],
];

const E2E_DIRS: ReadonlyArray<string> = ["e2e", "*/e2e"];

const LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/;

const LINE_BREAK_UNIT = /[\r\n\u2028\u2029]/;

const Versions = Schema.Record(Schema.String, Schema.String);

const RootManifest = Schema.Struct({
  dependencies: Schema.optionalKey(Versions),
  devDependencies: Schema.optionalKey(Versions),
});

const decodeRootManifest = Schema.decodeOption(Schema.fromJsonString(RootManifest));

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function pathKind(path: string): "directory" | "file" | undefined {
  const stats = statSync(path, { throwIfNoEntry: false });
  return stats === undefined ? undefined : stats.isDirectory() ? "directory" : "file";
}

export function rootDependencies(root: string): ReadonlyArray<string> {
  const text = readText(join(root, "package.json"));
  const manifest = text === undefined ? undefined : Option.getOrUndefined(decodeRootManifest(text));
  return [
    ...Object.keys(manifest?.dependencies ?? {}),
    ...Object.keys(manifest?.devDependencies ?? {}),
  ];
}

function workspaceDependencies(workspace: DiscoveredWorkspace): ReadonlyArray<string> {
  return workspace.dependencies.flatMap(({ name, field }) =>
    field === "dependencies" || field === "devDependencies" ? [name] : [],
  );
}

function serverPathsOf(root: string, dir: string): readonly [string, ...Array<string>] {
  const [first, ...rest] = SERVER_PATHS.flatMap(([path, kind]) =>
    pathKind(join(root, dir, path)) === kind ? [path] : [],
  );
  return first === undefined ? ["src/server"] : [first, ...rest];
}

function isLintedSource(file: string): boolean {
  return (isSourceFile(file) || isDeclarationFile(file)) && !isTestSupportFile(file);
}

function codeLineCount(file: string, text: string): number {
  const units = text.split("");
  for (const { start, end } of parseSync(file, text).comments) {
    for (let at = start; at < end; at++) {
      if (!LINE_BREAK_UNIT.test(units[at] ?? "")) {
        units[at] = " ";
      }
    }
  }
  return units
    .join("")
    .split(LINE_BREAK)
    .filter((line) => line.trim() !== "").length;
}

function maxFunctionBranches(file: string, text: string): number {
  const program: unknown = parseSync(file, text).program;
  if (!isAstNode(program)) {
    return 0;
  }
  let most = 0;
  walkAst(program, (node) => {
    if (FUNCTION_TYPES.has(node.type)) {
      most = Math.max(most, branchSites(node).length);
    }
  });
  return most;
}

function largest(
  root: string,
  files: ReadonlyArray<string>,
  glob: string,
  measure: (file: string, text: string) => number,
): number {
  return files
    .filter((file) => isLintedSource(file) && matchGlob(glob, file))
    .reduce((most, file) => {
      const text = readText(join(root, file));
      return text === undefined ? most : Math.max(most, measure(file, text));
    }, 0);
}

export function repoSignals(
  root: string,
  config: StarshipConfig,
  options: RepoSignalOptions,
): RepoSignals {
  const discovered = discoverWorkspaces(root).workspaces;
  const policy = compilePolicy(
    config,
    discovered.map(({ name, dir }) => ({ name, dir })),
  );
  const files = listRepoFiles(root);
  const dirs = discovered.map(({ dir }) => dir);
  const oracleOwners = files.filter(isOracleFile).map((file) => ownerDir(dirs, file));
  const workspaces = discovered.map((workspace): SignalWorkspace => {
    const declared = policy.workspaces.find(({ name }) => name === workspace.name);
    const dependencies = workspaceDependencies(workspace);
    return {
      name: workspace.name,
      kind: declared?.kind,
      ui: declared?.ui !== undefined,
      dependencies,
      serverPaths: serverPathsOf(root, workspace.dir),
      shellDir: pathKind(join(root, workspace.dir, "src/shell")) === "directory",
      e2e:
        dependencies.includes("@playwright/test") ||
        E2E_DIRS.some((glob) => matchGlob(glob, workspace.dir)),
      oracleFiles: oracleOwners.filter((owner) => owner === workspace.dir).length,
    };
  });
  return {
    workspaces,
    rootDependencies: rootDependencies(root),
    maxCodeLines: options.budgets ? largest(root, files, FILE_SIZE_PATHS, codeLineCount) : 0,
    maxShellBranches: options.budgets
      ? largest(root, files, THIN_SHELL_PATHS, maxFunctionBranches)
      : 0,
    oracleInstall: oraclePeerInstallCommand(
      missingOraclePeers(options.peerInstalled ?? oraclePeerInstalled),
    ),
  };
}
