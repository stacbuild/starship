import { randomUUID } from "node:crypto";
import { arch, platform } from "node:os";
import type { Step, StepContext } from "@tanstack-source/ci";
import { cache } from "@tanstack-source/ci";
import type { OracleCache } from "./caches.ts";
import { HAS_REMOTE, entriesOf, hasNews, hasRemote, oracleCaches } from "./caches.ts";

export type OracleCacheOptions = {
  readonly key?: string;
};

async function restore(oracleCache: OracleCache, ctx: StepContext): Promise<void> {
  const { name, path, prefix, restorePrefixes } = oracleCache;
  const restored: Array<string> = [];
  await cache({
    key: `${prefix}${randomUUID()}`,
    paths: [path],
    restoreKeys: restorePrefixes,
  }).do({
    ...ctx,
    afterJob: (save, options) => {
      ctx.afterJob(
        (after) => {
          if (hasNews(oracleCache, restored)) {
            after.afterJob(save, options);
          }
        },
        { ...options, name: `Look for a new oracle ${name}` },
      );
    },
  });
  restored.push(...entriesOf(oracleCache));
}

export function oracleCache({ key = "oracle" }: OracleCacheOptions = {}): Step {
  return {
    name: "Restore the oracle caches",
    do: async (ctx) => {
      if (hasRemote(process.env)) {
        process.stdout.write(`${HAS_REMOTE}\n`);
        return;
      }
      const { workspace } = ctx;
      const machine = `${platform()}-${arch()}`;
      const tasks: Array<Promise<void>> = [];
      for (const each of oracleCaches({ key, machine, workspace, env: process.env })) {
        tasks.push(restore(each, ctx));
      }
      await Promise.all(tasks);
    },
  };
}
