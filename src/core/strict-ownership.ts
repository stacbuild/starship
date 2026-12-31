import { Array, Function, Option } from "effect";
import type { OraclePack, Pack } from "./packs.ts";
import { STRICT_KINDS } from "./schema.ts";
import type { CompiledWorkspace } from "./schema.ts";
import type { StarshipConfig } from "./starship.ts";

export type StrictOwnership = {
  readonly exclude: ReadonlyArray<string>;
};

type OwnedWorkspace = Pick<CompiledWorkspace, "name" | "kind" | "vendor">;

type VendorDirs = Pick<CompiledWorkspace, "kind" | "vendor">;

const PARSER_FILES = "src/parsers/**";

const DRIVER_FILES = "src/drivers/**";

export function hasVendorParsers({ kind, vendor }: VendorDirs): boolean {
  return kind === "vendor" && vendor?.parsers === true;
}

export function hasVendorDrivers({ kind, vendor }: VendorDirs): boolean {
  return kind === "vendor" && vendor?.drivers === true;
}

const isOraclePack = (pack: Pack): pack is OraclePack => pack.pack === "oracle";

export const strictOwnershipOf: {
  (workspace: OwnedWorkspace): (config: StarshipConfig) => StrictOwnership | undefined;
  (config: StarshipConfig, workspace: OwnedWorkspace): StrictOwnership | undefined;
} = Function.dual(
  2,
  (config: StarshipConfig, workspace: OwnedWorkspace): StrictOwnership | undefined => {
    const oracle = Option.getOrUndefined(Array.findFirst(config.packs, isOraclePack));
    if (oracle === undefined) {
      return undefined;
    }
    if (STRICT_KINDS.includes(workspace.kind)) {
      return {
        exclude: [
          ...(hasVendorParsers(workspace) ? [PARSER_FILES] : []),
          ...(hasVendorDrivers(workspace) ? [DRIVER_FILES] : []),
        ],
      };
    }
    const selecting = Array.filter(
      oracle.strict ?? [],
      (rule) =>
        rule.packages?.includes(workspace.name) === true ||
        rule.kind?.includes(workspace.kind) === true,
    );
    return selecting.length === 0
      ? undefined
      : { exclude: [...new Set(Array.flatMap(selecting, (rule) => rule.exclude ?? []))] };
  },
);
