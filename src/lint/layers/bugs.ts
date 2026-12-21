import type { RuleEntry } from "../oxlint-types.ts";
import type { LintLayer } from "./layer.ts";
import {
  BUG_RULES,
  pickJsPlugins,
  pickOverrides,
  pickRules,
  TYPE_AWARE_BUG_RULES,
  UNTYPED_BUG_RULES,
} from "./upstream.ts";

export const REACT_HOOK_RULES: ReadonlyArray<string> = [
  "react/rules-of-hooks",
  "react/exhaustive-deps",
];

export const DEFAULT_REACT_HOOK_FILES: ReadonlyArray<string> = ["**/*.tsx", "**/*.jsx"];

type BugsLayerOptions = {
  readonly reactHookFiles: ReadonlyArray<string>;
  readonly typeAware: boolean;
};

export function bugsLayer(options: BugsLayerOptions): LintLayer {
  const names = options.typeAware ? BUG_RULES : UNTYPED_BUG_RULES;
  const upstream = pickRules(names);
  const own: ReadonlyArray<readonly [string, RuleEntry]> = [
    ["typescript/await-thenable", "error"],
    ["require-yield", "off"],
    ["starship/validator-not-function", "error"],
  ];
  return {
    rules: {
      ...upstream,
      ...Object.fromEntries(
        own.filter(([name]) => options.typeAware || !TYPE_AWARE_BUG_RULES.has(name)),
      ),
      ...Object.fromEntries(REACT_HOOK_RULES.map((name): [string, RuleEntry] => [name, "off"])),
    },
    overrides: [
      ...pickOverrides(names),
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
