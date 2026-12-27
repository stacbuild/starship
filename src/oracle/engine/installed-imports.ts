import { readdirSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, resolve } from "node:path";
import type { BunPlugin } from "bun";
import { SKIPPED_DIRS, isOracleFile } from "../files.ts";

export const READ_NODE_ENV = { "process.env.NODE_ENV": "process.env.NODE_ENV" };

export const INSTALLED = "/node_modules/";
const VITEST = /^(?:@vitest\/|vite(?:st)?(?:\/|$))/;

const sharedResolved = new Map<string, string>();

export const installedKey = (path: string): string => {
  const start = path.indexOf(INSTALLED);
  return start < 0 ? path : path.slice(start + INSTALLED.length);
};

const resolveFrom = (specifier: string, importer: string, cache: Map<string, string>): string => {
  const directory = dirname(importer);
  const key = `${directory}\0${specifier}`;
  const known = cache.get(key) ?? realpathSync(Bun.resolveSync(specifier, directory));
  cache.set(key, known);
  return known;
};

export const leaveInstalled = (
  onInstalled: ((key: string, path: string) => void) | undefined,
  onVitest: (importer: string) => void,
  cache: Map<string, string> = sharedResolved,
): BunPlugin => ({
  name: "leave-installed-packages",
  setup: (build) => {
    build.onResolve({ filter: /^[^./#]/ }, ({ path, importer }) => {
      if (VITEST.test(path)) {
        onVitest(importer);
        return { path, external: true };
      }
      if (isBuiltin(path)) {
        return { path, external: true };
      }
      const real = resolveFrom(path, importer, cache);
      if (!real.includes(INSTALLED)) {
        return { path: real };
      }
      onInstalled?.(installedKey(real), real);
      return { path: real, external: true };
    });
  },
});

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

type RunModules = {
  readonly installed: ReadonlyMap<string, string>;
  readonly local: ReadonlyArray<string>;
  readonly isComplete: boolean;
};

const scanFiles = async (
  files: ReadonlyArray<string>,
  found: Map<string, string>,
  cache: Map<string, string>,
): Promise<ReadonlyArray<string> | undefined> => {
  try {
    const built = await Bun.build({
      entrypoints: [...files],
      format: "esm",
      target: "bun",
      plugins: [
        leaveInstalled(
          (key, path) => {
            found.set(key, path);
          },
          () => undefined,
          cache,
        ),
      ],
      ignoreDCEAnnotations: true,
      define: READ_NODE_ENV,
      metafile: true,
    });
    return built.success && built.metafile !== undefined
      ? Object.keys(built.metafile.inputs)
      : undefined;
  } catch {
    return undefined;
  }
};

export const findRunModules = async (files: ReadonlyArray<string>): Promise<RunModules> => {
  if (files.length === 0) {
    return { installed: new Map(), local: [], isComplete: true };
  }
  const found = new Map<string, string>();
  const cache = new Map<string, string>();
  const together = await scanFiles(files, found, cache);
  const scans =
    together !== undefined
      ? [together]
      : await Promise.all(files.map((file) => scanFiles([file], found, cache)));
  return {
    installed: new Map([...found].toSorted(([a], [b]) => (a < b ? -1 : 1))),
    local: [...new Set(scans.flatMap((inputs) => inputs ?? []).map((path) => resolve(path)))],
    isComplete: scans.every((inputs) => inputs !== undefined),
  };
};

export const findInstalledModules = async (root: string): Promise<ReadonlyMap<string, string>> =>
  (await findRunModules(oracleFilesUnder(root))).installed;
