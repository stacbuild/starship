import { statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { packageNameOf } from "../../core/index.ts";
import { isRelativeSpecifier } from "./scope.ts";

export type ResolvablePackage = {
  readonly name: string;
  readonly dir: string;
  readonly exports: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly main?: string;
};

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

function exportedTargets(pkg: ResolvablePackage, subpath: string): ReadonlyArray<string> {
  const keys = Object.keys(pkg.exports);
  if (keys.length === 0) {
    return [subpath.length === 0 ? (pkg.main ?? "index") : subpath.slice(1)];
  }
  const key = subpath.length === 0 ? "." : `.${subpath}`;
  const exact = pkg.exports[key];
  if (exact !== undefined) {
    return exact;
  }
  return keys.flatMap((pattern) => {
    const star = pattern.indexOf("*");
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    if (
      star === -1 ||
      key.length < prefix.length + suffix.length ||
      !key.startsWith(prefix) ||
      !key.endsWith(suffix)
    ) {
      return [];
    }
    const match = key.slice(prefix.length, key.length - suffix.length);
    return (pkg.exports[pattern] ?? []).map((target) => target.replaceAll("*", match));
  });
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
  return exportedTargets(pkg, specifier.slice(pkg.name.length)).flatMap((target) =>
    fileCandidates(resolve(root, pkg.dir, target)),
  );
}
