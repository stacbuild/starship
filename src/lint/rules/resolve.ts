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
});

type ResolvablePackage = typeof ResolvablePackage.Type;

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

export function resolveModuleFiles(
  fromFile: string,
  specifier: string,
  packages: ReadonlyArray<ResolvablePackage>,
  root: string,
): ReadonlyArray<string> {
  if (isRelativeSpecifier(specifier)) {
    return fileCandidates(resolve(dirname(fromFile), specifier));
  }
  const name = packageNameOf(specifier);
  const pkg = packages.find((candidate) => candidate.name === name);
  if (pkg === undefined) {
    return [];
  }
  return exportTargets(pkg.exports, pkg.main, specifier.slice(pkg.name.length)).flatMap((target) =>
    fileCandidates(resolve(root, pkg.dir, target)),
  );
}
