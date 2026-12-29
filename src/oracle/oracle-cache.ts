import { Array, Order } from "effect";
import { mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { Environment } from "./environment.ts";
import { isOn } from "./environment.ts";
import type { RemoteCache } from "./remote-cache.ts";
import { remoteCache } from "./remote-cache.ts";

export type OracleCache = RemoteCache & { readonly folder: string };

type CacheSettings = {
  readonly root: string;
  readonly env: Environment;
  readonly tell: (line: string) => void;
};

type Unused = { readonly directory: string; readonly most?: number };

const IN_WORKSPACE = "node_modules/.starship-oracle";
const TAG = "CACHEDIR.TAG";
const TAG_TEXT = "Signature: 8a477f597d28d172789f06886806bc55\n";
const UNUSED_MS = 14 * 86_400_000;

const runsInCi = (env: Environment): boolean => isOn(env["CI"]);

const chosenFolder = (root: string, env: Environment): string => {
  const { STARSHIP_CACHE_DIR: own = "", XDG_CACHE_HOME: shared = "" } = env;
  const base =
    own === "" ? join(shared === "" ? join(homedir(), ".cache") : shared, "starship") : own;
  return join(resolve(root, base), "oracle");
};

const folderOf = ({ root, env, tell }: CacheSettings): string => {
  const chosen = chosenFolder(root, env);
  try {
    mkdirSync(chosen, { recursive: true });
    writeFileSync(join(chosen, TAG), TAG_TEXT);
    return chosen;
  } catch {
    tell(`cannot write to ${chosen}, so it keeps its cache in ${IN_WORKSPACE}`);
    return join(root, IN_WORKSPACE);
  }
};

export const oracleCache = (settings: CacheSettings): OracleCache => {
  const { env, tell } = settings;
  return {
    folder: folderOf(settings),
    ...remoteCache({ env, isCi: runsInCi(env), tell }),
  };
};

export const removeUnused = ({ directory, most = Number.POSITIVE_INFINITY }: Unused): void => {
  const oldest = Date.now() - UNUSED_MS;
  const newestFirst = Array.sort(
    Array.map(
      Array.map(readdirSync(directory), (name) => join(directory, name)),
      (path) => ({ path, usedAt: statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0 }),
    ),
    Order.make<{ readonly path: string; readonly usedAt: number }>((a, b) => {
      const diff = b.usedAt - a.usedAt;
      return diff < 0 ? -1 : diff > 0 ? 1 : 0;
    }),
  );
  for (const [index, { path, usedAt }] of newestFirst.entries()) {
    if (index >= most || usedAt < oldest) {
      rmSync(path, { recursive: true, force: true });
    }
  }
};
