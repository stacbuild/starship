import { cpSync } from "node:fs";
import { join } from "node:path";
import type { BunPlugin } from "bun";
import { READ_NODE_ENV } from "../src/oracle/engine/bundling.ts";

const ROOT = join(import.meta.dir, "..");
const ENGINE = "src/oracle/engine/";
const NOTICES = "THIRD_PARTY_NOTICES.txt";
const PATCHED = "oracle-gaps";
const PATCHED_FOR_NODE = ["classify.mjs", "report.mjs", "schemata.mjs"];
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
  },
};

export const isEngineFile = (target: string): boolean => target.startsWith(`./${ENGINE}`);

export const builtEngineFile = (target: string): string =>
  target.replace(`./${ENGINE}`, "./oracle/engine/").replace(/\.ts$/, ".js");

export const buildEngine = async (
  targets: ReadonlyArray<string>,
  dist: string,
): Promise<ReadonlyArray<string>> => {
  const outdir = join(dist, "oracle/engine");
  await Bun.build({
    entrypoints: targets.map((target) => join(ROOT, target)),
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
  for (const name of PATCHED_FOR_NODE) {
    const installed = join(ROOT, "node_modules/@tanstack/oracles", PATCHED, name);
    cpSync(installed, join(outdir, PATCHED, name));
  }
  return ["oracle/engine"];
};
