import type { LintLayer } from "./layer.ts";
import { pickJsPlugins, pickOverrides, pickRules, STYLE_RULES } from "./upstream.ts";

export function styleLayer(): LintLayer {
  return {
    rules: {
      ...pickRules(STYLE_RULES),
      "typescript/consistent-type-definitions": ["error", "type"],
      "starship/no-junk-drawer-files": "error",
    },
    overrides: pickOverrides(STYLE_RULES),
    jsPlugins: pickJsPlugins(["@nkzw", "quality"]),
  };
}
