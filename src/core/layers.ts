import { Array, Option } from "effect";
import type { Pack } from "./packs.ts";
import { Starship } from "./starship.ts";
import type { StarshipConfig } from "./starship.ts";

export const PYRAMID_TAGS = [
  "boundaries",
  "tsconfig",
  "lintBugs",
  "lintStyle",
  "deadCode",
  "testing",
  "prose",
] as const;

export type PyramidTag = (typeof PYRAMID_TAGS)[number];

export type PyramidPack<Tag extends PyramidTag> = Extract<Pack, { readonly pack: Tag }>;

export type PackLayers = { readonly [Tag in PyramidTag]: PyramidPack<Tag> | undefined };

export function packLayers(config: Pick<StarshipConfig, "packs">): PackLayers {
  const full = Array.some(config.packs, (pack) => pack.pack === "core");
  const layer = <Tag extends PyramidTag>(
    tag: Tag,
    fallback: PyramidPack<Tag>,
  ): PyramidPack<Tag> | undefined =>
    Option.getOrUndefined(
      Array.findFirst(config.packs, (pack): pack is PyramidPack<Tag> => pack.pack === tag),
    ) ?? (full ? fallback : undefined);
  return {
    boundaries: layer("boundaries", Starship.boundaries()),
    tsconfig: layer("tsconfig", Starship.tsconfig()),
    lintBugs: layer("lintBugs", Starship.lintBugs()),
    lintStyle: layer("lintStyle", Starship.lintStyle()),
    deadCode: layer("deadCode", Starship.deadCode()),
    testing: layer("testing", Starship.testing()),
    prose: layer("prose", Starship.prose()),
  };
}
