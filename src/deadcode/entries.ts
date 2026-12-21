import { posix } from "node:path";
import { matchGlobWithin } from "../core/index.ts";
import type { DiscoveredWorkspace } from "../dag/index.ts";
import type { GraphEntry } from "./graph.ts";
import type { Resolver } from "./resolve.ts";

export type EntryOptions = {
  readonly entry: ReadonlyArray<string>;
  readonly ignore: ReadonlyArray<string>;
  readonly packageExports: "public" | "internal";
};

export type EntryInput = {
  readonly files: ReadonlyArray<string>;
  readonly sources: ReadonlyArray<string>;
  readonly workspaces: ReadonlyArray<DiscoveredWorkspace>;
  readonly rootScripts: ReadonlyMap<string, string>;
  readonly reportable: (file: string) => boolean;
  readonly pathTargets: ReadonlyArray<string>;
  readonly resolver: Resolver;
  readonly options: EntryOptions;
};

const TEST_FILE = /[._](?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/i;

const SOURCE_EXTENSION = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;

const DECLARATION_FILE = /\.d\.[cm]?ts$/;

const CONFIG_FILE = /^[^/]+\.config\.(?:ts|mts|cts|js|mjs|cjs)$/;

const SCRIPTS_FILE = /^scripts\/[^/]+$/;

const SCRIPT_SEPARATOR = /[\s;&|()<>=,]+/;

const TANSTACK_DEPENDENCIES = new Set(["@tanstack/react-start", "@tanstack/react-router"]);

const TANSTACK_FILES = new Set([
  "src/router.tsx",
  "src/start.ts",
  "src/server.ts",
  "src/client.tsx",
  "src/routeTree.gen.ts",
]);

const TANSTACK_ROUTES = "src/routes/";

const PATTERN_LITERAL = /[.+?^${}()|[\]\\]/g;

export function isTestFile(file: string): boolean {
  return TEST_FILE.test(file);
}

export function isSourceFile(file: string): boolean {
  return SOURCE_EXTENSION.test(file);
}

export function isDeclarationFile(file: string): boolean {
  return DECLARATION_FILE.test(file);
}

function entry(file: string | undefined, isPublic: boolean): ReadonlyArray<GraphEntry> {
  return file === undefined ? [] : [{ file, public: isPublic }];
}

function targetPattern(dir: string, target: string): RegExp | undefined {
  const path = posix.normalize(posix.join(dir, target)).replace(/^\.\//, "");
  return target.includes("*")
    ? new RegExp(`^${path.replaceAll(PATTERN_LITERAL, String.raw`\$&`).replaceAll("*", ".*")}$`)
    : undefined;
}

function targetEntries(
  input: EntryInput,
  workspace: DiscoveredWorkspace,
  targets: ReadonlyArray<string>,
  isPublic: boolean,
): ReadonlyArray<GraphEntry> {
  return targets.flatMap((target) => {
    const pattern = targetPattern(workspace.dir, target);
    return pattern === undefined
      ? entry(input.resolver.file(posix.join(workspace.dir, target)), isPublic)
      : input.files.flatMap((file) => (pattern.test(file) ? entry(file, isPublic) : []));
  });
}

function scriptEntries(
  input: EntryInput,
  dirs: ReadonlyArray<string>,
  scripts: ReadonlyMap<string, string>,
): ReadonlyArray<GraphEntry> {
  return [...scripts.values()].flatMap((script) =>
    script.split(SCRIPT_SEPARATOR).flatMap((raw) => {
      const token = raw.replaceAll(/^["']+|["']+$/g, "");
      if (!token.includes("/") && !isSourceFile(token)) {
        return [];
      }
      const hit = dirs
        .map((dir) => input.resolver.file(posix.join(dir, token)))
        .find((file) => file !== undefined);
      return entry(hit, false);
    }),
  );
}

function manifestEntries(
  input: EntryInput,
  workspace: DiscoveredWorkspace,
): ReadonlyArray<GraphEntry> {
  const manifestPublic = input.options.packageExports === "public";
  return [
    ...targetEntries(
      input,
      workspace,
      [...workspace.exports.values()].flatMap((target) =>
        target.kind === "files" ? target.files : [],
      ),
      manifestPublic,
    ),
    ...targetEntries(
      input,
      workspace,
      [workspace.main, workspace.module, workspace.types, ...workspace.browser].flatMap((target) =>
        target === undefined ? [] : [target],
      ),
      manifestPublic,
    ),
    ...targetEntries(input, workspace, workspace.bin, false),
    ...targetEntries(input, workspace, [...workspace.imports.values()].flat(), false),
    ...scriptEntries(input, [workspace.dir, "."], workspace.scripts),
  ];
}

function conventionEntries(
  input: EntryInput,
  workspace: DiscoveredWorkspace,
): ReadonlyArray<GraphEntry> {
  const tanstack = workspace.dependencies.some((dependency) =>
    TANSTACK_DEPENDENCIES.has(dependency.name),
  );
  return input.sources.flatMap((file) => {
    if (input.resolver.workspaceOf(file) !== workspace.dir) {
      return [];
    }
    const rel = workspace.dir === "." ? file : file.slice(workspace.dir.length + 1);
    const route =
      rel.startsWith(TANSTACK_ROUTES) &&
      !rel
        .slice(TANSTACK_ROUTES.length)
        .split("/")
        .some((segment) => segment.startsWith("-"));
    return [
      ...entry(SCRIPTS_FILE.test(rel) ? file : undefined, false),
      ...entry(CONFIG_FILE.test(rel) || rel === "alchemy.run.ts" ? file : undefined, true),
      ...entry(tanstack && (route || TANSTACK_FILES.has(rel)) ? file : undefined, true),
    ];
  });
}

function matches(patterns: ReadonlyArray<string>, file: string): boolean {
  return patterns.some((pattern) => matchGlobWithin(pattern, file));
}

function fileEntries(input: EntryInput): ReadonlyArray<GraphEntry> {
  return input.sources.flatMap((file) => [
    ...entry(isTestFile(file) || !input.reportable(file) ? file : undefined, false),
    ...entry(isDeclarationFile(file) ? file : undefined, true),
    ...entry(matches(input.options.entry, file) ? file : undefined, false),
    ...entry(matches(input.options.ignore, file) ? file : undefined, true),
  ]);
}

export function deadCodeEntries(input: EntryInput): ReadonlyArray<GraphEntry> {
  const merged = new Map<string, boolean>();
  for (const found of [
    ...input.workspaces.flatMap((workspace) => [
      ...manifestEntries(input, workspace),
      ...conventionEntries(input, workspace),
    ]),
    ...scriptEntries(input, ["."], input.rootScripts),
    ...fileEntries(input),
    ...input.pathTargets.map((file) => ({ file, public: true })),
  ]) {
    merged.set(found.file, (merged.get(found.file) ?? false) || found.public);
  }
  return [...merged].map(([file, isPublic]) => ({ file, public: isPublic }));
}
