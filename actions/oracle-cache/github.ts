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

function joinLines(items: ReadonlyArray<string>): string {
  let out = "";
  for (let i = 0; i < items.length; i += 1) {
    if (i > 0) {
      out += NEW_LINE;
    }
    out += items[i] ?? "";
  }
  return out;
}

function splitLines(text: string): ReadonlyArray<string> {
  const lines: Array<string> = [];
  let current = "";
  for (const ch of text) {
    if (ch === NEW_LINE) {
      lines.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  lines.push(current);
  return lines;
}

async function restore(cache: OracleCache): Promise<void> {
  const { name, path, prefix, restorePrefixes } = cache;
  const key = `${prefix}${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}`;
  saveState(`${name}-${KEY_STATE}`, key);
  const restored = await restoreCache([path], key, [...restorePrefixes]);
  saveState(`${name}-${ENTRIES_STATE}`, joinLines(entriesOf(cache)));
  info(
    restored === undefined
      ? `No cache found for: ${prefix}`
      : `Cache restored from key: ${restored}`,
  );
}

async function save(cache: OracleCache): Promise<void> {
  const { name, path } = cache;
  const key = getState(`${name}-${KEY_STATE}`);
  if (!hasNews(cache, splitLines(getState(`${name}-${ENTRIES_STATE}`)))) {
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
let isPostStep = false;
for (const { name } of caches) {
  if (getState(`${name}-${KEY_STATE}`) !== "") {
    isPostStep = true;
    break;
  }
}
const tasks: Array<Promise<void>> = [];
for (const cache of caches) {
  tasks.push(
    (async () => {
      try {
        await (isPostStep ? save(cache) : restore(cache));
      } catch (error) {
        warning(`Starship oracle cache (${cache.name}): ${String(error)}`);
      }
    })(),
  );
}
await Promise.all(tasks);
