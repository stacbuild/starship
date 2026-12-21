import { Result } from "effect";
import type { StarshipConfig } from "../core/index.ts";
import { createEffectJsPlugin } from "../effect/index.ts";
import type { GeneratedLintConfig, JsPluginDescriptor } from "../lint/index.ts";
import { toOxlintConfig, writeLintConfigCache } from "../lint/index.ts";
import { createOracleJsPlugin } from "../oracle/lint.ts";
import { quarantinedPaths, sunsetImportWaivers, sunsetLintOverrides } from "../sunset/index.ts";
import { declaresEffect, declaresOracle, sunsetsFileOf } from "./packs.ts";

export function generateLintConfig(
  root: string,
  config: StarshipConfig,
): Result.Result<GeneratedLintConfig, string> {
  const sunsetsFile = sunsetsFileOf(config);
  const jsPlugins: Array<JsPluginDescriptor> = [
    ...(declaresEffect(config) ? [createEffectJsPlugin()] : []),
    ...(declaresOracle(config) ? [createOracleJsPlugin()] : []),
  ];
  try {
    const waivers = sunsetsFile === undefined ? [] : sunsetImportWaivers(root, sunsetsFile);
    const quarantine = sunsetsFile === undefined ? [] : quarantinedPaths(root, sunsetsFile);
    const lintOverrides = sunsetsFile === undefined ? [] : sunsetLintOverrides(root, sunsetsFile);
    const built = toOxlintConfig(config, {
      root,
      waivers,
      quarantinePaths: quarantine,
      lintOverrides,
      jsPlugins,
    });
    return Result.succeed(writeLintConfigCache(root, built));
  } catch (error) {
    return Result.fail(error instanceof Error ? error.message : String(error));
  }
}
