import { readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { Array, Option, Order, Predicate, Record, Schema, String } from "effect";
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
      Schema.Struct({ packages: Schema.String.pipe(Schema.Array, Schema.optionalKey) }),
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
  return Array.flatMap(
    [
      manifest?.dependencies,
      manifest?.devDependencies,
      manifest?.optionalDependencies,
      manifest?.peerDependencies,
    ],
    (table) => (Predicate.isObject(table) ? Record.keys(table) : []),
  );
}

function targetsOf(value: unknown): ReadonlyArray<string> {
  if (Predicate.isString(value)) {
    return [value];
  }
  if (Array.isArray(value)) {
    const items: ReadonlyArray<unknown> = value;
    return Array.flatMap(items, targetsOf);
  }
  return Predicate.isObject(value) ? Array.flatMap(Record.values(value), targetsOf) : [];
}

function exportsOf(raw: unknown): Readonly<Record<string, ReadonlyArray<string>>> {
  if (raw === undefined || raw === null) {
    return {};
  }
  const subpaths = Predicate.isObject(raw)
    ? Array.filter(Record.toEntries(raw), ([key]) => String.startsWith(".")(key))
    : [];
  return subpaths.length > 0
    ? Record.fromEntries(Array.map(subpaths, ([key, value]) => [key, targetsOf(value)]))
    : { ".": targetsOf(raw) };
}

function importsOf(raw: unknown): Readonly<Record<string, ReadonlyArray<string>>> | undefined {
  const entries = Predicate.isObject(raw)
    ? Array.filter(Record.toEntries(raw), ([key]) => String.startsWith("#")(key))
    : [];
  return entries.length === 0
    ? undefined
    : Record.fromEntries(Array.map(entries, ([key, value]) => [key, targetsOf(value)]));
}

const targetTable = (
  table: Readonly<Record<string, ReadonlyArray<string>>>,
): Record<string, Array<string>> =>
  Record.fromEntries(Array.map(Record.toEntries(table), ([key, targets]) => [key, [...targets]]));

function normalizePattern(pattern: string): string {
  return String.replace(/\/+$/, "")(String.replace(/^\.\//, "")(String.trim(pattern)));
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
    if (String.startsWith("!")(pattern)) {
      const negated = normalizePattern(String.slice(1)(pattern));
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
      const dir = dirname(String.replaceAll("\\", "/")(file));
      if (
        dir !== "." &&
        !String.split(dir, "/").includes("node_modules") &&
        !Array.some(excludes, (exclude) => exclude.match(dir))
      ) {
        candidates.add(dir);
      }
    }
  }
  const located = Array.flatMap([...candidates], (dir) => {
    const canonical = canonicalPath(join(root, dir));
    if (canonical === undefined || canonical === rootCanonical) {
      return [];
    }
    const direct = String.replaceAll("\\", "/")(relative(rootCanonical, canonical)) === dir;
    return [{ dir, canonical, direct }];
  });
  type LocatedWorkspace = {
    readonly dir: string;
    readonly canonical: string;
    readonly direct: boolean;
  };
  const byCanonical = new Map<string, string>();
  const locatedOrder = Order.make<LocatedWorkspace>((a, b) =>
    a.direct !== b.direct ? (a.direct ? -1 : 1) : String.localeCompare(b.dir)(a.dir),
  );
  for (const candidate of Array.sort(located, locatedOrder)) {
    if (!byCanonical.has(candidate.canonical)) {
      byCanonical.set(candidate.canonical, candidate.dir);
    }
  }
  return Array.sort(
    [...byCanonical.values()],
    Order.make<string>((a, b) => String.localeCompare(b)(a)),
  );
}

function rootPackageDirs(root: string): ReadonlyArray<string> | undefined {
  const manifest = readPackageJson(join(root, "package.json"));
  return manifest !== undefined && manifest.workspaces === undefined ? ["."] : undefined;
}

export function discoverLintWorkspaces(root: string): ReadonlyArray<LintWorkspace> {
  const seen = new Set<string>();
  const pathsOf = tsconfigPathsReader(canonicalPath(root) ?? root);
  return Array.flatMap(rootPackageDirs(root) ?? workspaceDirs(root), (dir) => {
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
  return Array.map(discovered, ({ name, dir, exports, main, imports, paths }) =>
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
