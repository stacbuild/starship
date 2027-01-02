import { Array, Function, Option, Order, Record, String } from "effect";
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
  const start = Option.getOrElse(String.indexOf(INSTALLED)(path), () => -1);
  return start < 0 ? path : String.slice(start + INSTALLED.length)(path);
};

const resolveFrom = (specifier: string, importer: string, cache: Map<string, string>): string => {
  const directory = dirname(importer);
  const key = `${directory}\0${specifier}`;
  const known = cache.get(key) ?? realpathSync(Bun.resolveSync(specifier, directory));
  cache.set(key, known);
  return known;
};

export const leaveInstalled: {
  (
    onVitest: (importer: string) => void,
    cache?: Map<string, string>,
  ): (onInstalled: ((key: string, path: string) => void) | undefined) => BunPlugin;
  (
    onInstalled: ((key: string, path: string) => void) | undefined,
    onVitest: (importer: string) => void,
    cache?: Map<string, string>,
  ): BunPlugin;
} = Function.dual(
  (args) => args.length >= 2 && typeof args[1] === "function",
  (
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
        if (!String.includes(INSTALLED)(real)) {
          return { path: real };
        }
        onInstalled?.(installedKey(real), real);
        return { path: real, external: true };
      });
    },
  }),
);

const oracleFilesUnder = (directory: string): ReadonlyArray<string> =>
  Array.flatMap(readdirSync(directory, { withFileTypes: true }), (entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return String.startsWith(".")(entry.name) || SKIPPED_DIRS.includes(entry.name)
        ? []
        : oracleFilesUnder(path);
    }
    return isOracleFile(entry.name) ? [path] : [];
  });

export type RunModules = {
  readonly installed: ReadonlyMap<string, string>;
  readonly local: ReadonlyArray<string>;
  readonly imports: ReadonlyMap<string, ReadonlyArray<string>>;
  readonly isComplete: boolean;
};

type ScannedImports = ReadonlyArray<readonly [string, ReadonlyArray<string>]>;

const scanFiles = async (
  files: ReadonlyArray<string>,
  found: Map<string, string>,
  cache: Map<string, string>,
): Promise<ScannedImports | undefined> => {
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
      ? Array.map(Record.toEntries(built.metafile.inputs), ([path, { imports }]) => [
          resolve(path),
          Array.flatMap(imports, (each) => (each.external === true ? [] : [resolve(each.path)])),
        ])
      : undefined;
  } catch {
    return undefined;
  }
};

export const findRunModules = async (files: ReadonlyArray<string>): Promise<RunModules> => {
  if (files.length === 0) {
    return { installed: new Map(), local: [], imports: new Map(), isComplete: true };
  }
  const found = new Map<string, string>();
  const cache = new Map<string, string>();
  const together = await scanFiles(files, found, cache);
  const scans =
    together !== undefined
      ? [together]
      : await Promise.all(Array.map(files, (file) => scanFiles([file], found, cache)));
  const imports = new Map<string, ReadonlyArray<string>>();
  for (const [path, imported] of Array.flatMap(scans, (scanned) => scanned ?? [])) {
    imports.set(path, Array.dedupe([...(imports.get(path) ?? []), ...imported]));
  }
  return {
    installed: new Map(
      Array.sort(
        [...found],
        Order.make<readonly [string, string]>(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      ),
    ),
    local: [...imports.keys()],
    imports,
    isComplete: Array.every(scans, (inputs) => inputs !== undefined),
  };
};

export const findInstalledModules = async (root: string): Promise<ReadonlyMap<string, string>> =>
  (await findRunModules(oracleFilesUnder(root))).installed;
