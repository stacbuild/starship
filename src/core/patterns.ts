import { Array, Function, Option, Record, Schema, String } from "effect";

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
  return Array.join(
    Array.take(String.split(specifier, "/"), String.startsWith("@")(specifier) ? 2 : 1),
    "/",
  );
}

const isPathSpecifier = (specifier: string): boolean =>
  String.startsWith(".")(specifier) || String.startsWith("/")(specifier);

const patternSource = (pattern: string): string =>
  String.replaceAll(
    "*",
    "[^/]*",
  )(String.replaceAll(PATTERN_LITERAL, globalThis.String.raw`\$&`)(pattern));

export const matchPackagePattern: {
  (specifier: string): (pattern: string) => boolean;
  (pattern: string, specifier: string): boolean;
} = Function.dual(
  2,
  (pattern: string, specifier: string): boolean =>
    !isPathSpecifier(specifier) &&
    new RegExp(`^${patternSource(pattern)}$`).test(packageNameOf(specifier)),
);

export const matchModulePattern: {
  (specifier: string): (pattern: string) => boolean;
  (pattern: string, specifier: string): boolean;
} = Function.dual(
  2,
  (pattern: string, specifier: string): boolean =>
    !isPathSpecifier(specifier) && new RegExp(`^${patternSource(pattern)}(?:/|$)`).test(specifier),
);

export const exportTargets: {
  (main: string | undefined, subpath: string): (exports: PackageExports) => ReadonlyArray<string>;
  (exports: PackageExports, main: string | undefined, subpath: string): ReadonlyArray<string>;
} = Function.dual(
  3,
  (exports: PackageExports, main: string | undefined, subpath: string): ReadonlyArray<string> => {
    const entries = Record.toEntries(exports);
    if (entries.length === 0) {
      return [subpath === "" ? (main ?? "index") : String.slice(1)(subpath)];
    }
    const key = subpath === "" ? "." : `.${subpath}`;
    const exact = exports[key];
    if (exact !== undefined) {
      return exact;
    }
    return Array.flatMap(entries, ([pattern, targets]) => {
      const star = Option.getOrElse(String.indexOf("*")(pattern), () => -1);
      const prefix = String.slice(0, star)(pattern);
      const suffix = String.slice(star + 1)(pattern);
      return star === -1 ||
        String.includes("*")(suffix) ||
        prefix.length + suffix.length > key.length ||
        !String.startsWith(prefix)(key) ||
        !String.endsWith(suffix)(key)
        ? []
        : Array.map(targets, (target) =>
            String.replaceAll(
              "*",
              String.slice(prefix.length, key.length - suffix.length)(key),
            )(target),
          );
    });
  },
);
