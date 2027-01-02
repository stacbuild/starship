import { statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { exportTargets, packageNameOf } from "../../core/index.ts";
import { Array, Function, Option, Record, Schema, String } from "effect";
import { isRelativeSpecifier, owningWorkspace, repoRelative } from "./scope.ts";

const TargetTable = Schema.Record(Schema.String, Schema.Array(Schema.String));

export const ResolvablePackage = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  exports: TargetTable,
  main: Schema.optionalKey(Schema.String),
  imports: Schema.optionalKey(TargetTable),
  paths: Schema.optionalKey(Schema.Struct({ base: Schema.String, mappings: TargetTable })),
});

export type ResolvablePackage = typeof ResolvablePackage.Type;

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

const COMPILED_TO_SOURCE: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  [".js", [".ts", ".tsx"]],
  [".jsx", [".tsx"]],
  [".mjs", [".mts"]],
  [".cjs", [".cts"]],
]);

function exists(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false }) !== undefined;
  } catch {
    return false;
  }
}

const isFile = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isFile() === true;

export function fileCandidates(base: string): ReadonlyArray<string> {
  const extension = extname(base);
  const candidates = [
    base,
    ...Array.map(
      COMPILED_TO_SOURCE.get(extension) ?? [],
      (swapped) => String.slice(0, -extension.length)(base) + swapped,
    ),
    ...Array.map(SOURCE_EXTENSIONS, (sourceExtension) => base + sourceExtension),
    ...Array.map(SOURCE_EXTENSIONS, (sourceExtension) => join(base, `index${sourceExtension}`)),
  ];
  const existing = Array.filter(candidates, exists);
  return existing.length > 0 ? existing : [base];
}

const withoutQuery = (specifier: string): string => String.replace(/\?.*$/, "")(specifier);

export const subpathImportTargets: {
  (specifier: string): (pkg: ResolvablePackage) => ReadonlyArray<string>;
  (pkg: ResolvablePackage, specifier: string): ReadonlyArray<string>;
} = Function.dual(2, (pkg: ResolvablePackage, specifier: string): ReadonlyArray<string> => {
  const imports = Array.map(
    Record.toEntries(pkg.imports ?? {}),
    ([key, targets]): [string, ReadonlyArray<string>] => [`./${String.slice(1)(key)}`, targets],
  );
  return imports.length === 0
    ? []
    : exportTargets(
        Record.fromEntries(imports),
        undefined,
        `/${String.slice(1)(withoutQuery(specifier))}`,
      );
});

type Repository = {
  readonly root: string;
  readonly packages?: ReadonlyArray<ResolvablePackage>;
};

const importers = new WeakMap<
  ReadonlyArray<ResolvablePackage>,
  Map<string, ResolvablePackage | undefined>
>();

function importerOf(
  packages: ReadonlyArray<ResolvablePackage>,
  root: string,
  fromFile: string,
): ResolvablePackage | undefined {
  const known = importers.get(packages) ?? new Map<string, ResolvablePackage | undefined>();
  importers.set(packages, known);
  const dir = dirname(fromFile);
  if (!known.has(dir)) {
    const rel = repoRelative(root, fromFile);
    known.set(dir, rel === undefined ? undefined : owningWorkspace(packages, rel));
  }
  return known.get(dir);
}

function mappedTargets(
  mappings: Readonly<Record<string, ReadonlyArray<string>>>,
  specifier: string,
): ReadonlyArray<string> {
  if (Record.has(mappings, specifier)) {
    return mappings[specifier] ?? [];
  }
  let longest = -1;
  let mapped: ReadonlyArray<string> = [];
  for (const [pattern, targets] of Record.toEntries(mappings)) {
    const star = Option.getOrElse(String.indexOf("*")(pattern), () => -1);
    const prefix = String.slice(0, star)(pattern);
    const suffix = String.slice(star + 1)(pattern);
    const matches =
      star > longest &&
      specifier.length >= prefix.length + suffix.length &&
      String.startsWith(prefix)(specifier) &&
      String.endsWith(suffix)(specifier);
    if (matches) {
      const middle = String.slice(prefix.length, specifier.length - suffix.length)(specifier);
      longest = star;
      mapped = Array.map(targets, (target) => Array.join(String.split(target, "*"), middle));
    }
  }
  return mapped;
}

const inNodeModules = (rel: string): boolean => /(?:^|[\\/])node_modules[\\/]/.test(rel);

function isRepositoryFile(root: string, path: string): boolean {
  const rel = repoRelative(root, path);
  return (
    rel !== undefined && !inNodeModules(rel) && !inNodeModules(relative(root, path)) && isFile(path)
  );
}

export const tsconfigPathTarget: {
  (fromFile: string, specifier: string): (arg0: Repository) => string | undefined;
  (arg0: Repository, fromFile: string, specifier: string): string | undefined;
} = Function.dual(
  3,
  (
    { root, packages = [] }: Repository,
    fromFile: string,
    specifier: string,
  ): string | undefined => {
    const paths = importerOf(packages, root, fromFile)?.paths;
    return paths === undefined || isRelativeSpecifier(specifier)
      ? undefined
      : Option.getOrUndefined(
          Array.findFirst(
            Array.flatMap(mappedTargets(paths.mappings, withoutQuery(specifier)), (target) =>
              fileCandidates(resolve(root, paths.base, target)),
            ),
            (path) => isRepositoryFile(root, path),
          ),
        );
  },
);

function declaredTargets(
  packages: ReadonlyArray<ResolvablePackage>,
  importer: ResolvablePackage | undefined,
  specifier: string,
): ReadonlyArray<string> {
  if (String.startsWith("#")(specifier)) {
    return importer === undefined
      ? []
      : Array.map(
          Array.filter(subpathImportTargets(importer, specifier), isRelativeSpecifier),
          (target) => join(importer.dir, target),
        );
  }
  const name = packageNameOf(specifier);
  const pkg = Option.getOrUndefined(
    Array.findFirst(packages, (candidate) => candidate.name === name),
  );
  return pkg === undefined
    ? []
    : Array.map(
        exportTargets(pkg.exports, pkg.main, String.slice(name.length)(specifier)),
        (target) => join(pkg.dir, target),
      );
}

export const resolveModuleTargets: {
  (
    specifier: string,
    packages: ReadonlyArray<ResolvablePackage>,
    root: string,
  ): (fromFile: string) => ReadonlyArray<ReadonlyArray<string>>;
  (
    fromFile: string,
    specifier: string,
    packages: ReadonlyArray<ResolvablePackage>,
    root: string,
  ): ReadonlyArray<ReadonlyArray<string>>;
} = Function.dual(
  4,
  (
    fromFile: string,
    specifier: string,
    packages: ReadonlyArray<ResolvablePackage>,
    root: string,
  ): ReadonlyArray<ReadonlyArray<string>> => {
    const module = withoutQuery(specifier);
    if (isRelativeSpecifier(module)) {
      return [fileCandidates(resolve(dirname(fromFile), module))];
    }
    const aliased = tsconfigPathTarget({ root, packages }, fromFile, module);
    return aliased === undefined
      ? Array.map(
          declaredTargets(packages, importerOf(packages, root, fromFile), module),
          (target) => fileCandidates(resolve(root, target)),
        )
      : [[aliased]];
  },
);

export const resolveModuleFiles: {
  (
    specifier: string,
    packages: ReadonlyArray<ResolvablePackage>,
    root: string,
  ): (fromFile: string) => ReadonlyArray<string>;
  (
    fromFile: string,
    specifier: string,
    packages: ReadonlyArray<ResolvablePackage>,
    root: string,
  ): ReadonlyArray<string>;
} = Function.dual(
  4,
  (
    fromFile: string,
    specifier: string,
    packages: ReadonlyArray<ResolvablePackage>,
    root: string,
  ): ReadonlyArray<string> => resolveModuleTargets(fromFile, specifier, packages, root).flat(),
);

export const repositoryTargets: {
  (fromFile: string, specifier: string): (arg0: Repository) => ReadonlyArray<string>;
  (arg0: Repository, fromFile: string, specifier: string): ReadonlyArray<string>;
} = Function.dual(
  3,
  (
    { root, packages = [] }: Repository,
    fromFile: string,
    specifier: string,
  ): ReadonlyArray<string> =>
    Array.filter(
      Array.flatMap(resolveModuleTargets(fromFile, specifier, packages, root), ([first]) =>
        first === undefined ? [] : [first],
      ),
      (target) => repoRelative(root, target) !== undefined,
    ),
);
