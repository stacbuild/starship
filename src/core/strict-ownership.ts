import { Array, Function, Option } from "effect";
import type { OraclePack, Pack } from "./packs.ts";
import { STRICT_KINDS } from "./schema.ts";
import type { StarshipKind } from "./schema.ts";
import type { StarshipConfig } from "./starship.ts";

export type StrictOwnership = {
  readonly exclude: ReadonlyArray<string>;
};

const isOraclePack = (pack: Pack): pack is OraclePack => pack.pack === "oracle";

export const strictOwnershipOf: {
  (workspace: {
    readonly name: string;
    readonly kind: StarshipKind;
  }): (config: StarshipConfig) => StrictOwnership | undefined;
  (
    config: StarshipConfig,
    workspace: { readonly name: string; readonly kind: StarshipKind },
  ): StrictOwnership | undefined;
} = Function.dual(
  2,
  (
    config: StarshipConfig,
    workspace: { readonly name: string; readonly kind: StarshipKind },
  ): StrictOwnership | undefined => {
    const oracle = Option.getOrUndefined(Array.findFirst(config.packs, isOraclePack));
    if (oracle === undefined) {
      return undefined;
    }
    if (STRICT_KINDS.includes(workspace.kind)) {
      return { exclude: [] };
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
