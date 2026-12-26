import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

export type OracleCache = {
  readonly name: string;
  readonly prefix: string;
  readonly restorePrefixes: ReadonlyArray<string>;
  readonly path: string;
  readonly directory: string;
  readonly keepsUnchanged: boolean;
};

type Environment = Readonly<Record<string, string | undefined>>;

type CacheScope = {
  readonly key: string;
  readonly machine: string;
  readonly workspace: string;
  readonly env: Environment;
};

const LOCKFILES: ReadonlyArray<string> = [
  "bun.lock",
  "bun.lockb",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
];
const HASH_LENGTH = 16;

export const HAS_REMOTE =
  "TURBO_API and TURBO_TOKEN are set, so starship oracle uses that remote cache and this step does nothing";

export function hasRemote({ TURBO_API = "", TURBO_TOKEN = "" }: Environment): boolean {
  return TURBO_API !== "" && TURBO_TOKEN !== "";
}

function cacheFolder(workspace: string, env: Environment): string {
  const { STARSHIP_CACHE_DIR: own = "", XDG_CACHE_HOME: shared = "" } = env;
  const base =
    own === "" ? join(shared === "" ? join(homedir(), ".cache") : shared, "starship") : own;
  return join(resolve(workspace, base), "oracle");
}

function fromHome(directory: string): string {
  const home = `${homedir()}${sep}`;
  return directory.startsWith(home) ? join("~", directory.slice(home.length)) : directory;
}

function placeOf(directory: string): Pick<OracleCache, "path" | "directory"> {
  return { path: fromHome(directory), directory };
}

function lockfileHash(workspace: string): string {
  const hash = createHash("sha256");
  for (const path of LOCKFILES.map((name) => join(workspace, name))) {
    hash.update(existsSync(path) ? readFileSync(path) : "").update("\0");
  }
  return hash.digest("hex").slice(0, HASH_LENGTH);
}

export function oracleCaches(scope: CacheScope): ReadonlyArray<OracleCache> {
  const { key, machine, workspace, env } = scope;
  const folder = cacheFolder(workspace, env);
  const engineFallback = `oracle-engine-${machine}-`;
  const enginePrefix = `${engineFallback}${lockfileHash(workspace)}-`;
  const resultsPrefix = `oracle-results-${key}-`;
  return [
    {
      name: "engine",
      prefix: enginePrefix,
      restorePrefixes: [enginePrefix, engineFallback],
      ...placeOf(join(folder, "engine")),
      keepsUnchanged: false,
    },
    {
      name: "results",
      prefix: resultsPrefix,
      restorePrefixes: [resultsPrefix],
      ...placeOf(join(folder, "results")),
      keepsUnchanged: true,
    },
  ];
}

export function entriesOf({ directory }: OracleCache): ReadonlyArray<string> {
  return existsSync(directory)
    ? readdirSync(directory).filter((name) => !name.startsWith("."))
    : [];
}

export function hasNews(cache: OracleCache, restored: ReadonlyArray<string>): boolean {
  const entries = entriesOf(cache);
  const unchanged = entries.filter((name) => restored.includes(name));
  if (unchanged.length === entries.length) {
    return false;
  }
  if (!cache.keepsUnchanged) {
    for (const name of unchanged) {
      rmSync(join(cache.directory, name), { recursive: true, force: true });
    }
  }
  return true;
}
