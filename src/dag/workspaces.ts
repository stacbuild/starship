import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { Array, Function, Option, Order, Predicate, Record, Result, Schema, String } from "effect";

export const DependencyField = Schema.Literals([
  "dependencies",
  "peerDependencies",
  "optionalDependencies",
  "devDependencies",
]);

export type DependencyField = typeof DependencyField.Type;

export const DEPENDENCY_FIELDS: ReadonlyArray<DependencyField> = DependencyField.literals;

export function isProductionField(field: DependencyField): boolean {
  return field !== "devDependencies";
}

const STARSHIP_CONFIG = "starship.config.ts";

const DependencyMap = Schema.Record(Schema.String, Schema.String);

const WorkspacePatterns = Schema.Array(Schema.String);

const RootPackageJson = Schema.Struct({
  workspaces: Schema.optionalKey(
    Schema.Union([WorkspacePatterns, Schema.Struct({ packages: WorkspacePatterns })]),
  ),
});

const WorkspacePackageJson = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  private: Schema.optionalKey(Schema.Boolean),
  exports: Schema.optionalKey(Schema.Unknown),
  main: Schema.optionalKey(Schema.Unknown),
  module: Schema.optionalKey(Schema.Unknown),
  types: Schema.optionalKey(Schema.Unknown),
  browser: Schema.optionalKey(Schema.Unknown),
  bin: Schema.optionalKey(Schema.Unknown),
  imports: Schema.optionalKey(Schema.Unknown),
  scripts: Schema.optionalKey(Schema.Unknown),
  starship: Schema.optionalKey(Schema.Unknown),
  dependencies: Schema.optionalKey(DependencyMap),
  peerDependencies: Schema.optionalKey(DependencyMap),
  optionalDependencies: Schema.optionalKey(DependencyMap),
  devDependencies: Schema.optionalKey(DependencyMap),
});

const SubpathExports = Schema.Record(Schema.String, Schema.Unknown);

export type DeclaredDependency = {
  readonly name: string;
  readonly spec: string;
  readonly field: DependencyField;
};

export type DiscoveredWorkspace = {
  readonly name: string;
  readonly dir: string;
  readonly canonicalDir: string;
  readonly packageJson: string;
  readonly isPrivate: boolean;
  readonly exports: ReadonlyMap<string, ExportTarget>;
  readonly main: string | undefined;
  readonly module: string | undefined;
  readonly types: string | undefined;
  readonly browser: ReadonlyArray<string>;
  readonly bin: ReadonlyArray<string>;
  readonly imports: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly scripts: ReadonlyMap<string, string>;
  readonly dependencies: ReadonlyArray<DeclaredDependency>;
};

export type DiscoveryProblem = {
  readonly file: string;
  readonly detail: string;
};

export type Discovery = {
  readonly workspaces: ReadonlyArray<DiscoveredWorkspace>;
  readonly problems: ReadonlyArray<DiscoveryProblem>;
};

const localeOrder: Order.Order<string> = (a, b) => String.localeCompare(b)(a);

function readJson(path: string): Result.Result<unknown, string> {
  try {
    return Result.succeed(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(readFileSync(path, "utf8")).pipe(
        Result.getOrThrow,
      ),
    );
  } catch (error) {
    return Result.fail(
      `invalid JSON: ${error instanceof Error ? error.message : globalThis.String(error)}`,
    );
  }
}

function normalizePattern(pattern: string): string {
  return String.replace(/\/+$/, "")(String.replace(/^\.\//, "")(String.trim(pattern)));
}

function patternsOf(workspaces: typeof RootPackageJson.Type.workspaces): ReadonlyArray<string> {
  if (workspaces === undefined) {
    return [];
  }
  return "packages" in workspaces ? workspaces.packages : workspaces;
}

function matchPackageJsons(root: string, pattern: string): ReadonlyArray<string> {
  const glob = new Bun.Glob(`${pattern}/package.json`);
  const matches: Array<string> = [];
  for (const file of glob.scanSync({ cwd: root, onlyFiles: true, followSymlinks: true })) {
    const rel = String.replaceAll("\\", "/")(file);
    if (!String.split(rel, "/").includes("node_modules") && rel !== "package.json") {
      matches.push(rel);
    }
  }
  return matches;
}

function canonicalPath(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

export type ExportTarget =
  { readonly kind: "blocked" } | { readonly kind: "files"; readonly files: ReadonlyArray<string> };

function targetFiles(value: unknown): ReadonlyArray<string> {
  if (Predicate.isString(value)) {
    return [value];
  }
  if (Array.isArray(value)) {
    const items: ReadonlyArray<unknown> = value;
    return Array.flatMap(items, targetFiles);
  }
  return Predicate.isObject(value) ? Array.flatMap(Record.values(value), targetFiles) : [];
}

function stringOf(value: unknown): string | undefined {
  return Predicate.isString(value) ? value : undefined;
}

function stringEntries(value: unknown): ReadonlyArray<readonly [string, unknown]> {
  return Predicate.isObject(value) && !Array.isArray(value) ? Record.toEntries(value) : [];
}

function importsOf(imports: unknown): ReadonlyMap<string, ReadonlyArray<string>> {
  return new Map(
    Array.flatMap(stringEntries(imports), ([key, value]) =>
      String.startsWith("#")(key) ? [[key, targetFiles(value)] as const] : [],
    ),
  );
}

function scriptsOf(scripts: unknown): ReadonlyMap<string, string> {
  return new Map(
    Array.flatMap(stringEntries(scripts), ([key, value]) =>
      Predicate.isString(value) ? [[key, value] as const] : [],
    ),
  );
}

function exportTargetOf(value: unknown): ExportTarget {
  return value === null ? { kind: "blocked" } : { kind: "files", files: targetFiles(value) };
}

function exportsOf(exports: unknown): ReadonlyMap<string, ExportTarget> {
  if (exports === undefined || exports === null) {
    return new Map();
  }
  return Option.match(Schema.decodeUnknownOption(SubpathExports)(exports), {
    onNone: () => new Map([[".", exportTargetOf(exports)]]),
    onSome: (map) => {
      const entries = Record.toEntries(map);
      if (entries.length === 0) {
        return new Map();
      }
      const subpaths = Array.filter(entries, ([key]) => String.startsWith(".")(key));
      return subpaths.length > 0
        ? new Map(Array.map(subpaths, ([key, value]) => [key, exportTargetOf(value)]))
        : new Map([[".", exportTargetOf(exports)]]);
    },
  });
}

function patternKeyCompare(a: string, b: string): number {
  const baseA = Option.getOrElse(String.indexOf("*")(a), () => -1) + 1;
  const baseB = Option.getOrElse(String.indexOf("*")(b), () => -1) + 1;
  if (baseA !== baseB) {
    return baseB - baseA;
  }
  return b.length - a.length;
}

export const exportTarget: {
  (subpath: string): (exports: ReadonlyMap<string, ExportTarget>) => ExportTarget | undefined;
  (exports: ReadonlyMap<string, ExportTarget>, subpath: string): ExportTarget | undefined;
} = Function.dual(
  2,
  (exports: ReadonlyMap<string, ExportTarget>, subpath: string): ExportTarget | undefined => {
    if (exports.has(subpath)) {
      return exports.get(subpath);
    }
    let best: string | undefined;
    for (const key of exports.keys()) {
      const star = Option.getOrElse(String.indexOf("*")(key), () => -1);
      if (star === -1 || String.includes("*")(String.slice(star + 1)(key))) {
        continue;
      }
      const prefix = String.slice(0, star)(key);
      const suffix = String.slice(star + 1)(key);
      if (
        subpath.length >= key.length &&
        String.startsWith(prefix)(subpath) &&
        String.endsWith(suffix)(subpath) &&
        (best === undefined || patternKeyCompare(key, best) < 0)
      ) {
        best = key;
      }
    }
    return best === undefined ? undefined : exports.get(best);
  },
);

export const exportsSubpath: {
  (subpath: string): (exports: ReadonlyMap<string, ExportTarget>) => boolean;
  (exports: ReadonlyMap<string, ExportTarget>, subpath: string): boolean;
} = Function.dual(
  2,
  (exports: ReadonlyMap<string, ExportTarget>, subpath: string): boolean =>
    exportTarget(exports, subpath)?.kind === "files",
);

function declaredDependencies(
  manifest: typeof WorkspacePackageJson.Type,
): ReadonlyArray<DeclaredDependency> {
  return Array.flatMap(DEPENDENCY_FIELDS, (field) =>
    Array.map(Record.toEntries(manifest[field] ?? {}), ([name, spec]) => ({ name, spec, field })),
  );
}

type ReadWorkspace = {
  readonly workspace: DiscoveredWorkspace | undefined;
  readonly problems: ReadonlyArray<DiscoveryProblem>;
};

function readWorkspace(root: string, packageJson: string, canonicalDir: string): ReadWorkspace {
  const read = readJson(join(root, packageJson));
  if (Result.isFailure(read)) {
    return { workspace: undefined, problems: [{ file: packageJson, detail: read.failure }] };
  }
  const decoded = Schema.decodeUnknownResult(WorkspacePackageJson)(read.success, {
    errors: "all",
  });
  if (Result.isFailure(decoded)) {
    return {
      workspace: undefined,
      problems: [
        {
          file: packageJson,
          detail: `unreadable package.json fields (keep the file a JSON object whose dependency maps hold string values): ${decoded.failure.message}`,
        },
      ],
    };
  }
  const manifest = decoded.success;
  if (manifest.name === undefined || manifest.name.length === 0) {
    return {
      workspace: undefined,
      problems: [
        {
          file: packageJson,
          detail: 'workspace package.json has no "name", so no other workspace can depend on it',
        },
      ],
    };
  }
  return {
    workspace: {
      name: manifest.name,
      dir: dirname(packageJson),
      canonicalDir,
      packageJson,
      isPrivate: manifest.private === true,
      exports: exportsOf(manifest.exports),
      main: stringOf(manifest.main),
      module: stringOf(manifest.module),
      types: stringOf(manifest.types),
      browser: targetFiles(manifest.browser),
      bin: targetFiles(manifest.bin),
      imports: importsOf(manifest.imports),
      scripts: scriptsOf(manifest.scripts),
      dependencies: declaredDependencies(manifest),
    },
    problems:
      manifest.starship === undefined
        ? []
        : [
            {
              file: packageJson,
              detail: `package.json declares a "starship" block; delete it, because ${STARSHIP_CONFIG} alone declares ${manifest.name}'s kind`,
            },
          ],
  };
}

function discoverRootPackage(root: string, rootJson: unknown): Discovery {
  const named = Schema.decodeUnknownOption(Schema.Struct({ name: Schema.String }))(rootJson);
  if (Option.isNone(named) || named.value.name.length === 0) {
    return { workspaces: [], problems: [] };
  }
  const read = readWorkspace(root, "package.json", canonicalPath(root) ?? root);
  return {
    workspaces: read.workspace === undefined ? [] : [read.workspace],
    problems: read.problems,
  };
}

export function discoverWorkspaces(root: string): Discovery {
  const rootJson = join(root, "package.json");
  if (!existsSync(rootJson)) {
    return { workspaces: [], problems: [] };
  }
  const rootRead = readJson(rootJson);
  if (Result.isFailure(rootRead)) {
    return { workspaces: [], problems: [{ file: "package.json", detail: rootRead.failure }] };
  }
  const rootDecoded = Schema.decodeUnknownResult(RootPackageJson)(rootRead.success);
  if (Result.isFailure(rootDecoded)) {
    return {
      workspaces: [],
      problems: [
        {
          file: "package.json",
          detail: `"workspaces" must be an array of glob patterns: ${rootDecoded.failure.message}`,
        },
      ],
    };
  }

  if (rootDecoded.success.workspaces === undefined) {
    return discoverRootPackage(root, rootRead.success);
  }

  const includes: Array<string> = [];
  const excludes: Array<Bun.Glob> = [];
  for (const raw of patternsOf(rootDecoded.success.workspaces)) {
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
    for (const file of matchPackageJsons(root, pattern)) {
      if (!Array.some(excludes, (glob) => glob.match(dirname(file)))) {
        candidates.add(file);
      }
    }
  }

  const located = Array.flatMap([...candidates], (packageJson) => {
    const canonicalDir = canonicalPath(join(root, dirname(packageJson)));
    if (canonicalDir === undefined || canonicalDir === rootCanonical) {
      return [];
    }
    const direct =
      String.replaceAll("\\", "/")(relative(rootCanonical, canonicalDir)) === dirname(packageJson);
    return [{ packageJson, canonicalDir, direct }];
  });
  type LocatedCandidate = {
    readonly packageJson: string;
    readonly canonicalDir: string;
    readonly direct: boolean;
  };
  const byCanonical = new Map<string, { readonly packageJson: string; readonly direct: boolean }>();
  const locatedOrder = Order.combine(
    Order.mapInput(Order.Boolean, (candidate: LocatedCandidate) => !candidate.direct),
    Order.mapInput(localeOrder, (candidate: LocatedCandidate) => candidate.packageJson),
  );
  for (const candidate of Array.sort(located, locatedOrder)) {
    if (!byCanonical.has(candidate.canonicalDir)) {
      byCanonical.set(candidate.canonicalDir, candidate);
    }
  }
  const packageJsons = Array.map([...byCanonical], ([canonicalDir, { packageJson }]) => ({
    packageJson,
    canonicalDir,
  }));

  const workspaces: Array<DiscoveredWorkspace> = [];
  const problems: Array<DiscoveryProblem> = [];
  const packageJsonOrder = Order.mapInput(
    localeOrder,
    (entry: { readonly packageJson: string }) => entry.packageJson,
  );
  for (const { packageJson, canonicalDir } of Array.sort(packageJsons, packageJsonOrder)) {
    const read = readWorkspace(root, packageJson, canonicalDir);
    problems.push(...read.problems);
    if (read.workspace !== undefined) {
      workspaces.push(read.workspace);
    }
  }
  return { workspaces, problems };
}
