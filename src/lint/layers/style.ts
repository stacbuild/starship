import type { WorkspaceGuard } from "../guards.ts";
import type { LintLayer } from "./layer.ts";
import { pickJsPlugins, pickOverrides, pickRules, STYLE_RULES } from "./upstream.ts";

type StyleLayerOptions = {
  readonly root: string;
  readonly guards: ReadonlyArray<WorkspaceGuard>;
};

export function styleLayer(options?: StyleLayerOptions): LintLayer {
  return {
    rules: {
      ...pickRules(STYLE_RULES),
      "typescript/consistent-type-definitions": ["error", "type"],
      "starship/no-junk-drawer-files":
        options === undefined
          ? "error"
          : ["error", { root: options.root, guards: [...options.guards] }],
    },
    overrides: pickOverrides(STYLE_RULES),
    jsPlugins: pickJsPlugins(["@nkzw", "quality"]),
  };
}
