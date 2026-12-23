import { randomUUID } from "node:crypto";
import { arch, platform } from "node:os";
import type { Step, StepContext } from "@tanstack-source/ci";
import { cache } from "@tanstack-source/ci";
import type { OracleCache } from "./caches.ts";
import { hasNews, oracleCaches, versionsOf } from "./caches.ts";

export type OracleCacheOptions = {
  readonly key?: string;
};

async function restore(oracleCache: OracleCache, ctx: StepContext): Promise<void> {
  const { name, path, prefix } = oracleCache;
  const restored: Array<string> = [];
  await cache({
    key: `${prefix}${randomUUID()}`,
    paths: [path],
    restoreKeys: [prefix],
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
  restored.push(...versionsOf(oracleCache));
}

export function oracleCache({ key = "oracle" }: OracleCacheOptions = {}): Step {
  return {
    name: "Restore the oracle caches",
    do: async (ctx) => {
      const machine = `${platform()}-${arch()}`;
      await Promise.all(
        oracleCaches({ key, machine, workspace: ctx.workspace }).map((each) => restore(each, ctx)),
      );
    },
  };
}
