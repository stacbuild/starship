import type { LintLayer } from "./layer.ts";

type ProseLayerOptions = {
  readonly comments?: boolean | undefined;
  readonly exclude?: ReadonlyArray<string> | undefined;
};

export function proseLayer(options: ProseLayerOptions): LintLayer {
  const exclude = options.exclude ?? [];
  if (options.comments === false) {
    return { rules: {}, overrides: [], jsPlugins: [] };
  }
  return {
    rules: { "starship/no-prose-comments": "error" },
    overrides:
      exclude.length === 0
        ? []
        : [
            {
              files: exclude.flatMap((path) => [path, `${path}/**`]),
              rules: { "starship/no-prose-comments": "off" },
            },
          ],
    jsPlugins: [],
  };
}
