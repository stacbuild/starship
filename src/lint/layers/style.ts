import type { WorkspaceGuard } from "../guards.ts";
import type { OxlintOverride } from "../oxlint-types.ts";
import type { LintLayer } from "./layer.ts";
import { pickJsPlugins, pickOverrides, pickRules, STYLE_RULES } from "./upstream.ts";

type StyleLayerOptions = {
  readonly root: string;
  readonly guards: ReadonlyArray<WorkspaceGuard>;
};

const PAGE_SCRIPT_OVERRIDE: OxlintOverride = {
  files: ["**/*.page-script.ts", "**/*.page-script.mts", "**/*.page-script.cts"],
  rules: { "unicorn/consistent-function-scoping": "off" },
};

export function styleLayer(options?: StyleLayerOptions): LintLayer {
  return {
    rules: {
      ...pickRules(STYLE_RULES),
      "starship/consistent-type-definitions": "error",
      "starship/no-junk-drawer-files":
        options === undefined
          ? "error"
          : ["error", { root: options.root, guards: [...options.guards] }],
    },
    overrides: [...pickOverrides(STYLE_RULES), PAGE_SCRIPT_OVERRIDE],
    jsPlugins: pickJsPlugins(["@nkzw", "quality"]),
  };
}
