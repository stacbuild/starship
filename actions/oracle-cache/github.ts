import { tmpdir } from "node:os";
import { join } from "node:path";
import { restoreCache, saveCache } from "@actions/cache";
import { getInput, getState, info, saveState, warning } from "@actions/core";

const KEY_STATE = "key";
const PATH_STATE = "path";

async function restore(): Promise<void> {
  const { GITHUB_RUN_ATTEMPT, GITHUB_RUN_ID, RUNNER_ARCH, RUNNER_OS } = process.env;
  const prefix = `starship-${getInput("key")}-${RUNNER_OS}-${RUNNER_ARCH}-`;
  const key = `${prefix}${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}`;
  const path = join(tmpdir(), "oracle-gaps-*");
  saveState(KEY_STATE, key);
  saveState(PATH_STATE, path);
  const restored = await restoreCache([path], key, [prefix]);
  info(
    restored === undefined
      ? `No cache found for: ${prefix}`
      : `Cache restored from key: ${restored}`,
  );
}

async function save(path: string, key: string): Promise<void> {
  const id = await saveCache([path], key);
  if (id !== -1) {
    info(`Cache saved with key: ${key}`);
  }
}

const key = getState(KEY_STATE);
try {
  if (key === "") {
    await restore();
  } else {
    await save(getState(PATH_STATE), key);
  }
} catch (error) {
  warning(`Starship oracle cache: ${String(error)}`);
}
