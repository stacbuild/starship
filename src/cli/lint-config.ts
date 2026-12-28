import { Result } from "effect";
import type { StarshipConfig } from "../core/index.ts";
import { DEADCODE_RULE_META } from "../deadcode/index.ts";
import { createEffectJsPlugin } from "../effect/index.ts";
import type { GeneratedLintConfig, JsPluginDescriptor, OxlintOverride } from "../lint/index.ts";
import { toOxlintConfig, writeLintConfigCache } from "../lint/index.ts";
import { createOracleJsPlugin } from "../oracle/lint.ts";
import { quarantinedPaths, sunsetImportWaivers, sunsetLintOverrides } from "../sunset/index.ts";
import { declaresEffect, declaresOracle, sunsetsFileOf } from "./packs.ts";
import { retiredLintRuleUses } from "./retired.ts";
import { STALE_OXLINT_RULE } from "./setup.ts";

const CHECK_STEP_WAIVE_RULES: ReadonlySet<string> = new Set([
  ...Object.keys(DEADCODE_RULE_META),
  STALE_OXLINT_RULE,
]);

function lintOnlyOverrides(
  overrides: ReadonlyArray<OxlintOverride>,
): ReadonlyArray<OxlintOverride> {
  return overrides.flatMap((override) => {
    if (override.rules === undefined) {
      return [override];
    }
    const kept = Object.entries(override.rules).filter(
      ([rule]) => !CHECK_STEP_WAIVE_RULES.has(rule),
    );
    return kept.length === 0 ? [] : [{ ...override, rules: Object.fromEntries(kept) }];
  });
}

export function generateLintConfig(
  root: string,
  config: StarshipConfig,
): Result.Result<GeneratedLintConfig, string> {
  const retired = retiredLintRuleUses(root, config);
  if (retired.length > 0) {
    return Result.fail(retired.map((use) => `${use.file}: ${use.detail}`).join("\n"));
  }
  const sunsetsFile = sunsetsFileOf(config);
  const jsPlugins: Array<JsPluginDescriptor> = [
    ...(declaresEffect(config) ? [createEffectJsPlugin()] : []),
    ...(declaresOracle(config) ? [createOracleJsPlugin()] : []),
  ];
  try {
    const waivers = sunsetsFile === undefined ? [] : sunsetImportWaivers(root, sunsetsFile);
    const quarantine = sunsetsFile === undefined ? [] : quarantinedPaths(root, sunsetsFile);
    const lintOverrides =
      sunsetsFile === undefined ? [] : lintOnlyOverrides(sunsetLintOverrides(root, sunsetsFile));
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
