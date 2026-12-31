import { Array, Function, String } from "effect";
import { cpSync } from "node:fs";
import { join } from "node:path";
import type { BunPlugin } from "bun";
import { READ_NODE_ENV } from "../src/oracle/engine/installed-imports.ts";

const ROOT = join(import.meta.dir, "..");
const ENGINE = "src/oracle/engine/";
const NOTICES = "THIRD_PARTY_NOTICES.txt";
const PROVIDED_BY_HOST = [
  "effect",
  "fast-check",
  "oxc-parser",
  "vitest",
  "starship-engine:installed-modules",
  "starship-engine:typescript",
  "starship-engine:typescript-subset",
];

const patchedFramework: BunPlugin = {
  name: "patched-framework",
  setup: (build) => {
    build.onResolve({ filter: /^starship-engine:framework$/ }, () => ({
      path: join(ROOT, "node_modules/@tanstack/oracles/src/index.ts"),
    }));
    build.onResolve({ filter: /^starship-engine:settings$/ }, () => ({
      path: join(ROOT, "node_modules/@tanstack/oracles/src/oracle-environment.ts"),
    }));
  },
};

export const isEngineFile = (target: string): boolean => String.startsWith(`./${ENGINE}`)(target);

export const builtEngineFile = (target: string): string =>
  String.replace(/\.ts$/, ".js")(String.replace(`./${ENGINE}`, "./oracle/engine/")(target));

export const buildEngine: {
  (dist: string): (targets: ReadonlyArray<string>) => Promise<ReadonlyArray<string>>;
  (targets: ReadonlyArray<string>, dist: string): Promise<ReadonlyArray<string>>;
} = Function.dual(
  2,
  async (targets: ReadonlyArray<string>, dist: string): Promise<ReadonlyArray<string>> => {
    const outdir = join(dist, "oracle/engine");
    await Bun.build({
      entrypoints: Array.map(targets, (target) => join(ROOT, target)),
      root: join(ROOT, ENGINE),
      outdir,
      target: "bun",
      format: "esm",
      splitting: true,
      naming: { entry: "[name].[ext]", chunk: "[name]-[hash].[ext]" },
      external: PROVIDED_BY_HOST,
      define: READ_NODE_ENV,
      plugins: [patchedFramework],
    });
    cpSync(join(ROOT, ENGINE, NOTICES), join(outdir, NOTICES));
    return ["oracle/engine"];
  },
);
