import { fileURLToPath } from "node:url";

export type { EffectFixSafety, EffectFixWay, EffectRuleId, EffectRuleMeta } from "./meta.ts";
export { EFFECT_RULE_META, effectMessage, formatEffectMessage } from "./meta.ts";
export type { EffectLintPlugin } from "./plugin.ts";
export { effectPlugin } from "./plugin.ts";
export type { EffectWorkspace, ScopeOptions } from "./scope.ts";
export { clearScopeCache, DEFAULT_DETERMINISTIC_KINDS } from "./scope.ts";

export type EffectJsPluginDescriptor = {
  readonly name: string;
  readonly specifier: string;
};

export const EFFECT_PLUGIN_NAME = "starship-effect";
export const EFFECT_PLUGIN_SPECIFIER = fileURLToPath(
  import.meta.resolve("@stacbuild/starship/effect/plugin"),
);

export const EFFECT_RULES = {
  "starship-effect/no-manual-effect-error-tag": "error",
  "starship-effect/no-manual-tag-comparison": "error",
  "starship-effect/no-manual-tagged-construction": "error",
  "starship-effect/no-service-constructor-imports": "error",
  "starship-effect/prefer-effect-match": "error",
  "starship-effect/no-schema-class": "error",
  "starship-effect/no-error-in-success-channel": "error",
  "starship-effect/no-effect-run": "error",
  "starship-effect/no-vendor-transport": "error",
  "starship-effect/no-ambient-time-or-random": "error",
  "starship-effect/prefer-inferred-service": "error",
  "starship-effect/one-http-api-group": "error",
  "starship-effect/http-api-error-reporter-ignore": "error",
  "starship-effect/no-raw-crypto": "error",
  "starship-effect/no-raw-fetch": "error",
  "starship-effect/prefer-effect-stdlib": "error",
  "starship-effect/no-http-api-below-shell": "error",
  "starship-effect/domain-core-imports": "error",
  "starship-effect/no-domain-mutable-state": "error",
  "starship-effect/immutable-domain-signatures": "error",
  "starship-effect/compose-domain-layers": "error",
} as const;

export function createEffectJsPlugin(): EffectJsPluginDescriptor {
  return {
    name: EFFECT_PLUGIN_NAME,
    specifier: EFFECT_PLUGIN_SPECIFIER,
  };
}
