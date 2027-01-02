import { Array, Order, Record, String } from "effect";
import { fileURLToPath } from "node:url";
import type { JsPlugin, OxlintConfig, OxlintOverride, RuleEntry } from "../oxlint-types.ts";
import type { RuleScope } from "../rule-entries.ts";
import { isOffLevel, levelOf, mergeRuleEntry } from "../rule-entries.ts";
import { hostOverrideRules, hostRules } from "./host-rules.ts";
import type { LintLayer, RuleTable } from "./layer.ts";
import { KIND_AWARE_RULES } from "./packs.ts";
import { UPSTREAM_ENV, UPSTREAM_IGNORE_PATTERNS, UPSTREAM_JS_PLUGINS } from "./upstream.ts";

export const STARSHIP_PLUGIN_NAME = "starship";
export const STARSHIP_PLUGIN_SPECIFIER = fileURLToPath(
  import.meta.resolve("@stacbuild/starship/lint/plugin"),
);

const DEFAULT_IGNORE_PATTERNS: ReadonlyArray<string> = [
  "**/node_modules/**",
  "**/dist/**",
  "**/.turbo/**",
  "**/.source/**",
  "**/.alchemy/**",
  "**/.tanstack/**",
  "**/.agents/skills/**",
  "**/.claude/skills/**",
  "**/.codex/skills/**",
  "**/routeTree.gen.ts",
  "**/worker-configuration.d.ts",
];

export const NATIVE_PLUGINS: ReadonlyMap<string, string> = new Map([
  ["typescript", "typescript"],
  ["typescript-eslint", "typescript"],
  ["@typescript-eslint", "typescript"],
  ["import", "import"],
  ["import-x", "import"],
  ["jsdoc", "jsdoc"],
  ["jsx-a11y", "jsx-a11y"],
  ["jsx_a11y", "jsx-a11y"],
  ["oxc", "oxc"],
  ["promise", "promise"],
  ["react", "react"],
  ["react-hooks", "react"],
  ["react_hooks", "react"],
  ["react-perf", "react-perf"],
  ["react_perf", "react-perf"],
  ["unicorn", "unicorn"],
  ["vitest", "vitest"],
  ["vue", "vue"],
  ["jest", "jest"],
  ["node", "node"],
  ["n", "node"],
  ["nextjs", "nextjs"],
  ["@next/next", "nextjs"],
]);

type ComposeOptions = {
  readonly layers: ReadonlyArray<LintLayer>;
  readonly typeAware: boolean;
  readonly rules?: ReadonlyArray<RuleTable> | undefined;
  readonly scope?: RuleScope | undefined;
  readonly overrides?: ReadonlyArray<OxlintOverride> | undefined;
  readonly ignorePatterns?: ReadonlyArray<string> | undefined;
  readonly jsPlugins?: ReadonlyArray<JsPlugin> | undefined;
};

function prefixesOf(name: string): ReadonlyArray<string> {
  const parts = String.split(name, "/");
  return parts.length <= 1
    ? []
    : Array.map(
        Array.makeBy(parts.length - 1, (index) => index + 1),
        (end) => Array.join(Array.take(parts, end), "/"),
      );
}

function nativePluginOf(name: string): string | undefined {
  for (const prefix of prefixesOf(name)) {
    const plugin = NATIVE_PLUGINS.get(prefix);
    if (plugin !== undefined) {
      return plugin;
    }
  }
  return undefined;
}

function mergeOverride(override: OxlintOverride, rules: ReadonlyMap<string, RuleEntry>) {
  return override.rules === undefined
    ? override
    : {
        ...override,
        rules: Record.fromEntries(
          Array.map(Record.toEntries(hostOverrideRules(override.rules)), ([name, entry]) => [
            name,
            mergeRuleEntry(rules.get(name), entry),
          ]),
        ),
      };
}

function nativePlugins(
  entries: ReadonlyArray<readonly [string, RuleEntry]>,
): ReadonlyArray<string> {
  const plugins = new Set<string>();
  for (const [name, entry] of entries) {
    const plugin = nativePluginOf(name);
    if (plugin !== undefined && !isOffLevel(levelOf(entry))) {
      plugins.add(plugin);
    }
  }
  return Array.sort(
    [...plugins],
    Order.make<string>((a, b) => String.localeCompare(b)(a)),
  );
}

function usedJsPlugins(
  entries: ReadonlyArray<readonly [string, RuleEntry]>,
  candidates: ReadonlyArray<JsPlugin>,
  always: ReadonlyArray<JsPlugin>,
): ReadonlyArray<JsPlugin> {
  const prefixes = new Set(Array.flatMap(entries, ([name]) => prefixesOf(name)));
  const byName = new Map<string, JsPlugin>();
  for (const plugin of [...Array.filter(candidates, ({ name }) => prefixes.has(name)), ...always]) {
    if (!byName.has(plugin.name)) {
      byName.set(plugin.name, plugin);
    }
  }
  return [...byName.values()];
}

export function composeLayers(options: ComposeOptions): OxlintConfig {
  const rules = new Map<string, RuleEntry>(
    Array.flatMap(options.layers, (layer) => Record.toEntries(layer.rules)),
  );
  for (const [name, entry] of Array.flatMap(options.rules ?? [], (table) =>
    Record.toEntries(hostRules(table)),
  )) {
    const scope = KIND_AWARE_RULES.includes(name) ? options.scope : undefined;
    rules.set(name, mergeRuleEntry(rules.get(name), entry, scope));
  }
  const overrides = [
    ...Array.flatMap(options.layers, (layer) => layer.overrides),
    ...Array.map(options.overrides ?? [], (override) => mergeOverride(override, rules)),
  ];
  const entries = [
    ...rules,
    ...Array.flatMap(overrides, (override) => Record.toEntries(override.rules ?? {})),
  ];
  return {
    categories: { correctness: "off" },
    env: UPSTREAM_ENV,
    ignorePatterns: [
      ...new Set([
        ...UPSTREAM_IGNORE_PATTERNS,
        ...DEFAULT_IGNORE_PATTERNS,
        ...(options.ignorePatterns ?? []),
      ]),
    ],
    jsPlugins: usedJsPlugins(
      entries,
      [...UPSTREAM_JS_PLUGINS, ...Array.flatMap(options.layers, (layer) => layer.jsPlugins)],
      [
        { name: STARSHIP_PLUGIN_NAME, specifier: STARSHIP_PLUGIN_SPECIFIER },
        ...(options.jsPlugins ?? []),
      ],
    ),
    options: { reportUnusedDisableDirectives: "error", typeAware: options.typeAware },
    overrides,
    plugins: nativePlugins(entries),
    rules: Record.fromEntries(rules),
  };
}
