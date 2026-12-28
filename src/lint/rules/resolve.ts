import { statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { exportTargets, packageNameOf } from "../../core/index.ts";
import { Schema } from "effect";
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
    ...(COMPILED_TO_SOURCE.get(extension) ?? []).map(
      (swapped) => base.slice(0, -extension.length) + swapped,
    ),
    ...SOURCE_EXTENSIONS.map((sourceExtension) => base + sourceExtension),
    ...SOURCE_EXTENSIONS.map((sourceExtension) => join(base, `index${sourceExtension}`)),
  ];
  const existing = candidates.filter(exists);
  return existing.length > 0 ? existing : [base];
}

const withoutQuery = (specifier: string): string => specifier.replace(/\?.*$/, "");

export function subpathImportTargets(
  pkg: ResolvablePackage,
  specifier: string,
): ReadonlyArray<string> {
  const imports = Object.entries(pkg.imports ?? {}).map(
    ([key, targets]): [string, ReadonlyArray<string>] => [`./${key.slice(1)}`, targets],
  );
  return imports.length === 0
    ? []
    : exportTargets(Object.fromEntries(imports), undefined, `/${withoutQuery(specifier).slice(1)}`);
}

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
  if (Object.hasOwn(mappings, specifier)) {
    return mappings[specifier] ?? [];
  }
  let longest = -1;
  let mapped: ReadonlyArray<string> = [];
  for (const [pattern, targets] of Object.entries(mappings)) {
    const star = pattern.indexOf("*");
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    const matches =
      star > longest &&
      specifier.length >= prefix.length + suffix.length &&
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix);
    if (matches) {
      const middle = specifier.slice(prefix.length, specifier.length - suffix.length);
      longest = star;
      mapped = targets.map((target) => target.replaceAll("*", () => middle));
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

export function tsconfigPathTarget(
  { root, packages = [] }: Repository,
  fromFile: string,
  specifier: string,
): string | undefined {
  const paths = importerOf(packages, root, fromFile)?.paths;
  return paths === undefined || isRelativeSpecifier(specifier)
    ? undefined
    : mappedTargets(paths.mappings, withoutQuery(specifier))
        .flatMap((target) => fileCandidates(resolve(root, paths.base, target)))
        .find((path) => isRepositoryFile(root, path));
}

function declaredTargets(
  packages: ReadonlyArray<ResolvablePackage>,
  importer: ResolvablePackage | undefined,
  specifier: string,
): ReadonlyArray<string> {
  if (specifier.startsWith("#")) {
    return importer === undefined
      ? []
      : subpathImportTargets(importer, specifier)
          .filter(isRelativeSpecifier)
          .map((target) => join(importer.dir, target));
  }
  const name = packageNameOf(specifier);
  const pkg = packages.find((candidate) => candidate.name === name);
  return pkg === undefined
    ? []
    : exportTargets(pkg.exports, pkg.main, specifier.slice(name.length)).map((target) =>
        join(pkg.dir, target),
      );
}

export function resolveModuleTargets(
  fromFile: string,
  specifier: string,
  packages: ReadonlyArray<ResolvablePackage>,
  root: string,
): ReadonlyArray<ReadonlyArray<string>> {
  const module = withoutQuery(specifier);
  if (isRelativeSpecifier(module)) {
    return [fileCandidates(resolve(dirname(fromFile), module))];
  }
  const aliased = tsconfigPathTarget({ root, packages }, fromFile, module);
  return aliased === undefined
    ? declaredTargets(packages, importerOf(packages, root, fromFile), module).map((target) =>
        fileCandidates(resolve(root, target)),
      )
    : [[aliased]];
}

export function resolveModuleFiles(
  fromFile: string,
  specifier: string,
  packages: ReadonlyArray<ResolvablePackage>,
  root: string,
): ReadonlyArray<string> {
  return resolveModuleTargets(fromFile, specifier, packages, root).flat();
}

export function repositoryTargets(
  { root, packages = [] }: Repository,
  fromFile: string,
  specifier: string,
): ReadonlyArray<string> {
  return resolveModuleTargets(fromFile, specifier, packages, root)
    .flatMap(([first]) => first ?? [])
    .filter((target) => repoRelative(root, target) !== undefined);
}
