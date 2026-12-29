import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Result, Schema } from "effect";

export const PACKAGE_ROOT = dirname(
  fileURLToPath(import.meta.resolve("@stacbuild/starship/package.json")),
);

export const SCHEMAS_DIR = join(PACKAGE_ROOT, "schemas");

const PackageVersion = Schema.Struct({ version: Schema.String });

export function starshipVersion(): string {
  return Result.getOrThrow(
    Schema.decodeResult(Schema.fromJsonString(PackageVersion))(
      readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8"),
    ),
  ).version;
}
