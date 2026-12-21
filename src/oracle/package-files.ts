import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { Option, Schema } from "effect";
import { isOracleFile } from "./files.ts";
import { SKIPPED_DIRS } from "./vitest.ts";

type PackageInfo = {
  readonly dir: string;
  readonly name?: string;
};

const packageCache = new Map<string, PackageInfo | undefined>();

const PackageJson = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
});

const decodePackageJson = Schema.decodeUnknownOption(Schema.fromJsonString(PackageJson));

function readPackage(dir: string): PackageInfo | undefined {
  const path = join(dir, "package.json");
  if (!existsSync(path)) {
    return undefined;
  }
  const manifest = Option.getOrUndefined(decodePackageJson(readFileSync(path, "utf8")));
  const name = manifest?.name;
  if (name === undefined || name.length === 0) {
    return undefined;
  }
  return { dir, name };
}

export function nearestPackage(filename: string): PackageInfo | undefined {
  let dir = dirname(resolve(filename));
  const visited: Array<string> = [];
  while (true) {
    if (packageCache.has(dir)) {
      const cached = packageCache.get(dir);
      for (const seen of visited) {
        packageCache.set(seen, cached);
      }
      return cached;
    }
    visited.push(dir);
    const found = readPackage(dir);
    const parent = dirname(dir);
    if (found !== undefined || parent === dir) {
      for (const seen of visited) {
        packageCache.set(seen, found);
      }
      return found;
    }
    dir = parent;
  }
}

export function clearPackageCache(): void {
  packageCache.clear();
}

export function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

export function walkPackage(
  packageDir: string,
  start: string,
  keep: (name: string) => boolean,
): ReadonlyArray<string> {
  const found: Array<string> = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (
          !entry.name.startsWith(".") &&
          !SKIPPED_DIRS.includes(entry.name) &&
          !existsSync(join(full, "package.json"))
        ) {
          walk(full);
        }
      } else if (entry.isFile() && keep(entry.name)) {
        found.push(relative(packageDir, full).replaceAll("\\", "/"));
      }
    }
  };
  if (isDirectory(start)) {
    walk(start);
  }
  return found.toSorted((a, b) => a.localeCompare(b));
}

export function discoverOracleFiles(packageDir: string): ReadonlyArray<string> {
  return walkPackage(packageDir, packageDir, isOracleFile);
}
