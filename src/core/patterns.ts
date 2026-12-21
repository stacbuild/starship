import { Schema } from "effect";

const PACKAGE_PATTERN =
  /^(?:(?:@[a-z0-9*][a-z0-9._*-]*\/)?[a-z0-9*][a-z0-9._*-]*|[a-z][a-z0-9]*:[a-z0-9*][a-z0-9._*-]*)$/;

const MODULE_PATTERN =
  /^(?:(?:@[a-z0-9*][a-z0-9._*-]*\/)?[a-z0-9*][a-z0-9._*-]*|[a-z][a-z0-9]*:[a-z0-9*][a-z0-9._*-]*)(?:\/[a-z0-9*][a-z0-9._*-]*)*$/;

const PATTERN_LITERAL = /[.+?^${}()|[\]\\]/g;

export const PackagePattern = Schema.String.check(Schema.isPattern(PACKAGE_PATTERN));

export type PackagePattern = typeof PackagePattern.Type;

export const ModulePattern = Schema.String.check(Schema.isPattern(MODULE_PATTERN));

export type ModulePattern = typeof ModulePattern.Type;

export type PackageExports = Readonly<Record<string, ReadonlyArray<string>>>;

export function packageNameOf(specifier: string): string {
  return specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/");
}

const isPathSpecifier = (specifier: string): boolean =>
  specifier.startsWith(".") || specifier.startsWith("/");

const patternSource = (pattern: string): string =>
  pattern.replaceAll(PATTERN_LITERAL, String.raw`\$&`).replaceAll("*", "[^/]*");

export function matchPackagePattern(pattern: string, specifier: string): boolean {
  return (
    !isPathSpecifier(specifier) &&
    new RegExp(`^${patternSource(pattern)}$`).test(packageNameOf(specifier))
  );
}

export function matchModulePattern(pattern: string, specifier: string): boolean {
  return (
    !isPathSpecifier(specifier) && new RegExp(`^${patternSource(pattern)}(?:/|$)`).test(specifier)
  );
}

export function exportTargets(
  exports: PackageExports,
  main: string | undefined,
  subpath: string,
): ReadonlyArray<string> {
  const entries = Object.entries(exports);
  if (entries.length === 0) {
    return [subpath === "" ? (main ?? "index") : subpath.slice(1)];
  }
  const key = subpath === "" ? "." : `.${subpath}`;
  const exact = exports[key];
  if (exact !== undefined) {
    return exact;
  }
  return entries.flatMap(([pattern, targets]) => {
    const star = pattern.indexOf("*");
    const prefix = pattern.slice(0, star);
    const suffix = pattern.slice(star + 1);
    return star === -1 ||
      suffix.includes("*") ||
      prefix.length + suffix.length > key.length ||
      !key.startsWith(prefix) ||
      !key.endsWith(suffix)
      ? []
      : targets.map((target) =>
          target.replaceAll("*", key.slice(prefix.length, key.length - suffix.length)),
        );
  });
}
