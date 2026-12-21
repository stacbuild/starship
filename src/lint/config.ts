import { fileURLToPath } from "node:url";
import cloudflarePreset from "@cloudflare/oxlint-config";
import type {
  AmbientEnvPack,
  CompiledPolicy,
  EffectPack,
  FileSizePack,
  OraclePack,
  Pack,
  RuleSelector,
  StarshipConfig,
  StarshipKind,
  ThinShellPack,
} from "../core/index.ts";
import { compilePolicy } from "../core/index.ts";
import { Result } from "effect";
import type { OxlintConfig, OxlintOverride, RuleEntry, RuleOptionValue } from "./oxlint-types.ts";
import type { RuleOptionObject, RuleScope } from "./rule-entries.ts";
import { decodeOxlintOverrides, decodeOxlintRules, mergeRuleEntry } from "./rule-entries.ts";
import { TEST_FILES } from "./test-files.ts";
import { discoverLintWorkspaces } from "./workspaces.ts";

const cloudflareConfig: OxlintConfig = cloudflarePreset;

export type JsPluginDescriptor = {
  readonly name: string;
  readonly specifier: string;
};

export type RuleTable = Readonly<Record<string, RuleEntry>>;

export type StarshipOxlintOptions = {
  readonly noProseComments?: boolean | undefined;
  readonly reactHookFiles?: ReadonlyArray<string> | undefined;
  readonly ignorePatterns?: ReadonlyArray<string> | undefined;
  readonly jsPlugins?: ReadonlyArray<JsPluginDescriptor> | undefined;
  readonly rules?: RuleTable | undefined;
  readonly overrides?: ReadonlyArray<OxlintOverride> | undefined;
};

export type ImportWaiverOption = {
  readonly manifest: string;
  readonly specifier: string;
};

export type ExternalImportBan = {
  readonly packages: ReadonlyArray<string>;
  readonly from: RuleSelector;
  readonly why: string;
  readonly allowTests?: boolean;
};

export type ToOxlintOptions = {
  readonly root: string;
  readonly waivers?: ReadonlyArray<ImportWaiverOption>;
  readonly quarantinePaths?: ReadonlyArray<string>;
  readonly overrides?: ReadonlyArray<OxlintOverride>;
  readonly lintOverrides?: ReadonlyArray<OxlintOverride>;
  readonly jsPlugins?: ReadonlyArray<JsPluginDescriptor>;
  readonly extraRules?: Readonly<Record<string, RuleEntry>>;
  readonly ignorePatterns?: ReadonlyArray<string>;
  readonly externalImports?: ReadonlyArray<ExternalImportBan>;
};

export const STARSHIP_PLUGIN_NAME = "starship";
export const STARSHIP_PLUGIN_SPECIFIER = fileURLToPath(
  import.meta.resolve("@stacbuild/starship/lint/plugin"),
);
export const EFFECT_PLUGIN_NAME = "starship-effect";
export const ORACLE_PLUGIN_NAME = "oracle";

export const EFFECT_TEST_BLOCKS: ReadonlyArray<string> = ["it.effect", "it.scoped", "it.live"];

export const DEFAULT_DETERMINISTIC_KINDS: ReadonlyArray<StarshipKind> = ["domain", "shared"];

export const KIND_AWARE_RULES: ReadonlyArray<string> = [
  "starship/external-imports",
  "starship/no-ambient-env",
  "starship-effect/no-service-constructor-imports",
  "starship-effect/no-effect-run",
  "starship-effect/no-vendor-transport",
  "starship-effect/no-ambient-time-or-random",
  "oracle/require-oracle-tests",
];

export const REACT_HOOK_RULES: ReadonlyArray<string> = [
  "react/rules-of-hooks",
  "react/exhaustive-deps",
];

export const DEFAULT_REACT_HOOK_FILES: ReadonlyArray<string> = ["**/*.tsx", "**/*.jsx"];

const DEFAULT_IGNORE_PATTERNS: ReadonlyArray<string> = [
  "**/node_modules/**",
  "**/dist/**",
  "**/.turbo/**",
];

function isTestRelaxationOverride(override: OxlintOverride): boolean {
  const rules = override.rules;
  return (
    rules !== undefined &&
    (rules["typescript/no-explicit-any"] === "off" ||
      rules["typescript/no-non-null-assertion"] === "off" ||
      rules["no-console"] === "off")
  );
}

export function createStarshipOxlintConfig(options: StarshipOxlintOptions = {}): OxlintConfig {
  const baseOverrides = (cloudflareConfig.overrides ?? []).filter(
    (override) => !isTestRelaxationOverride(override),
  );

  const rules = new Map<string, RuleEntry>(Object.entries(cloudflareConfig.rules ?? {}));
  rules.delete("@typescript-eslint/await-thenable");
  rules.set("typescript/await-thenable", "error");
  rules.set("typescript/consistent-type-definitions", ["error", "type"]);
  rules.set("require-yield", "off");
  rules.set("starship/no-quarantined-imports", "off");
  rules.set("starship/no-em-dash", "error");
  rules.set("starship/no-prose-comments", options.noProseComments === true ? "error" : "off");
  rules.set("starship/boundary-imports", "off");
  rules.set("starship/import-zone", "off");
  rules.set("starship/allowed-paths", "off");
  rules.set("starship/validator-not-function", "error");
  rules.set("starship/external-imports", "off");
  rules.set("starship/no-ambient-env", "off");
  rules.set("starship/no-junk-drawer-files", "error");
  rules.set("starship/file-size", "off");
  rules.set("starship/thin-shell", "off");
  const hookRules: Array<readonly [string, RuleEntry]> = [];
  for (const name of REACT_HOOK_RULES) {
    hookRules.push([name, rules.get(name) ?? "error"]);
    rules.set(name, "off");
  }
  for (const [name, entry] of Object.entries(options.rules ?? {})) {
    rules.set(name, mergeRuleEntry(rules.get(name), entry));
  }

  const reactHookOverride: OxlintOverride = {
    files: [...new Set([...DEFAULT_REACT_HOOK_FILES, ...(options.reactHookFiles ?? [])])],
    rules: Object.fromEntries(hookRules),
  };

  const testIntegrityOverride: OxlintOverride = {
    files: [...TEST_FILES],
    rules: {
      "bun:test/no-disabled-tests": "error",
      "bun:test/no-focused-tests": "error",
      "bun:test/expect-expect": [
        "error",
        { additionalTestBlockFunctions: [...EFFECT_TEST_BLOCKS] },
      ],
      "bun:test/no-conditional-expect": "error",
      "bun:test/valid-expect": "error",
      "vitest/no-disabled-tests": "error",
      "vitest/no-focused-tests": "error",
      "vitest/expect-expect": ["error", { additionalTestBlockFunctions: [...EFFECT_TEST_BLOCKS] }],
      "vitest/no-conditional-expect": "error",
      "vitest/valid-expect": "error",
      "starship/no-module-mock": "error",
      "starship/no-real-timers-in-tests": "error",
      "starship/no-source-reads-in-tests": "error",
      "starship/no-inline-lint-disable-in-tests": "error",
    },
  };

  const mergedUserOverrides = (options.overrides ?? []).map((override): OxlintOverride =>
    override.rules === undefined
      ? override
      : {
          ...override,
          rules: Object.fromEntries(
            Object.entries(override.rules).map(([name, entry]) => [
              name,
              mergeRuleEntry(rules.get(name), entry),
            ]),
          ),
        },
  );

  return {
    ...cloudflareConfig,
    ignorePatterns: [
      ...new Set([
        ...(cloudflareConfig.ignorePatterns ?? []),
        ...DEFAULT_IGNORE_PATTERNS,
        ...(options.ignorePatterns ?? []),
      ]),
    ],
    jsPlugins: [
      ...(cloudflareConfig.jsPlugins ?? []),
      { name: STARSHIP_PLUGIN_NAME, specifier: STARSHIP_PLUGIN_SPECIFIER },
      ...(options.jsPlugins ?? []),
    ],
    overrides: [...baseOverrides, reactHookOverride, testIntegrityOverride, ...mergedUserOverrides],
    rules: Object.fromEntries(rules),
  };
}

function packOf<P extends Pack["pack"]>(
  config: StarshipConfig,
  tag: P,
): Extract<Pack, { readonly pack: P }> | undefined {
  for (const pack of config.packs) {
    if (isPack(pack, tag)) {
      return pack;
    }
  }
  return undefined;
}

function isPack<P extends Pack["pack"]>(
  pack: Pack,
  tag: P,
): pack is Extract<Pack, { readonly pack: P }> {
  return pack.pack === tag;
}

function selectorOption(selector: RuleSelector): RuleOptionValue {
  return typeof selector === "string" ? selector : { kind: [...selector.kind] };
}

function definedFields(
  fields: Readonly<Record<string, RuleOptionValue | undefined>>,
): RuleOptionObject {
  return Object.fromEntries(
    Object.entries(fields).filter(
      (entry): entry is [string, RuleOptionValue] => entry[1] !== undefined,
    ),
  );
}

function scopeOf(root: string, policy: CompiledPolicy): RuleScope {
  return {
    root,
    workspaces: policy.workspaces.map(({ name, dir, kind, db }) =>
      definedFields({ name, dir, kind, db }),
    ),
  };
}

function effectRules(pack: EffectPack, scope: RuleScope) {
  const deterministicKinds = [...(pack.deterministicKinds ?? DEFAULT_DETERMINISTIC_KINDS)];
  const hosts = [...(pack.hosts ?? [])];
  return {
    "starship-effect/no-manual-effect-error-tag": "error",
    "starship-effect/no-manual-tag-comparison": "error",
    "starship-effect/no-manual-tagged-construction": "error",
    "starship-effect/prefer-effect-match": "error",
    "starship-effect/no-schema-class": "error",
    "starship-effect/no-service-constructor-imports": ["error", { ...scope, deterministicKinds }],
    "starship-effect/no-effect-run": ["error", { ...scope, hosts }],
    "starship-effect/no-vendor-transport":
      pack.banVendorTransport === true ? ["error", scope] : "off",
    "starship-effect/no-ambient-time-or-random": ["error", { ...scope, deterministicKinds, hosts }],
    "starship-effect/prefer-inferred-service": "error",
    "starship-effect/one-http-api-group": "error",
  } satisfies RuleTable;
}

function oracleRules(pack: OraclePack) {
  const harnesses = pack.testHarnesses;
  const maxChars = pack.maxStatementChars;
  return {
    "oracle/no-direct-tanstack": "error",
    "oracle/no-unit-test":
      harnesses === undefined ? "error" : ["error", { harnesses: [...harnesses] }],
    "oracle/oracle-property-only": "error",
    "oracle/pure-model": "error",
    "oracle/replayable-seed": "error",
    "oracle/probe-form": "error",
    "oracle/require-oracle-tests": "off",
    "oracle/law-concise": maxChars === undefined ? "off" : ["error", { maxChars }],
    "oracle/no-fake-attribution": pack.banFakeAttribution === true ? "error" : "off",
    "no-unused-expressions": ["error", { allowShortCircuit: true }],
  } satisfies RuleTable;
}

function fileSizeRule(pack: FileSizePack, root: string): RuleEntry {
  return [
    "error",
    {
      root,
      budgets: pack.budgets.map((budget) => ({ max: budget.max, paths: [...budget.paths] })),
    },
  ];
}

function thinShellRule(pack: ThinShellPack, root: string): RuleEntry {
  return [
    "error",
    {
      root,
      budgets: pack.budgets.map((budget) => ({
        maxBranches: budget.maxBranches,
        paths: [...budget.paths],
      })),
    },
  ];
}

function ambientEnvRule(pack: AmbientEnvPack, scope: RuleScope): RuleEntry {
  return [
    "error",
    {
      ...scope,
      allow: (pack.allow ?? []).map(selectorOption),
      allowTests: true,
      envModules: (pack.envModules ?? []).map((module) => ({
        source: module.source,
        imports: [...module.imports],
      })),
    },
  ];
}

function externalImportsRule(
  bans: ReadonlyArray<ExternalImportBan> | undefined,
  scope: RuleScope,
): RuleEntry {
  return bans === undefined || bans.length === 0
    ? "off"
    : [
        "error",
        {
          ...scope,
          bans: bans.map((ban) =>
            definedFields({
              packages: [...ban.packages],
              from: [selectorOption(ban.from)],
              allowTests: ban.allowTests,
              why: ban.why,
            }),
          ),
        },
      ];
}

function manifestPath(dir: string): string {
  return dir === "." ? "package.json" : `${dir}/package.json`;
}

export function toOxlintConfig(config: StarshipConfig, options: ToOxlintOptions): OxlintConfig {
  const discovered = discoverLintWorkspaces(options.root);
  const policy = compilePolicy(
    config,
    discovered.map(({ name, dir, exports }) => ({ name, dir, exports: Object.keys(exports) })),
  );
  const scope = scopeOf(options.root, policy);
  const manifests = new Map(discovered.map(({ name, dir }) => [manifestPath(dir), name]));
  const plugins = new Set((options.jsPlugins ?? []).map((plugin) => plugin.name));
  const effect = plugins.has(EFFECT_PLUGIN_NAME) ? packOf(config, "effect") : undefined;
  const oracle = plugins.has(ORACLE_PLUGIN_NAME) ? packOf(config, "oracle") : undefined;
  const ambientEnv = packOf(config, "ambientEnv");
  const fileSize = packOf(config, "fileSize");
  const thinShell = packOf(config, "thinShell");
  const oxlintPack = packOf(config, "oxlint");
  const externalImportsPack = packOf(config, "externalImports");
  const packRules = decodeOxlintRules(oxlintPack?.rules ?? {});
  if (Result.isFailure(packRules)) {
    throw new Error(packRules.failure);
  }
  const packOverrides = decodeOxlintOverrides(oxlintPack?.overrides ?? []);
  if (Result.isFailure(packOverrides)) {
    throw new Error(packOverrides.failure);
  }
  const externalImports = [
    ...(externalImportsPack?.bans ?? []),
    ...(options.externalImports ?? []),
  ];

  const rules = new Map<string, RuleEntry>(
    Object.entries({
      "starship/no-quarantined-imports": [
        "error",
        {
          root: options.root,
          paths: [...(options.quarantinePaths ?? [])],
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
          root: options.root,
          policy,
          waivers: (options.waivers ?? []).flatMap((waiver) => {
            const from = manifests.get(waiver.manifest.replaceAll("\\", "/").replace(/^\.\//, ""));
            return from === undefined ? [] : [{ from, target: waiver.specifier }];
          }),
        },
      ],
      "starship/import-zone": [
        "error",
        {
          root: options.root,
          workspaces: policy.workspaces.map(({ name, dir, zones }) =>
            definedFields({ name, dir, zones }),
          ),
        },
      ],
      "starship/allowed-paths": [
        "error",
        {
          root: options.root,
          workspaces: policy.workspaces.map(({ name, dir, allowedPaths }) =>
            definedFields({ name, dir, allowedPaths }),
          ),
        },
      ],
      "starship/external-imports": externalImportsRule(externalImports, scope),
      "starship/no-ambient-env":
        ambientEnv === undefined ? "off" : ambientEnvRule(ambientEnv, scope),
      "starship/file-size": fileSize === undefined ? "off" : fileSizeRule(fileSize, options.root),
      "starship/thin-shell":
        thinShell === undefined ? "off" : thinShellRule(thinShell, options.root),
    } satisfies RuleTable),
  );
  const none: RuleTable = {};
  const extras: ReadonlyArray<RuleTable> = [
    effect === undefined ? none : effectRules(effect, scope),
    oracle === undefined ? none : oracleRules(oracle),
  ];
  for (const [name, entry] of extras.flatMap((table) => Object.entries(table))) {
    rules.set(name, entry);
  }
  for (const [name, entry] of Object.entries(packRules.success)) {
    rules.set(
      name,
      mergeRuleEntry(rules.get(name), entry, KIND_AWARE_RULES.includes(name) ? scope : undefined),
    );
  }
  for (const [name, entry] of Object.entries(options.extraRules ?? {})) {
    rules.set(
      name,
      mergeRuleEntry(rules.get(name), entry, KIND_AWARE_RULES.includes(name) ? scope : undefined),
    );
  }

  return createStarshipOxlintConfig({
    noProseComments: true,
    reactHookFiles: policy.workspaces.flatMap((workspace) =>
      workspace.ui === undefined ? [] : [workspace.dir === "." ? "**" : `${workspace.dir}/**`],
    ),
    ignorePatterns: [...(oxlintPack?.ignorePatterns ?? []), ...(options.ignorePatterns ?? [])],
    jsPlugins: options.jsPlugins,
    overrides: [
      ...packOverrides.success,
      ...(options.overrides ?? []),
      ...(options.lintOverrides ?? []),
    ],
    rules: Object.fromEntries(rules),
  });
}
