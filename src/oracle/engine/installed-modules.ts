import { readdirSync } from "node:fs";
import { builtinModules } from "node:module";
import { join } from "node:path";
import { isOracleFile } from "../files.ts";
import { SKIPPED_DIRS } from "../vitest.ts";
import { bundleFile } from "./bundling.ts";
import { GUARDED_MODULES } from "./guards.ts";

export const GUARDED = "guarded-builtin";

const BUN_MODULES: ReadonlySet<string> = new Set(["bun", "undici", "ws"]);

const oracleFilesUnder = (directory: string): ReadonlyArray<string> =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return entry.name.startsWith(".") || SKIPPED_DIRS.includes(entry.name)
        ? []
        : oracleFilesUnder(path);
    }
    return isOracleFile(entry.name) ? [path] : [];
  });

export const findInstalledModules = async (root: string): Promise<ReadonlyMap<string, string>> => {
  const found = new Map<string, string>();
  await Promise.allSettled(
    oracleFilesUnder(root).map((file) =>
      bundleFile({
        file,
        replaced: new Map(),
        onInstalled: (key, path) => {
          found.set(key, path);
        },
      }),
    ),
  );
  return new Map([...found].toSorted(([a], [b]) => (a < b ? -1 : 1)));
};

const builtins = (): ReadonlyArray<readonly [key: string, source: string]> =>
  builtinModules.flatMap((name) => {
    const source = GUARDED_MODULES.includes(name) ? `${GUARDED}:${name}` : name;
    return name.includes(":") || BUN_MODULES.has(name)
      ? [[name, source]]
      : [
          [name, source],
          [`node:${name}`, source],
        ];
  });

export const installedModulesSource = (modules: ReadonlyMap<string, string>): string => {
  const entries = [...builtins(), ...modules].map(
    ([key, source]) => `[${JSON.stringify(key)}, () => import(${JSON.stringify(source)})]`,
  );
  return `export const installedModules = new Map([\n${entries.join(",\n")}\n]);`;
};
