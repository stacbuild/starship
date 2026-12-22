import { statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { exportTargets, packageNameOf } from "../../core/index.ts";
import { Schema } from "effect";
import { isRelativeSpecifier } from "./scope.ts";

export const ResolvablePackage = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  exports: Schema.Record(Schema.String, Schema.Array(Schema.String)),
  main: Schema.optionalKey(Schema.String),
  imports: Schema.optionalKey(Schema.Record(Schema.String, Schema.Array(Schema.String))),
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

export function subpathImportTargets(
  pkg: ResolvablePackage,
  specifier: string,
): ReadonlyArray<string> {
  const imports = Object.entries(pkg.imports ?? {}).map(
    ([key, targets]): [string, ReadonlyArray<string>] => [`./${key.slice(1)}`, targets],
  );
  return imports.length === 0
    ? []
    : exportTargets(Object.fromEntries(imports), undefined, `/${specifier.slice(1)}`);
}

export function resolveModuleTargets(
  fromFile: string,
  specifier: string,
  packages: ReadonlyArray<ResolvablePackage>,
  root: string,
): ReadonlyArray<ReadonlyArray<string>> {
  if (isRelativeSpecifier(specifier)) {
    return [fileCandidates(resolve(dirname(fromFile), specifier))];
  }
  const name = packageNameOf(specifier);
  const pkg = packages.find((candidate) => candidate.name === name);
  if (pkg === undefined) {
    return [];
  }
  return exportTargets(pkg.exports, pkg.main, specifier.slice(pkg.name.length)).map((target) =>
    fileCandidates(resolve(root, pkg.dir, target)),
  );
}

export function resolveModuleFiles(
  fromFile: string,
  specifier: string,
  packages: ReadonlyArray<ResolvablePackage>,
  root: string,
): ReadonlyArray<string> {
  return resolveModuleTargets(fromFile, specifier, packages, root).flat();
}
