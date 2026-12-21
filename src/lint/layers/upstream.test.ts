import { describe, expect, test } from "bun:test";
import cloudflarePreset from "@cloudflare/oxlint-config";
import { compilePolicy, Starship } from "../../core/index.ts";
import type { OxlintConfig, OxlintOverride } from "../oxlint-types.ts";
import { boundariesLayer } from "./boundaries.ts";
import { bugsLayer } from "./bugs.ts";
import type { LintLayer } from "./layer.ts";
import { proseLayer } from "./prose.ts";
import { styleLayer } from "./style.ts";
import { testingLayer } from "./testing.ts";
import {
  BUG_RULES,
  REPLACED_RULES,
  STYLE_RULES,
  TESTING_RULES,
  UPSTREAM_OVERRIDES,
} from "./upstream.ts";

const preset: OxlintConfig = cloudflarePreset;

const BUCKETS: ReadonlyArray<readonly [string, ReadonlySet<string>]> = [
  ["bugs", BUG_RULES],
  ["style", STYLE_RULES],
  ["testing", TESTING_RULES],
];

const namesOf = (rules: OxlintConfig["rules"], overrides: ReadonlyArray<OxlintOverride>) => [
  ...new Set([
    ...Object.keys(rules ?? {}),
    ...overrides.flatMap((override) => Object.keys(override.rules ?? {})),
  ]),
];

const layerNames = (layer: LintLayer): ReadonlyArray<string> =>
  namesOf(layer.rules, layer.overrides);

const homesOf = (name: string): ReadonlyArray<string> =>
  BUCKETS.flatMap(([bucket, names]) => (names.has(name) ? [bucket] : []));

const sorted = (names: Iterable<string>): ReadonlyArray<string> =>
  [...names].toSorted((a, b) => a.localeCompare(b));

describe("upstream lint partition", () => {
  test("drops only Cloudflare's test-relaxation override, the one that switches no-explicit-any off in test files", () => {
    const dropped = (preset.overrides ?? []).filter(
      (override) => !UPSTREAM_OVERRIDES.includes(override),
    );
    expect(dropped).toHaveLength(1);
    expect(dropped[0]?.rules?.["typescript/no-explicit-any"]).toBe("off");
  });

  test("files every upstream rule, top level and kept overrides, in exactly one of the bugs, style, and testing buckets", () => {
    const names = namesOf(preset.rules, UPSTREAM_OVERRIDES);
    const unclassified = names.filter(
      (name) => homesOf(REPLACED_RULES.get(name) ?? name).length === 0,
    );
    const duplicated = names.flatMap((name) => {
      const homes = homesOf(REPLACED_RULES.get(name) ?? name);
      return homes.length > 1 ? [`${name}: ${homes.join(", ")}`] : [];
    });
    expect(unclassified).toEqual([]);
    expect(duplicated).toEqual([]);
  });

  test("keeps the buckets disjoint and every replaced upstream alias out of them", () => {
    const all = BUCKETS.flatMap(([, names]) => [...names]);
    expect(all.length).toBe(new Set(all).size);
    for (const [alias, canonical] of REPLACED_RULES) {
      expect(homesOf(alias), alias).toEqual([]);
      expect(homesOf(canonical), canonical).toHaveLength(1);
    }
  });

  test("each layer emits exactly its bucket's rules, and boundaries and prose emit none of them", () => {
    expect(sorted(layerNames(bugsLayer({ reactHookFiles: [] })))).toEqual(sorted(BUG_RULES));
    expect(sorted(layerNames(styleLayer()))).toEqual(sorted(STYLE_RULES));
    expect(sorted(layerNames(testingLayer({ testBlocks: [] })))).toEqual(sorted(TESTING_RULES));
    const others = [
      ...layerNames(proseLayer({ exclude: ["legacy"] })),
      ...layerNames(
        boundariesLayer({
          root: "/repo",
          policy: compilePolicy(
            Starship.define({ workspaces: { packages: {} }, packs: [Starship.boundaries()] }),
            [],
          ),
          discovered: [],
          waivers: [],
          quarantinePaths: [],
        }),
      ),
    ];
    expect(others.flatMap(homesOf)).toEqual([]);
  });
});
