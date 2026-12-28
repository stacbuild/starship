import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { Option, Predicate, Schema } from "effect";
import type { RuleOptionValue } from "./oxlint-types.ts";
import { definedFields } from "./rule-entries.ts";
import type { TsconfigPaths } from "./tsconfig-paths.ts";
import { tsconfigPathsReader } from "./tsconfig-paths.ts";

export type LintWorkspace = {
  readonly name: string;
  readonly dir: string;
  readonly exports: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly main?: string;
  readonly imports?: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly paths?: TsconfigPaths;
};

const PackageJson = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  workspaces: Schema.optionalKey(
    Schema.Union([
      Schema.Array(Schema.String),
      Schema.Struct({ packages: Schema.optionalKey(Schema.Array(Schema.String)) }),
    ]),
  ),
  exports: Schema.optionalKey(Schema.Unknown),
  imports: Schema.optionalKey(Schema.Unknown),
  main: Schema.optionalKey(Schema.String),
  module: Schema.optionalKey(Schema.String),
  dependencies: Schema.optionalKey(Schema.Unknown),
  devDependencies: Schema.optionalKey(Schema.Unknown),
  optionalDependencies: Schema.optionalKey(Schema.Unknown),
  peerDependencies: Schema.optionalKey(Schema.Unknown),
});

type PackageJson = typeof PackageJson.Type;

const decodePackageJson = Schema.decodeUnknownOption(Schema.fromJsonString(PackageJson));

function readPackageJson(path: string): PackageJson | undefined {
  try {
    return Option.getOrUndefined(decodePackageJson(readFileSync(path, "utf8")));
  } catch {
    return undefined;
  }
}

export function dependencyNames(dir: string): ReadonlyArray<string> {
  const manifest = readPackageJson(join(dir, "package.json"));
  return [
    manifest?.dependencies,
    manifest?.devDependencies,
    manifest?.optionalDependencies,
    manifest?.peerDependencies,
  ].flatMap((table) => (Predicate.isObject(table) ? Object.keys(table) : []));
}

function targetsOf(value: unknown): ReadonlyArray<string> {
  if (Predicate.isString(value)) {
    return [value];
  }
  if (Array.isArray(value)) {
    const items: ReadonlyArray<unknown> = value;
    return items.flatMap(targetsOf);
  }
  return Predicate.isObject(value) ? Object.values(value).flatMap(targetsOf) : [];
}

function exportsOf(raw: unknown): Readonly<Record<string, ReadonlyArray<string>>> {
  if (raw === undefined || raw === null) {
    return {};
  }
  const subpaths = Predicate.isObject(raw)
    ? Object.entries(raw).filter(([key]) => key.startsWith("."))
    : [];
  return subpaths.length > 0
    ? Object.fromEntries(subpaths.map(([key, value]) => [key, targetsOf(value)]))
    : { ".": targetsOf(raw) };
}

function importsOf(raw: unknown): Readonly<Record<string, ReadonlyArray<string>>> | undefined {
  const entries = Predicate.isObject(raw)
    ? Object.entries(raw).filter(([key]) => key.startsWith("#"))
    : [];
  return entries.length === 0
    ? undefined
    : Object.fromEntries(entries.map(([key, value]) => [key, targetsOf(value)]));
}

const targetTable = (
  table: Readonly<Record<string, ReadonlyArray<string>>>,
): Record<string, Array<string>> =>
  Object.fromEntries(Object.entries(table).map(([key, targets]) => [key, [...targets]]));

function normalizePattern(pattern: string): string {
  return pattern.trim().replace(/^\.\//, "").replace(/\/+$/, "");
}

function canonicalPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

function isPatternList(
  workspaces: NonNullable<PackageJson["workspaces"]>,
): workspaces is ReadonlyArray<string> {
  return Array.isArray(workspaces);
}

function patternsOf(workspaces: PackageJson["workspaces"]): ReadonlyArray<string> {
  if (workspaces === undefined) {
    return [];
  }
  return isPatternList(workspaces) ? workspaces : (workspaces.packages ?? []);
}

function workspaceDirs(root: string): ReadonlyArray<string> {
  const includes: Array<string> = [];
  const excludes: Array<Bun.Glob> = [];
  for (const raw of patternsOf(readPackageJson(join(root, "package.json"))?.workspaces)) {
    const pattern = normalizePattern(raw);
    if (pattern.startsWith("!")) {
      const negated = normalizePattern(pattern.slice(1));
      if (negated.length > 0) {
        excludes.push(new Bun.Glob(negated), new Bun.Glob(`${negated}/**`));
      }
    } else if (pattern.length > 0) {
      includes.push(pattern);
    }
  }
  const rootCanonical = canonicalPath(root) ?? root;
  const candidates = new Set<string>();
  for (const pattern of includes) {
    const glob = new Bun.Glob(`${pattern}/package.json`);
    for (const file of glob.scanSync({ cwd: root, onlyFiles: true, followSymlinks: true })) {
      const dir = dirname(file.replaceAll("\\", "/"));
      if (
        dir !== "." &&
        !dir.split("/").includes("node_modules") &&
        !excludes.some((exclude) => exclude.match(dir))
      ) {
        candidates.add(dir);
      }
    }
  }
  const located = [...candidates].flatMap((dir) => {
    const canonical = canonicalPath(join(root, dir));
    if (canonical === undefined || canonical === rootCanonical) {
      return [];
    }
    const direct = relative(rootCanonical, canonical).replaceAll("\\", "/") === dir;
    return [{ dir, canonical, direct }];
  });
  const byCanonical = new Map<string, string>();
  for (const candidate of located.toSorted(
    (a, b) => Number(b.direct) - Number(a.direct) || a.dir.localeCompare(b.dir),
  )) {
    if (!byCanonical.has(candidate.canonical)) {
      byCanonical.set(candidate.canonical, candidate.dir);
    }
  }
  return [...byCanonical.values()].toSorted((a, b) => a.localeCompare(b));
}

function rootPackageDirs(root: string): ReadonlyArray<string> | undefined {
  const manifest = readPackageJson(join(root, "package.json"));
  return manifest !== undefined && manifest.workspaces === undefined ? ["."] : undefined;
}

export function discoverLintWorkspaces(root: string): ReadonlyArray<LintWorkspace> {
  const seen = new Set<string>();
  const pathsOf = tsconfigPathsReader(canonicalPath(root) ?? root);
  return (rootPackageDirs(root) ?? workspaceDirs(root)).flatMap((dir) => {
    const manifest = readPackageJson(join(root, dir, "package.json"));
    const name = manifest?.name;
    if (manifest === undefined || name === undefined || name.length === 0 || seen.has(name)) {
      return [];
    }
    seen.add(name);
    const main = manifest.module ?? manifest.main;
    const imports = importsOf(manifest.imports);
    const paths = pathsOf(dir);
    const base = { name, dir, exports: exportsOf(manifest.exports) };
    const mapped = paths === undefined ? base : { ...base, paths };
    const workspace = imports === undefined ? mapped : { ...mapped, imports };
    return [main === undefined ? workspace : { ...workspace, main }];
  });
}

export function resolvablePackageOptions(
  discovered: ReadonlyArray<LintWorkspace>,
): Array<RuleOptionValue> {
  return discovered.map(({ name, dir, exports, main, imports, paths }) =>
    definedFields({
      name,
      dir,
      exports: targetTable(exports),
      main,
      imports: imports === undefined ? undefined : targetTable(imports),
      paths:
        paths === undefined
          ? undefined
          : { base: paths.base, mappings: targetTable(paths.mappings) },
    }),
  );
}
