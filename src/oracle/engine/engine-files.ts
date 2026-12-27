import { existsSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const own = (subpath: string): string =>
  fileURLToPath(import.meta.resolve(`@stacbuild/starship/${subpath}`));

export const ENGINE_FILES = {
  compile: own("oracle/engine/compile"),
  main: own("oracle/engine/main"),
  package: own("oracle/engine/package"),
  worker: own("oracle/engine/worker"),
  owners: own("oracle/engine/owners"),
  staticOwnership: own("oracle/engine/static-ownership"),
  framework: own("oracle/engine/framework"),
  vitest: own("oracle/engine/vitest"),
  manifest: own("package.json"),
} as const;

const SHIPPED = "oracle/tanstack-oracles";

export const tanstackDirectory = (): string => {
  const shipped = join(dirname(ENGINE_FILES.manifest), SHIPPED);
  return existsSync(shipped)
    ? shipped
    : dirname(realpathSync(Bun.resolveSync("@tanstack/oracles/package.json", import.meta.dir)));
};
