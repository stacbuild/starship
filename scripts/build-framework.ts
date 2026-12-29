import { Array, Function, String } from "effect";
import { cpSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { FRAMEWORK_READERS } from "../src/oracle/engine/typescript-subset.ts";

const FRAMEWORK = "@tanstack/oracles";
const DIRECTORY = "oracle/tanstack-oracles";
const MODULES = "dist/esm";
const COPIED: ReadonlyArray<string> = ["docs", "dist/typescript", ...FRAMEWORK_READERS];
const SHIPPED = /\.(?:js|d\.ts)$/;
const IMPORTERS: ReadonlyArray<string> = ["index.js", "index.d.ts", "route.js", "route.d.ts"];

const rewrite = (path: string, change: (text: string) => string): void => {
  writeFileSync(path, change(readFileSync(path, "utf8")));
};

const importsShipped = (text: string): string =>
  String.replaceAll(
    `"${FRAMEWORK}"`,
    `"./tanstack-oracles/${MODULES}/index.js"`,
  )(String.replaceAll(`"${FRAMEWORK}/route"`, `"./tanstack-oracles/${MODULES}/route.js"`)(text));

export const buildFramework: {
  (dist: string): (root: string) => ReadonlyArray<string>;
  (root: string, dist: string): ReadonlyArray<string>;
} = Function.dual(2, (root: string, dist: string): ReadonlyArray<string> => {
  const installed = dirname(Bun.resolveSync(`${FRAMEWORK}/package.json`, root));
  const shipped = join(dist, DIRECTORY);
  for (const path of COPIED) {
    cpSync(join(installed, path), join(shipped, path), { recursive: true });
  }
  for (const name of Array.filter(readdirSync(join(installed, MODULES)), (file) =>
    SHIPPED.test(file),
  )) {
    cpSync(join(installed, MODULES, name), join(shipped, MODULES, name));
    rewrite(join(shipped, MODULES, name), (text) =>
      String.replace(/\n\/\/# sourceMappingURL.*/, "")(text),
    );
  }
  for (const name of IMPORTERS) {
    rewrite(join(dist, "oracle", name), importsShipped);
  }
  return [DIRECTORY];
});
