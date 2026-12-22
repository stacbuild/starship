import { randomUUID } from "node:crypto";
import { arch, platform, tmpdir } from "node:os";
import { join } from "node:path";
import type { Step } from "@tanstack-source/ci";
import { cache } from "@tanstack-source/ci";

export type OracleCacheOptions = {
  readonly key?: string;
};

export function oracleCache({ key = "oracle" }: OracleCacheOptions = {}): Step {
  return {
    name: "Restore the oracle cache",
    do: async (ctx) => {
      const prefix = `starship-${key}-${platform()}-${arch()}-`;
      await cache({
        key: `${prefix}${randomUUID()}`,
        paths: [join(tmpdir(), "oracle-gaps-*")],
        restoreKeys: [prefix],
      }).do(ctx);
    },
  };
}
