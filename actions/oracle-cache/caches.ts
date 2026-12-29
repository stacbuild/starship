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

function stripPrefix(text: string, prefix: string): string | undefined {
  if (text.length < prefix.length) {
    return undefined;
  }
  for (let i = 0; i < prefix.length; i += 1) {
    if (text[i] !== prefix[i]) {
      return undefined;
    }
  }
  let rest = "";
  for (let i = prefix.length; i < text.length; i += 1) {
    rest += text[i] ?? "";
  }
  return rest;
}

function takeChars(text: string, count: number): string {
  let out = "";
  const limit = Math.min(text.length, count);
  for (let i = 0; i < limit; i += 1) {
    out += text[i] ?? "";
  }
  return out;
}

function fromHome(directory: string): string {
  const rest = stripPrefix(directory, `${homedir()}${sep}`);
  return rest === undefined ? directory : join("~", rest);
}

function placeOf(directory: string): Pick<OracleCache, "path" | "directory"> {
  return { path: fromHome(directory), directory };
}

function lockfileHash(workspace: string): string {
  const hash = createHash("sha256");
  for (const name of LOCKFILES) {
    const path = join(workspace, name);
    hash.update(existsSync(path) ? readFileSync(path) : "").update("\0");
  }
  return takeChars(hash.digest("hex"), HASH_LENGTH);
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
  if (!existsSync(directory)) {
    return [];
  }
  const visible: Array<string> = [];
  for (const name of readdirSync(directory)) {
    if (name[0] !== ".") {
      visible.push(name);
    }
  }
  return visible;
}

function hasNewsImpl(cache: OracleCache, restored: ReadonlyArray<string>): boolean {
  const entries = entriesOf(cache);
  const unchanged: Array<string> = [];
  for (const name of entries) {
    if (restored.includes(name)) {
      unchanged.push(name);
    }
  }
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

export function hasNews(restored: ReadonlyArray<string>): (cache: OracleCache) => boolean;
export function hasNews(cache: OracleCache, restored: ReadonlyArray<string>): boolean;
export function hasNews(
  first: OracleCache | ReadonlyArray<string>,
  second?: ReadonlyArray<string>,
): boolean | ((cache: OracleCache) => boolean) {
  if ("directory" in first) {
    return hasNewsImpl(first, second ?? []);
  }
  return (cache: OracleCache) => hasNewsImpl(cache, first);
}
