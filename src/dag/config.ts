import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { StarshipConfig } from "../core/index.ts";
import { Predicate, Result, Schema } from "effect";

export const STARSHIP_CONFIG_FILE = "starship.config.ts";

const ConfigModule = Schema.Struct({ default: Schema.Unknown });

const decodeConfig = Schema.decodeUnknownResult(StarshipConfig);

const load = createRequire(import.meta.url);

function messageOf(error: unknown): string {
  return Predicate.isError(error) ? error.message : String(error);
}

export function loadStarshipConfig(root: string): Result.Result<StarshipConfig, string> {
  const path = join(root, STARSHIP_CONFIG_FILE);
  if (!existsSync(path)) {
    return Result.fail(
      `${STARSHIP_CONFIG_FILE} is missing at the repository root; run \`starship init\` or declare every workspace's kind there.`,
    );
  }
  let loaded: unknown;
  try {
    loaded = load(path);
  } catch (error) {
    return Result.fail(`${STARSHIP_CONFIG_FILE} cannot be loaded: ${messageOf(error)}`);
  }
  const module = Schema.decodeUnknownResult(ConfigModule)(loaded);
  if (Result.isFailure(module)) {
    return Result.fail(`${STARSHIP_CONFIG_FILE} must default-export Starship.define({ ... }).`);
  }
  const decoded = decodeConfig(module.success.default, { onExcessProperty: "error" });
  return Result.isFailure(decoded)
    ? Result.fail(`${STARSHIP_CONFIG_FILE} is invalid: ${decoded.failure.message}`)
    : Result.succeed(decoded.success);
}
