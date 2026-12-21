import type { RuleEntry } from "../oxlint-types.ts";
import type { LintLayer } from "./layer.ts";
import { BUG_RULES, pickJsPlugins, pickOverrides, pickRules } from "./upstream.ts";

export const REACT_HOOK_RULES: ReadonlyArray<string> = [
  "react/rules-of-hooks",
  "react/exhaustive-deps",
];

export const DEFAULT_REACT_HOOK_FILES: ReadonlyArray<string> = ["**/*.tsx", "**/*.jsx"];

type BugsLayerOptions = {
  readonly reactHookFiles: ReadonlyArray<string>;
};

export function bugsLayer(options: BugsLayerOptions): LintLayer {
  const upstream = pickRules(BUG_RULES);
  return {
    rules: {
      ...upstream,
      "typescript/await-thenable": "error",
      "require-yield": "off",
      "starship/validator-not-function": "error",
      ...Object.fromEntries(REACT_HOOK_RULES.map((name): [string, RuleEntry] => [name, "off"])),
    },
    overrides: [
      ...pickOverrides(BUG_RULES),
      {
        files: [...new Set([...DEFAULT_REACT_HOOK_FILES, ...options.reactHookFiles])],
        rules: Object.fromEntries(
          REACT_HOOK_RULES.map((name): [string, RuleEntry] => [name, upstream[name] ?? "error"]),
        ),
      },
    ],
    jsPlugins: pickJsPlugins(["@nkzw", "quality"]),
  };
}
