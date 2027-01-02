import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Array, Function, Option, Record, Schema, String } from "effect";
import { parseSync } from "oxc-parser";
import type { RepoSignals, SignalWorkspace, StarshipConfig } from "../core/index.ts";
import {
  compilePolicy,
  isDeclarationFile,
  isOracleFile,
  isSourceFile,
  isTestSupportFile,
  isUiLibrary,
  matchGlob,
  matchPackagePattern,
} from "../core/index.ts";
import type { DiscoveredWorkspace } from "../dag/index.ts";
import { discoverWorkspaces, listRepoFiles, ownerDir } from "../dag/index.ts";

type RepoSignalOptions = {
  readonly budgets: boolean;
};

const FILE_SIZE_PATHS = "**/src/**";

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
    ...Record.keys(manifest?.dependencies ?? {}),
    ...Record.keys(manifest?.devDependencies ?? {}),
  ];
}

function workspaceDependencies(workspace: DiscoveredWorkspace): ReadonlyArray<string> {
  return Array.flatMap(workspace.dependencies, ({ name, field }) =>
    field === "dependencies" || field === "devDependencies" ? [name] : [],
  );
}

function serverPathsOf(root: string, dir: string): ReadonlyArray<string> {
  return Array.flatMap(SERVER_PATHS, ([path, kind]) =>
    pathKind(join(root, dir, path)) === kind ? [path] : [],
  );
}

function isLintedSource(file: string): boolean {
  return (isSourceFile(file) || isDeclarationFile(file)) && !isTestSupportFile(file);
}

function codeLineCount(file: string, text: string): number {
  const units = String.split(text, "");
  for (const { start, end } of parseSync(file, text).comments) {
    for (let at = start; at < end; at++) {
      if (!LINE_BREAK_UNIT.test(units[at] ?? "")) {
        units[at] = " ";
      }
    }
  }
  return Array.filter(
    String.split(Array.join(units, ""), LINE_BREAK),
    (line) => String.trim(line) !== "",
  ).length;
}

function largest(
  root: string,
  files: ReadonlyArray<string>,
  glob: string,
  measure: (file: string, text: string) => number,
): number {
  return Array.reduce(
    Array.filter(files, (file) => isLintedSource(file) && matchGlob(glob, file)),
    0,
    (most, file) => {
      const text = readText(join(root, file));
      return text === undefined ? most : Math.max(most, measure(file, text));
    },
  );
}

export const repoSignals: {
  (config: StarshipConfig, options: RepoSignalOptions): (root: string) => RepoSignals;
  (root: string, config: StarshipConfig, options: RepoSignalOptions): RepoSignals;
} = Function.dual(
  3,
  (root: string, config: StarshipConfig, options: RepoSignalOptions): RepoSignals => {
    const discovered = discoverWorkspaces(root).workspaces;
    const policy = compilePolicy(
      config,
      Array.map(discovered, ({ name, dir }) => ({ name, dir })),
    );
    const files = listRepoFiles(root);
    const dirs = Array.map(discovered, ({ dir }) => dir);
    const oracleOwners = Array.map(Array.filter(files, isOracleFile), (file) =>
      ownerDir(dirs, file),
    );
    const workspaces = Array.map(discovered, (workspace): SignalWorkspace => {
      const declared = Option.getOrUndefined(
        Array.findFirst(policy.workspaces, ({ name }) => name === workspace.name),
      );
      const dependencies = workspaceDependencies(workspace);
      return {
        name: workspace.name,
        kind: declared?.kind,
        ui: declared?.ui !== undefined,
        library: declared !== undefined && isUiLibrary(declared),
        dependencies,
        serverPaths: serverPathsOf(root, workspace.dir),
        e2e:
          Array.some(
            dependencies,
            (name) => name === "e2e" || matchPackagePattern("@e2e-dev/*", name),
          ) || Array.some(E2E_DIRS, (glob) => matchGlob(glob, workspace.dir)),
        oracleFiles: Array.filter(oracleOwners, (owner) => owner === workspace.dir).length,
      };
    });
    return {
      workspaces,
      rootDependencies: rootDependencies(root),
      maxCodeLines: options.budgets ? largest(root, files, FILE_SIZE_PATHS, codeLineCount) : 0,
      oracleInstall: undefined,
    };
  },
);
