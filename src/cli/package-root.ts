import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const PACKAGE_ROOT = dirname(
  fileURLToPath(import.meta.resolve("@stacbuild/starship/package.json")),
);
