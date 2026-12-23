import { fileURLToPath } from "node:url";

const own = (subpath: string): string =>
  fileURLToPath(import.meta.resolve(`@stacbuild/starship/${subpath}`));

export const ENGINE_FILES = {
  compile: own("oracle/engine/compile"),
  main: own("oracle/engine/main"),
  package: own("oracle/engine/package"),
  worker: own("oracle/engine/worker"),
  owners: own("oracle/engine/owners"),
  framework: own("oracle/engine/framework"),
  vitest: own("oracle/engine/vitest"),
  manifest: own("package.json"),
} as const;
