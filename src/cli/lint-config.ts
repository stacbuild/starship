import { Array, Function, Predicate, Record, Result } from "effect";
import type { StarshipConfig } from "../core/index.ts";
import { createEffectJsPlugin } from "../effect/index.ts";
import type { GeneratedLintConfig, JsPluginDescriptor } from "../lint/index.ts";
import { toOxlintConfig, writeLintConfigCache } from "../lint/index.ts";
import { createOracleJsPlugin } from "../oracle/lint.ts";
import type { SunsetLintOverride } from "../sunset/index.ts";
import {
  groupLintOverrides,
  quarantinedPaths,
  sunsetImportWaivers,
  sunsetLintOverrides,
  withoutAddedFiles,
} from "../sunset/index.ts";
import { addedFiles } from "./added-files.ts";
import { declaresEffect, declaresOracle, sunsetsFileOf } from "./packs.ts";
import { retiredLintRuleUses } from "./retired.ts";
import { broadOracleTestWaivers, isCheckStepWaiveRule, unhonoredWaivers } from "./waiver-rules.ts";

function lintOnlyOverrides(
  overrides: ReadonlyArray<SunsetLintOverride>,
): ReadonlyArray<SunsetLintOverride> {
  return groupLintOverrides(
    Array.flatMap(overrides, ({ files, rules }) => {
      const kept = Array.filter(Record.toEntries(rules), ([rule]) => !isCheckStepWaiveRule(rule));
      return kept.length === 0 ? [] : [{ files, rules: Record.fromEntries(kept) }];
    }),
  );
}

export const generateLintConfig: {
  (
    config: StarshipConfig,
    since?: string,
  ): (root: string) => Result.Result<GeneratedLintConfig, string>;
  (
    root: string,
    config: StarshipConfig,
    since?: string,
  ): Result.Result<GeneratedLintConfig, string>;
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  (
    root: string,
    config: StarshipConfig,
    since?: string,
  ): Result.Result<GeneratedLintConfig, string> => {
    const rejected = [
      ...retiredLintRuleUses(root, config),
      ...unhonoredWaivers(root, config),
      ...broadOracleTestWaivers(root, config),
    ];
    if (rejected.length > 0) {
      return Result.fail(
        Array.join(
          Array.map(rejected, (use) => `${use.file}: ${use.detail}`),
          "\n",
        ),
      );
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
        sunsetsFile === undefined
          ? []
          : withoutAddedFiles(
              lintOnlyOverrides(sunsetLintOverrides(root, sunsetsFile)),
              addedFiles(root, since),
            );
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
  },
);
