import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type OracleCache = {
  readonly name: string;
  readonly prefix: string;
  readonly path: string;
  readonly entries: () => ReadonlyArray<string>;
  readonly keepsUnchanged: boolean;
};

type CacheScope = {
  readonly key: string;
  readonly machine: string;
  readonly workspace: string;
};

const ENGINES = "node_modules/.starship-oracle/engine";
const EVIDENCE = "oracle-gaps-";
const LOCKFILES: ReadonlyArray<string> = [
  "bun.lock",
  "bun.lockb",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
];
const HASH_LENGTH = 16;

function directoriesIn(parent: string, start: string): ReadonlyArray<string> {
  return existsSync(parent)
    ? readdirSync(parent, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.startsWith(start))
        .map((entry) => join(parent, entry.name))
    : [];
}

function lockfileHash(workspace: string): string {
  const hash = createHash("sha256");
  for (const path of LOCKFILES.map((name) => join(workspace, name))) {
    hash.update(existsSync(path) ? readFileSync(path) : "").update("\0");
  }
  return hash.digest("hex").slice(0, HASH_LENGTH);
}

function versionOf(directory: string): string {
  const files = readdirSync(directory, { recursive: true, encoding: "utf8" }).toSorted();
  const hash = createHash("sha256");
  for (const file of files) {
    const found = statSync(join(directory, file), { throwIfNoEntry: false });
    hash.update(`${file}\0${found?.mtimeMs}\0${found?.size}\0`);
  }
  return `${hash.digest("hex").slice(0, HASH_LENGTH)} ${directory}`;
}

export function oracleCaches({ key, machine, workspace }: CacheScope): ReadonlyArray<OracleCache> {
  return [
    {
      name: "engine",
      prefix: `oracle-engine-${machine}-${lockfileHash(workspace)}-`,
      path: ENGINES,
      entries: () => directoriesIn(join(workspace, ENGINES), ""),
      keepsUnchanged: false,
    },
    {
      name: "evidence",
      prefix: `starship-${key}-${machine}-`,
      path: join(tmpdir(), `${EVIDENCE}*`),
      entries: () => directoriesIn(tmpdir(), EVIDENCE),
      keepsUnchanged: true,
    },
  ];
}

export function versionsOf({ entries }: OracleCache): ReadonlyArray<string> {
  return entries().map(versionOf);
}

export function hasNews(cache: OracleCache, restored: ReadonlyArray<string>): boolean {
  const directories = cache.entries();
  const unchanged = directories.filter((directory) => restored.includes(versionOf(directory)));
  if (unchanged.length === directories.length) {
    return false;
  }
  if (!cache.keepsUnchanged) {
    for (const directory of unchanged) {
      rmSync(directory, { recursive: true, force: true });
    }
  }
  return true;
}
