import type { CompiledPolicy } from "../../core/index.ts";
import { definedFields } from "../rule-entries.ts";
import type { LintWorkspace } from "../workspaces.ts";
import type { LintLayer } from "./layer.ts";

export type ImportWaiverOption = {
  readonly manifest: string;
  readonly specifier: string;
};

type BoundariesLayerOptions = {
  readonly root: string;
  readonly policy: CompiledPolicy;
  readonly discovered: ReadonlyArray<LintWorkspace>;
  readonly waivers: ReadonlyArray<ImportWaiverOption>;
  readonly quarantinePaths: ReadonlyArray<string>;
};

function manifestPath(dir: string): string {
  return dir === "." ? "package.json" : `${dir}/package.json`;
}

export function boundariesLayer(options: BoundariesLayerOptions): LintLayer {
  const { root, policy, discovered } = options;
  const manifests = new Map(discovered.map(({ name, dir }) => [manifestPath(dir), name]));
  return {
    rules: {
      "starship/no-quarantined-imports": [
        "error",
        {
          root,
          paths: [...options.quarantinePaths],
          packages: discovered.map(({ name, dir, exports, main }) =>
            definedFields({
              name,
              dir,
              exports: Object.fromEntries(
                Object.entries(exports).map(([key, targets]) => [key, [...targets]]),
              ),
              main,
            }),
          ),
        },
      ],
      "starship/boundary-imports": [
        "error",
        {
          root,
          policy,
          waivers: options.waivers.flatMap((waiver) => {
            const from = manifests.get(waiver.manifest.replaceAll("\\", "/").replace(/^\.\//, ""));
            return from === undefined ? [] : [{ from, target: waiver.specifier }];
          }),
        },
      ],
      "starship/import-zone": [
        "error",
        {
          root,
          workspaces: policy.workspaces.map(({ name, dir, zones }) =>
            definedFields({ name, dir, zones }),
          ),
        },
      ],
      "starship/allowed-paths": [
        "error",
        {
          root,
          workspaces: policy.workspaces.map(({ name, dir, allowedPaths }) =>
            definedFields({ name, dir, allowedPaths }),
          ),
        },
      ],
    },
    overrides: [],
    jsPlugins: [],
  };
}
