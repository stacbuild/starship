import { Array, Option, String } from "effect";
import { posix } from "node:path";
import { isDeclarationFile, isSourceFile, isTestFile, matchGlobWithin } from "../core/index.ts";
import type { DiscoveredWorkspace } from "../dag/index.ts";
import type { GraphEntry } from "./graph.ts";
import type { Resolver } from "./resolve.ts";

type EntryOptions = {
  readonly entry: ReadonlyArray<string>;
  readonly ignore: ReadonlyArray<string>;
  readonly packageExports: "public" | "internal" | undefined;
};

type EntryInput = {
  readonly files: ReadonlyArray<string>;
  readonly sources: ReadonlyArray<string>;
  readonly workspaces: ReadonlyArray<DiscoveredWorkspace>;
  readonly rootScripts: ReadonlyMap<string, string>;
  readonly reportable: (file: string) => boolean;
  readonly pathTargets: ReadonlyArray<string>;
  readonly resolver: Resolver;
  readonly options: EntryOptions;
};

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

export function isModuleFile(file: string): boolean {
  return isSourceFile(file) || isDeclarationFile(file);
}

function entry(file: string | undefined, isPublic: boolean): ReadonlyArray<GraphEntry> {
  return file === undefined ? [] : [{ file, public: isPublic }];
}

function targetPattern(dir: string, target: string): RegExp | undefined {
  const path = String.replace(/^\.\//, "")(posix.normalize(posix.join(dir, target)));
  return String.includes("*")(target)
    ? new RegExp(
        `^${String.replaceAll("*", ".*")(String.replaceAll(PATTERN_LITERAL, globalThis.String.raw`\$&`)(path))}$`,
      )
    : undefined;
}

function targetEntries(
  input: EntryInput,
  workspace: DiscoveredWorkspace,
  targets: ReadonlyArray<string>,
  isPublic: boolean,
): ReadonlyArray<GraphEntry> {
  return Array.flatMap(targets, (target) => {
    const pattern = targetPattern(workspace.dir, target);
    return pattern === undefined
      ? entry(input.resolver.file(posix.join(workspace.dir, target)), isPublic)
      : Array.flatMap(input.files, (file) => (pattern.test(file) ? entry(file, isPublic) : []));
  });
}

function scriptEntries(
  input: EntryInput,
  dirs: ReadonlyArray<string>,
  scripts: ReadonlyMap<string, string>,
): ReadonlyArray<GraphEntry> {
  return Array.flatMap([...scripts.values()], (script) =>
    Array.flatMap(String.split(script, SCRIPT_SEPARATOR), (raw) => {
      const token = String.replaceAll(/^["']+|["']+$/g, "")(raw);
      if (!String.includes("/")(token) && !isModuleFile(token)) {
        return [];
      }
      const hit = Option.getOrUndefined(
        Array.findFirst(
          Array.map(dirs, (dir) => input.resolver.file(posix.join(dir, token))),
          (file) => file !== undefined,
        ),
      );
      return entry(hit, false);
    }),
  );
}

function manifestEntries(
  input: EntryInput,
  workspace: DiscoveredWorkspace,
): ReadonlyArray<GraphEntry> {
  const manifestPublic =
    (input.options.packageExports ?? (workspace.isPrivate ? "internal" : "public")) === "public";
  return [
    ...targetEntries(
      input,
      workspace,
      Array.flatMap([...workspace.exports.values()], (target) =>
        target.kind === "files" ? target.files : [],
      ),
      manifestPublic,
    ),
    ...targetEntries(
      input,
      workspace,
      Array.flatMap(
        [workspace.main, workspace.module, workspace.types, ...workspace.browser],
        (target) => (target === undefined ? [] : [target]),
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
  const tanstack = Array.some(workspace.dependencies, (dependency) =>
    TANSTACK_DEPENDENCIES.has(dependency.name),
  );
  return Array.flatMap(input.sources, (file) => {
    if (input.resolver.workspaceOf(file) !== workspace.dir) {
      return [];
    }
    const rel = workspace.dir === "." ? file : String.slice(workspace.dir.length + 1)(file);
    const route =
      String.startsWith(TANSTACK_ROUTES)(rel) &&
      !Array.some(String.split(String.slice(TANSTACK_ROUTES.length)(rel), "/"), (segment) =>
        String.startsWith("-")(segment),
      );
    return [
      ...entry(SCRIPTS_FILE.test(rel) ? file : undefined, false),
      ...entry(CONFIG_FILE.test(rel) || rel === "alchemy.run.ts" ? file : undefined, true),
      ...entry(tanstack && (route || TANSTACK_FILES.has(rel)) ? file : undefined, true),
    ];
  });
}

function matches(patterns: ReadonlyArray<string>, file: string): boolean {
  return Array.some(patterns, (pattern) => matchGlobWithin(pattern, file));
}

function fileEntries(input: EntryInput): ReadonlyArray<GraphEntry> {
  return Array.flatMap(input.sources, (file) => [
    ...entry(isTestFile(file) || !input.reportable(file) ? file : undefined, false),
    ...entry(isDeclarationFile(file) ? file : undefined, true),
    ...entry(matches(input.options.entry, file) ? file : undefined, false),
    ...entry(matches(input.options.ignore, file) ? file : undefined, true),
  ]);
}

export function deadCodeEntries(input: EntryInput): ReadonlyArray<GraphEntry> {
  const merged = new Map<string, boolean>();
  for (const found of [
    ...Array.flatMap(input.workspaces, (workspace) => [
      ...manifestEntries(input, workspace),
      ...conventionEntries(input, workspace),
    ]),
    ...scriptEntries(input, ["."], input.rootScripts),
    ...fileEntries(input),
    ...Array.map(input.pathTargets, (file) => ({ file, public: true })),
  ]) {
    merged.set(found.file, (merged.get(found.file) ?? false) || found.public);
  }
  return Array.map([...merged], ([file, isPublic]) => ({ file, public: isPublic }));
}
