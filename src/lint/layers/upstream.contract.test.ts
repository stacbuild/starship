import { describe, expect, test } from "bun:test";
import cloudflarePreset from "@cloudflare/oxlint-config";
import { Schema } from "effect";
import { compilePolicy, Starship } from "../../core/index.ts";
import type { OxlintConfig, OxlintOverride } from "../oxlint-types.ts";
import { boundariesLayer } from "./boundaries.ts";
import { bugsLayer } from "./bugs.ts";
import { composeLayers, NATIVE_PLUGINS } from "./compose.ts";
import type { LintLayer } from "./layer.ts";
import { proseLayer } from "./prose.ts";
import { styleLayer } from "./style.ts";
import { testingLayer } from "./testing.ts";
import {
  BUG_RULES,
  REPLACED_RULES,
  STYLE_RULES,
  TESTING_RULES,
  TYPE_AWARE_BUG_RULES,
  UNTYPED_BUG_RULES,
  UPSTREAM_OVERRIDES,
} from "./upstream.ts";

const preset: OxlintConfig = cloudflarePreset;

const DROPPED_RULES: ReadonlySet<string> = new Set(["vitest/require-awaited-expect-poll"]);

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

const BunRules = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    aliases: Schema.Array(Schema.String),
    scope: Schema.String,
    type_aware: Schema.Boolean,
  }),
);

function bunLintRules() {
  const listed = Bun.spawnSync([process.execPath, "lint", "--no-script", "--rules", "-f", "json"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  expect(listed.exitCode).toBe(0);
  return Schema.decodeSync(Schema.fromJsonString(BunRules))(listed.stdout.toString("utf8"));
}

function typeAwareRuleNames(): ReadonlySet<string> {
  return new Set(
    bunLintRules().flatMap((rule) => (rule.type_aware ? [rule.id, ...rule.aliases] : [])),
  );
}

describe("upstream lint partition", () => {
  test("drops only Cloudflare's test-relaxation override, the one that switches no-explicit-any off in test files", () => {
    const dropped = (preset.overrides ?? []).filter(
      (override) => !UPSTREAM_OVERRIDES.includes(override),
    );
    expect(dropped).toHaveLength(1);
    expect(dropped[0]?.rules?.["typescript/no-explicit-any"]).toBe("off");
  });

  test("files every upstream rule, top level and kept overrides, in exactly one of the bugs, style, and testing buckets, except the dropped Vitest rule", () => {
    const upstream = namesOf(preset.rules, UPSTREAM_OVERRIDES);
    const names = upstream.filter((name) => !DROPPED_RULES.has(name));
    expect(upstream.length - names.length).toBe(DROPPED_RULES.size);
    expect([...DROPPED_RULES].flatMap(homesOf)).toEqual([]);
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

  test("TYPE_AWARE_BUG_RULES holds exactly the bug rules that bun lint --rules marks type_aware, and style and testing hold none", () => {
    const typeAware = typeAwareRuleNames();
    expect(sorted([...BUG_RULES].filter((name) => typeAware.has(name)))).toEqual(
      sorted(TYPE_AWARE_BUG_RULES),
    );
    expect([...STYLE_RULES, ...TESTING_RULES].filter((name) => typeAware.has(name))).toEqual([]);
  });

  test("each layer emits exactly its bucket's rules, and boundaries and prose emit none of them", () => {
    expect(sorted(layerNames(bugsLayer({ reactHookFiles: [], typeAware: true })))).toEqual(
      sorted(BUG_RULES),
    );
    expect(sorted(layerNames(bugsLayer({ reactHookFiles: [], typeAware: false })))).toEqual(
      sorted(UNTYPED_BUG_RULES),
    );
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
          guards: [],
        }),
      ),
    ];
    expect(others.flatMap(homesOf)).toEqual([]);
  });

  test("NATIVE_PLUGINS maps every native plugin prefix and alias from bun lint --rules, including nested rule names", () => {
    const builtinScopes = new Set(["eslint", "bun", "bun:test", "json", "markdown", "prettier"]);
    const missing: Array<string> = [];
    for (const rule of bunLintRules()) {
      if (builtinScopes.has(rule.scope)) {
        continue;
      }
      for (const name of [rule.id, ...rule.aliases]) {
        const parts = name.split("/");
        const first = parts[0];
        if (first === undefined || parts.length < 2) {
          continue;
        }
        const prefix = parts.length >= 3 && first.startsWith("@") ? `${first}/${parts[1]}` : first;
        if (builtinScopes.has(prefix)) {
          continue;
        }
        if (!NATIVE_PLUGINS.has(prefix) && !missing.includes(prefix)) {
          missing.push(prefix);
        }
      }
    }
    expect(missing).toEqual([]);

    const composed = composeLayers({
      layers: [],
      typeAware: false,
      rules: [
        {
          "typescript-eslint/no-explicit-any": "error",
          "n/no-unsupported-features/node-builtins": ["error", { version: ">=16.0.0" }],
          "react_hooks/rules-of-hooks": "error",
          "jsdoc/require-param": "error",
          "vue/no-unused-vars": "error",
        },
      ],
    });
    expect(composed.plugins).toEqual(["jsdoc", "node", "react", "typescript", "vue"]);
  });
});
