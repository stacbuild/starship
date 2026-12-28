import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseSync } from "oxc-parser";
import { isAstNode } from "./rules/branches.ts";
import { hasDatabaseModule, isDatabaseValue } from "./rules/io-modules.ts";
import type { ExportedValue } from "./rules/module-exports.ts";
import { exportedValues } from "./rules/module-exports.ts";
import { fileCandidates, repositoryTargets } from "./rules/resolve.ts";
import { isProductionFile } from "./test-files.ts";
import type { LintWorkspace } from "./workspaces.ts";
import { dependencyNames } from "./workspaces.ts";

type Origin = "database" | "elsewhere";

type Search = {
  readonly root: string;
  readonly packages: ReadonlyArray<LintWorkspace>;
  readonly ormPackages: ReadonlyArray<string>;
  readonly modules: Map<string, ReadonlyArray<ExportedValue>>;
  readonly origins: Map<string, Origin | undefined>;
};

const SOURCE_FILE = /(?<!\.d)\.[cm]?[jt]sx?$/;

const BUILD_OUTPUT = /^(?:\.\/)?(?:build|dist|lib|out)\//;

const REEXPORT_SYNTAX =
  /\bexport\s*[*{]|\bexport\s+(?:default|(?:const|let|var)\s+[\w$]+[^=\n]*=)\s*[\w$.]+\s*(?:;|$|as\b|satisfies\b)/m;

const isFile = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isFile() === true;

const isSource = (path: string): boolean => SOURCE_FILE.test(path) && isProductionFile(path);

const sourceAt = (path: string): string | undefined =>
  (isFile(path) ? [path] : fileCandidates(path)).find((file) => isSource(file) && isFile(file));

function parseExports(path: string, wholeModule: boolean): ReadonlyArray<ExportedValue> {
  const text = readFileSync(path, "utf8");
  if (wholeModule && !REEXPORT_SYNTAX.test(text)) {
    return [];
  }
  const program: unknown = parseSync(path, text, { preserveParens: false }).program;
  return isAstNode(program) ? exportedValues(program) : [];
}

function exportsIn(
  path: string,
  name: string | undefined,
  { modules }: Search,
): ReadonlyArray<ExportedValue> {
  const known = modules.get(path);
  if (known !== undefined) {
    return known;
  }
  const wholeModule = name === undefined;
  const found = parseExports(path, wholeModule);
  if (!wholeModule || found.length > 0) {
    modules.set(path, found);
  }
  return found;
}

function followed(
  { exported, from }: ExportedValue,
  file: string,
  name: string | undefined,
  search: Search,
): Origin | undefined {
  if (from === undefined || isDatabaseValue(search.ormPackages, from)) {
    return from === undefined ? "elsewhere" : "database";
  }
  const wanted = exported === undefined ? name : from.imported;
  return repositoryTargets(search, file, from.specifier)
    .flatMap((target) => sourceAt(target) ?? [])
    .map((target) => originOf(target, wanted, search))
    .find((origin) => origin !== undefined);
}

function originIn(file: string, name: string | undefined, search: Search): Origin | undefined {
  const values = exportsIn(file, name, search);
  if (name === undefined) {
    return values.some((value) => followed(value, file, name, search) === "database")
      ? "database"
      : undefined;
  }
  const named = values.find(({ exported }) => exported === name);
  if (named !== undefined) {
    return followed(named, file, name, search) ?? "elsewhere";
  }
  const origins = values
    .filter(({ exported }) => exported === undefined)
    .map((value) => followed(value, file, name, search));
  return origins.find((origin) => origin === "elsewhere") ?? origins.find(Boolean);
}

function originOf(file: string, name: string | undefined, search: Search): Origin | undefined {
  const key = `${file}\0${name ?? ""}`;
  if (!search.origins.has(key)) {
    search.origins.set(key, undefined);
    search.origins.set(key, originIn(file, name, search));
  }
  return search.origins.get(key);
}

function matchingFiles(dir: string, target: string): ReadonlyArray<string> {
  const [prefix = "", suffix] = target.replace(/^\.\//, "").split("*");
  if (suffix === undefined) {
    return [resolve(dir, target)];
  }
  const nested = prefix.length === 0 ? "{*,src/**/*}" : `${prefix}**/*`;
  return [...new Bun.Glob(nested + suffix).scanSync({ cwd: dir, onlyFiles: true, absolute: true })];
}

function entryFiles(root: string, { dir, exports, main }: LintWorkspace): ReadonlyArray<string> {
  const declared = Object.values(exports).flat();
  const targets = declared.length > 0 ? declared : [main ?? "index", "src/index"];
  return targets
    .flatMap((target) => [target, target.replace(BUILD_OUTPUT, "src/")])
    .flatMap((target) => matchingFiles(join(root, dir), target))
    .flatMap((file) => sourceAt(file) ?? []);
}

function reexportsDatabase(workspace: LintWorkspace, search: Omit<Search, "origins">): boolean {
  const origins: Search["origins"] = new Map();
  return entryFiles(search.root, workspace).some(
    (file) => originOf(file, undefined, { ...search, origins }) === "database",
  );
}

export function databaseReexporters(
  root: string,
  packages: ReadonlyArray<LintWorkspace>,
  ormPackages: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const modules: Search["modules"] = new Map();
  const search = { root, packages, ormPackages, modules };
  const holdsDatabase = (name: string): boolean => hasDatabaseModule(ormPackages, name);
  const hoisted = dependencyNames(root).some(holdsDatabase);
  const found = new Set<string>();
  let pending = packages.map((workspace) => ({
    workspace,
    dependencies: dependencyNames(join(root, workspace.dir)),
  }));
  for (let reached = pending; reached.length > 0;) {
    reached = pending.filter(
      ({ dependencies }) =>
        hoisted || dependencies.some((name) => holdsDatabase(name) || found.has(name)),
    );
    pending = pending.filter((candidate) => !reached.includes(candidate));
    for (const { workspace } of reached) {
      if (reexportsDatabase(workspace, search)) {
        found.add(workspace.name);
      }
    }
  }
  return packages.flatMap(({ name }) => (found.has(name) ? [name] : []));
}
