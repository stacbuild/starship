import { restoreCache, saveCache } from "@actions/cache";
import { getInput, getState, info, saveState, warning } from "@actions/core";
import type { OracleCache } from "./caches.ts";
import { HAS_REMOTE, entriesOf, hasNews, hasRemote, oracleCaches } from "./caches.ts";

const KEY_STATE = "key";
const ENTRIES_STATE = "entries";
const NEW_LINE = "\n";

const {
  GITHUB_RUN_ATTEMPT,
  GITHUB_RUN_ID,
  GITHUB_WORKSPACE = process.cwd(),
  RUNNER_ARCH,
  RUNNER_OS,
} = process.env;

async function restore(cache: OracleCache): Promise<void> {
  const { name, path, prefix, restorePrefixes } = cache;
  const key = `${prefix}${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}`;
  saveState(`${name}-${KEY_STATE}`, key);
  const restored = await restoreCache([path], key, [...restorePrefixes]);
  saveState(`${name}-${ENTRIES_STATE}`, entriesOf(cache).join(NEW_LINE));
  info(
    restored === undefined
      ? `No cache found for: ${prefix}`
      : `Cache restored from key: ${restored}`,
  );
}

async function save(cache: OracleCache): Promise<void> {
  const { name, path } = cache;
  const key = getState(`${name}-${KEY_STATE}`);
  if (!hasNews(cache, getState(`${name}-${ENTRIES_STATE}`).split(NEW_LINE))) {
    info(`Nothing new to save for: ${key}`);
    return;
  }
  const id = await saveCache([path], key);
  if (id !== -1) {
    info(`Cache saved with key: ${key}`);
  }
}

const caches = hasRemote(process.env)
  ? []
  : oracleCaches({
      key: getInput("key"),
      machine: `${RUNNER_OS}-${RUNNER_ARCH}`,
      workspace: GITHUB_WORKSPACE,
      env: process.env,
    });
if (caches.length === 0) {
  info(HAS_REMOTE);
}
const isPostStep = caches.some(({ name }) => getState(`${name}-${KEY_STATE}`) !== "");
await Promise.all(
  caches.map(async (cache) => {
    try {
      await (isPostStep ? save(cache) : restore(cache));
    } catch (error) {
      warning(`Starship oracle cache (${cache.name}): ${String(error)}`);
    }
  }),
);
