import { Array, String } from "effect";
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
  const manifests = new Map(Array.map(discovered, ({ name, dir }) => [manifestPath(dir), name]));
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
          waivers: Array.flatMap(options.waivers, (waiver) => {
            const from = manifests.get(
              String.replace(/^\.\//, "")(String.replaceAll("\\", "/")(waiver.manifest)),
            );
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
          workspaces: Array.map(policy.workspaces, ({ name, dir, zones }) =>
            definedFields({ name, dir, zones }),
          ),
          packages,
        },
      ],
      "starship/allowed-paths": [
        "error",
        {
          root,
          workspaces: Array.map(policy.workspaces, ({ name, dir, allowedPaths }) =>
            definedFields({ name, dir, allowedPaths }),
          ),
        },
      ],
    },
    overrides: [],
    jsPlugins: [],
  };
}
