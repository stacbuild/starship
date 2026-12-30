import { realpathSync } from "node:fs";
import { join, relative } from "node:path";
import { Array, Function, Result, String } from "effect";
import { discoverWorkspaces, holds } from "../dag/index.ts";
import { matchesPackage } from "../oracle/law-view.ts";

type SelectedPackage = { readonly name: string; readonly dir: string };

export type PackageScope = ReadonlyArray<SelectedPackage>;

type PackageArgs = {
  readonly packages: ReadonlyArray<string>;
  readonly rest: ReadonlyArray<string>;
};

const FLAG = "--package";

const INLINE = `${FLAG}=`;

function isPackageFlag(arg: string): boolean {
  return arg === FLAG || String.startsWith(INLINE)(arg);
}

export function packageValues(
  value: string | undefined,
): Result.Result<ReadonlyArray<string>, string> {
  const names = Array.filter(
    Array.map(String.split(value ?? "", ","), (name) => String.trim(name)),
    (name) => name.length > 0,
  );
  return value === undefined || String.startsWith("-")(value) || names.length === 0
    ? Result.fail("--package needs a package name")
    : Result.succeed(names);
}

export function takePackageArgs(args: ReadonlyArray<string>): Result.Result<PackageArgs, string> {
  const packages: Array<string> = [];
  const rest: Array<string> = [];
  let index = 0;
  while (index < args.length) {
    const arg = args[index] ?? "";
    if (arg === "--") {
      rest.push(...args.slice(index));
      break;
    }
    index++;
    if (!isPackageFlag(arg)) {
      rest.push(arg);
      continue;
    }
    const names = packageValues(arg === FLAG ? args[index++] : String.slice(INLINE.length)(arg));
    if (Result.isFailure(names)) {
      return Result.fail(names.failure);
    }
    packages.push(...names.success);
  }
  return Result.succeed({ packages, rest });
}

function normalizedDir(path: string): string {
  const dir = String.replace(
    /\/+$/,
    "",
  )(String.replace(/^\.\//, "")(String.replaceAll("\\", "/")(path)));
  return dir === "" ? "." : dir;
}

function packagesOf(root: string): PackageScope {
  return Array.map(discoverWorkspaces(root).workspaces, ({ name, dir }) => ({ name, dir }));
}

function matches({ name, dir }: SelectedPackage, filter: string): boolean {
  return matchesPackage(name, filter) || dir === normalizedDir(filter);
}

export const selectPackages: {
  (filters: ReadonlyArray<string>): (root: string) => Result.Result<PackageScope, string>;
  (root: string, filters: ReadonlyArray<string>): Result.Result<PackageScope, string>;
} = Function.dual(
  2,
  (root: string, filters: ReadonlyArray<string>): Result.Result<PackageScope, string> => {
    const known = packagesOf(root);
    const unknown = Array.filter(
      filters,
      (filter) => !Array.some(known, (candidate) => matches(candidate, filter)),
    );
    return unknown.length > 0
      ? Result.fail(`no workspace matches --package ${Array.join(unknown, ", ")}`)
      : Result.succeed(
          Array.filter(known, (candidate) =>
            Array.some(filters, (filter) => matches(candidate, filter)),
          ),
        );
  },
);

export const scopeDirs: {
  (scope: PackageScope): (root: string) => ReadonlyArray<string>;
  (root: string, scope: PackageScope): ReadonlyArray<string>;
} = Function.dual(2, (root: string, scope: PackageScope): ReadonlyArray<string> =>
  Array.flatMap(packagesOf(root), ({ name, dir }) =>
    Array.some(scope, (selected) => selected.name === name || selected.dir === dir) ? [dir] : [],
  ),
);

export const inDirs: {
  (file: string): (dirs: ReadonlyArray<string>) => boolean;
  (dirs: ReadonlyArray<string>, file: string): boolean;
} = Function.dual(2, (dirs: ReadonlyArray<string>, file: string): boolean =>
  Array.some(dirs, (dir) => holds(dir, file)),
);

export function lintPackageArgs(dirs: ReadonlyArray<string>): ReadonlyArray<string> {
  return dirs.length === 0 ? [] : ["--no-error-on-unmatched-pattern", ...dirs];
}

export const lintArgsOf: {
  (
    root: string,
    cwd: string,
  ): (args: ReadonlyArray<string>) => Result.Result<ReadonlyArray<string>, string>;
  (
    args: ReadonlyArray<string>,
    root: string,
    cwd: string,
  ): Result.Result<ReadonlyArray<string>, string>;
} = Function.dual(
  3,
  (
    args: ReadonlyArray<string>,
    root: string,
    cwd: string,
  ): Result.Result<ReadonlyArray<string>, string> => {
    const taken = takePackageArgs(args);
    if (Result.isFailure(taken) || taken.success.packages.length === 0) {
      return Result.map(taken, ({ rest }) => rest);
    }
    const { packages, rest } = taken.success;
    const [from, base] = [realpathSync(cwd), realpathSync(root)];
    return Result.map(selectPackages(root, packages), (scope) => {
      const [quiet = "", ...targets] = lintPackageArgs(
        Array.map(scope, ({ dir }) => {
          const target = relative(from, join(base, dir));
          return target === "" ? "." : target;
        }),
      );
      return [quiet, ...rest, ...targets];
    });
  },
);
