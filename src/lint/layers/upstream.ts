import { Array, Record } from "effect";
import cloudflarePreset from "@cloudflare/oxlint-config";
import type { JsPlugin, OxlintConfig, OxlintOverride } from "../oxlint-types.ts";
import type { RuleTable } from "./layer.ts";

const UPSTREAM: OxlintConfig = cloudflarePreset;

export const BUG_RULES: ReadonlySet<string> = new Set([
  "@nkzw/require-use-effect-arguments",
  "@typescript-eslint/ban-ts-comment",
  "@typescript-eslint/no-array-delete",
  "@typescript-eslint/no-duplicate-enum-values",
  "@typescript-eslint/no-duplicate-type-constituents",
  "@typescript-eslint/no-empty-object-type",
  "@typescript-eslint/no-explicit-any",
  "@typescript-eslint/no-extra-non-null-assertion",
  "@typescript-eslint/no-for-in-array",
  "@typescript-eslint/no-misused-new",
  "@typescript-eslint/no-misused-promises",
  "@typescript-eslint/no-misused-spread",
  "@typescript-eslint/no-non-null-asserted-nullish-coalescing",
  "@typescript-eslint/no-non-null-asserted-optional-chain",
  "@typescript-eslint/no-unnecessary-parameter-property-assignment",
  "@typescript-eslint/no-unnecessary-type-constraint",
  "@typescript-eslint/no-unsafe-declaration-merging",
  "@typescript-eslint/no-unsafe-function-type",
  "@typescript-eslint/no-unsafe-unary-minus",
  "@typescript-eslint/no-wrapper-object-types",
  "@typescript-eslint/prefer-as-const",
  "@typescript-eslint/prefer-namespace-keyword",
  "@typescript-eslint/require-array-sort-compare",
  "@typescript-eslint/return-await",
  "@typescript-eslint/triple-slash-reference",
  "array-callback-return",
  "constructor-super",
  "eqeqeq",
  "for-direction",
  "getter-return",
  "import-x/export",
  "import/no-self-import",
  "jsx-a11y/alt-text",
  "no-array-constructor",
  "no-async-promise-executor",
  "no-case-declarations",
  "no-class-assign",
  "no-compare-neg-zero",
  "no-cond-assign",
  "no-const-assign",
  "no-constant-binary-expression",
  "no-constant-condition",
  "no-control-regex",
  "no-debugger",
  "no-delete-var",
  "no-dupe-class-members",
  "no-dupe-else-if",
  "no-dupe-keys",
  "no-duplicate-case",
  "no-empty",
  "no-empty-character-class",
  "no-empty-pattern",
  "no-empty-static-block",
  "no-eval",
  "no-ex-assign",
  "no-extra-bind",
  "no-extra-boolean-cast",
  "no-fallthrough",
  "no-func-assign",
  "no-global-assign",
  "no-implied-eval",
  "no-import-assign",
  "no-invalid-regexp",
  "no-irregular-whitespace",
  "no-loss-of-precision",
  "no-misleading-character-class",
  "no-new-native-nonconstructor",
  "no-new-wrappers",
  "no-nonoctal-decimal-escape",
  "no-obj-calls",
  "no-promise-executor-return",
  "no-prototype-builtins",
  "no-redeclare",
  "no-self-assign",
  "no-self-compare",
  "no-setter-return",
  "no-shadow-restricted-names",
  "no-sparse-arrays",
  "no-this-before-super",
  "no-throw-literal",
  "no-undef",
  "no-unexpected-multiline",
  "no-unreachable",
  "no-unsafe-finally",
  "no-unsafe-negation",
  "no-unsafe-optional-chaining",
  "no-unused-expressions",
  "no-unused-labels",
  "no-unused-private-class-members",
  "no-unused-vars",
  "no-useless-assignment",
  "no-useless-backreference",
  "no-useless-catch",
  "no-useless-escape",
  "no-useless-rename",
  "no-with",
  "oxc/approx-constant",
  "oxc/bad-bitwise-operator",
  "oxc/bad-char-at-comparison",
  "oxc/bad-comparison-sequence",
  "oxc/bad-min-max-func",
  "oxc/bad-object-literal-comparison",
  "oxc/bad-replace-all-arg",
  "oxc/const-comparisons",
  "oxc/double-comparisons",
  "oxc/misrefactored-assign-op",
  "oxc/missing-throw",
  "oxc/number-arg-out-of-range",
  "oxc/uninvoked-array-callback",
  "prefer-promise-reject-errors",
  "preserve-caught-error",
  "promise/no-multiple-resolved",
  "promise/no-return-in-finally",
  "quality/no-chained-type-assertions",
  "quality/no-known-value-widening",
  "quality/no-reflect-apply",
  "quality/no-reflect-get",
  "quality/no-unknown-returns",
  "quality/no-unknown-type-aliases",
  "quality/no-unsafe-dictionary-type",
  "quality/no-widen-then-assert",
  "react/button-has-type",
  "react/checked-requires-onchange-or-readonly",
  "react/error-boundaries",
  "react/exhaustive-deps",
  "react/globals",
  "react/immutability",
  "react/incompatible-library",
  "react/jsx-key",
  "react/jsx-no-comment-textnodes",
  "react/jsx-no-duplicate-props",
  "react/jsx-no-script-url",
  "react/jsx-no-target-blank",
  "react/jsx-no-undef",
  "react/jsx-props-no-spread-multi",
  "react/no-children-prop",
  "react/no-danger-with-children",
  "react/no-direct-mutation-state",
  "react/no-find-dom-node",
  "react/no-is-mounted",
  "react/no-render-return-value",
  "react/no-string-refs",
  "react/no-unescaped-entities",
  "react/no-unknown-property",
  "react/preserve-manual-memoization",
  "react/purity",
  "react/refs",
  "react/require-render-return",
  "react/rules-of-hooks",
  "react/set-state-in-effect",
  "react/set-state-in-render",
  "react/static-components",
  "react/unsupported-syntax",
  "react/use-memo",
  "react/void-dom-elements-no-children",
  "require-yield",
  "starship/validator-not-function",
  "typescript/await-thenable",
  "typescript/no-confusing-non-null-assertion",
  "typescript/no-floating-promises",
  "typescript/no-non-null-assertion",
  "typescript/no-unnecessary-type-assertion",
  "typescript/no-unsafe-argument",
  "typescript/no-unsafe-assignment",
  "typescript/no-unsafe-call",
  "typescript/no-unsafe-member-access",
  "typescript/no-unsafe-return",
  "typescript/no-unsafe-type-assertion",
  "typescript/only-throw-error",
  "typescript/switch-exhaustiveness-check",
  "typescript/unbound-method",
  "typescript/use-unknown-in-catch-callback-variable",
  "unicorn/no-abusive-eslint-disable",
  "unicorn/no-array-fill-with-reference-type",
  "unicorn/no-invalid-fetch-options",
  "unicorn/no-invalid-remove-event-listener",
  "unicorn/no-useless-spread",
  "unicorn/prefer-set-size",
  "use-isnan",
  "valid-typeof",
]);

export const TYPE_AWARE_BUG_RULES: ReadonlySet<string> = new Set([
  "@typescript-eslint/no-array-delete",
  "@typescript-eslint/no-duplicate-type-constituents",
  "@typescript-eslint/no-for-in-array",
  "@typescript-eslint/no-misused-promises",
  "@typescript-eslint/no-misused-spread",
  "@typescript-eslint/no-unsafe-unary-minus",
  "@typescript-eslint/require-array-sort-compare",
  "@typescript-eslint/return-await",
  "typescript/await-thenable",
  "typescript/no-floating-promises",
  "typescript/no-unnecessary-type-assertion",
  "typescript/no-unsafe-argument",
  "typescript/no-unsafe-assignment",
  "typescript/no-unsafe-call",
  "typescript/no-unsafe-member-access",
  "typescript/no-unsafe-return",
  "typescript/no-unsafe-type-assertion",
  "typescript/only-throw-error",
  "typescript/switch-exhaustiveness-check",
  "typescript/unbound-method",
  "typescript/use-unknown-in-catch-callback-variable",
]);

export const UNTYPED_BUG_RULES: ReadonlySet<string> = new Set(
  Array.filter([...BUG_RULES], (name) => !TYPE_AWARE_BUG_RULES.has(name)),
);

export const STYLE_RULES: ReadonlySet<string> = new Set([
  "@nkzw/no-instanceof",
  "@typescript-eslint/array-type",
  "@typescript-eslint/no-import-type-side-effects",
  "@typescript-eslint/no-require-imports",
  "curly",
  "import-x/no-namespace",
  "import/consistent-type-specifier-style",
  "no-console",
  "no-regex-spaces",
  "no-var",
  "no-warning-comments",
  "object-shorthand",
  "oxc/no-accumulating-spread",
  "prefer-arrow-callback",
  "prefer-const",
  "prefer-object-has-own",
  "prefer-rest-params",
  "prefer-spread",
  "quality/no-array-filter-map",
  "quality/no-conditional-empty-object-spread",
  "quality/no-object-parameters",
  "quality/no-reduce-accumulator-copy",
  "react/display-name",
  "starship/consistent-type-definitions",
  "starship/no-junk-drawer-files",
  "typescript/consistent-type-imports",
  "unicorn/catch-error-name",
  "unicorn/consistent-empty-array-spread",
  "unicorn/consistent-function-scoping",
  "unicorn/no-hex-escape",
  "unicorn/no-magic-array-flat-depth",
  "unicorn/no-typeof-undefined",
  "unicorn/no-unnecessary-slice-end",
  "unicorn/no-useless-promise-resolve-reject",
  "unicorn/numeric-separators-style",
  "unicorn/prefer-array-flat-map",
  "unicorn/prefer-array-index-of",
  "unicorn/prefer-array-some",
  "unicorn/prefer-at",
  "unicorn/prefer-dom-node-append",
  "unicorn/prefer-import-meta-properties",
  "unicorn/prefer-native-coercion-functions",
  "unicorn/prefer-node-protocol",
  "unicorn/prefer-number-properties",
  "unicorn/prefer-optional-catch-binding",
  "unicorn/prefer-set-has",
  "unicorn/prefer-single-call",
  "unicorn/prefer-string-raw",
  "unicorn/prefer-string-replace-all",
  "unicorn/prefer-string-slice",
  "unicorn/prefer-structured-clone",
  "unicorn/prefer-top-level-await",
  "unicorn/text-encoding-identifier-case",
]);

export const TESTING_RULES: ReadonlySet<string> = new Set([
  "bun:test/no-disabled-tests",
  "bun:test/no-focused-tests",
  "bun:test/expect-expect",
  "bun:test/no-conditional-expect",
  "bun:test/valid-expect",
  "starship/no-module-mock",
  "starship/no-real-timers-in-tests",
  "starship/no-source-reads-in-tests",
  "starship/no-inline-lint-disable-in-tests",
  "starship/no-test-doubles",
  "starship/no-snapshot-tests",
  "starship/no-dom-render-tests",
  "no-only-tests/no-only-tests",
  "starship/no-vitest",
]);

export const REPLACED_RULES: ReadonlyMap<string, string> = new Map([
  ["@typescript-eslint/await-thenable", "typescript/await-thenable"],
  ["@typescript-eslint/no-floating-promises", "typescript/no-floating-promises"],
  ["typescript/consistent-type-definitions", "starship/consistent-type-definitions"],
]);

function isTestRelaxationOverride(override: OxlintOverride): boolean {
  const rules = override.rules;
  return (
    rules !== undefined &&
    (rules["typescript/no-explicit-any"] === "off" ||
      rules["typescript/no-non-null-assertion"] === "off" ||
      rules["no-console"] === "off")
  );
}

export const UPSTREAM_OVERRIDES: ReadonlyArray<OxlintOverride> = Array.filter(
  UPSTREAM.overrides ?? [],
  (override) => !isTestRelaxationOverride(override),
);

export const UPSTREAM_ENV: Readonly<Record<string, boolean>> = UPSTREAM.env ?? {};

export const UPSTREAM_IGNORE_PATTERNS: ReadonlyArray<string> = UPSTREAM.ignorePatterns ?? [];

export const UPSTREAM_JS_PLUGINS: ReadonlyArray<JsPlugin> = Array.flatMap(
  UPSTREAM.jsPlugins ?? [],
  (plugin) => (typeof plugin === "string" ? [] : [plugin]),
);

function pickTable(table: RuleTable | undefined, names: ReadonlySet<string>): RuleTable {
  return Record.fromEntries(
    Array.filter(Record.toEntries(table ?? {}), ([name]) => names.has(name)),
  );
}

export function pickRules(names: ReadonlySet<string>): RuleTable {
  return pickTable(UPSTREAM.rules, names);
}

export function pickOverrides(names: ReadonlySet<string>): ReadonlyArray<OxlintOverride> {
  return Array.flatMap(UPSTREAM_OVERRIDES, (override) => {
    const rules = pickTable(override.rules, names);
    return Record.keys(rules).length === 0 ? [] : [{ ...override, rules }];
  });
}

export function pickAnywhere(names: ReadonlySet<string>): RuleTable {
  return Record.fromEntries([
    ...Record.toEntries(pickRules(names)),
    ...Array.flatMap(pickOverrides(names), (override) => Record.toEntries(override.rules ?? {})),
  ]);
}

export function pickJsPlugins(names: ReadonlyArray<string>): ReadonlyArray<JsPlugin> {
  return Array.filter(UPSTREAM_JS_PLUGINS, (plugin) => names.includes(plugin.name));
}
