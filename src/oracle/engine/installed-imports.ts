import { readdirSync, realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join } from "node:path";
import type { BunPlugin } from "bun";
import { SKIPPED_DIRS, isOracleFile } from "../files.ts";

export const READ_NODE_ENV = { "process.env.NODE_ENV": "process.env.NODE_ENV" };

export const INSTALLED = "/node_modules/";
const VITEST = /^(?:@vitest\/|vite(?:st)?(?:\/|$))/;

const resolved = new Map<string, string>();

export const installedKey = (path: string): string => {
  const start = path.indexOf(INSTALLED);
  return start < 0 ? path : path.slice(start + INSTALLED.length);
};

const resolveFrom = (specifier: string, importer: string): string => {
  const directory = dirname(importer);
  const key = `${directory}\0${specifier}`;
  const known = resolved.get(key) ?? realpathSync(Bun.resolveSync(specifier, directory));
  resolved.set(key, known);
  return known;
};

export const leaveInstalled = (
  onInstalled: ((key: string, path: string) => void) | undefined,
  onVitest: (importer: string) => void,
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
      const real = resolveFrom(path, importer);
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

export const findInstalledModules = async (root: string): Promise<ReadonlyMap<string, string>> => {
  const found = new Map<string, string>();
  await Promise.allSettled(
    oracleFilesUnder(root).map((file) =>
      Bun.build({
        entrypoints: [file],
        format: "esm",
        target: "bun",
        plugins: [
          leaveInstalled(
            (key, path) => {
              found.set(key, path);
            },
            () => undefined,
          ),
        ],
        ignoreDCEAnnotations: true,
        define: READ_NODE_ENV,
      }),
    ),
  );
  return new Map([...found].toSorted(([a], [b]) => (a < b ? -1 : 1)));
};
