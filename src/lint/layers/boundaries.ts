import type { CompiledPolicy } from "../../core/index.ts";
import type { WorkspaceGuard } from "../guards.ts";
import { definedFields } from "../rule-entries.ts";
import type { LintWorkspace } from "../workspaces.ts";
import { resolvablePackageOptions } from "../workspaces.ts";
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
  readonly guards: ReadonlyArray<WorkspaceGuard>;
};

function manifestPath(dir: string): string {
  return dir === "." ? "package.json" : `${dir}/package.json`;
}

export function boundariesLayer(options: BoundariesLayerOptions): LintLayer {
  const { root, policy, discovered } = options;
  const packages = resolvablePackageOptions(discovered);
  const manifests = new Map(discovered.map(({ name, dir }) => [manifestPath(dir), name]));
  return {
    rules: {
      "starship/no-quarantined-imports": [
        "error",
        {
          root,
          paths: [...options.quarantinePaths],
          packages,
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
          packages,
          guards: [...options.guards],
        },
      ],
      "starship/import-zone": [
        "error",
        {
          root,
          workspaces: policy.workspaces.map(({ name, dir, zones }) =>
            definedFields({ name, dir, zones }),
          ),
          packages,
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
