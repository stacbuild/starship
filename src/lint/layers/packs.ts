import type {
  AmbientEnvPack,
  CompiledPolicy,
  E2ePack,
  EffectPack,
  FileSizePack,
  OraclePack,
  Pack,
  RuleSelector,
  StarshipConfig,
  StarshipKind,
  ThinShellPack,
} from "../../core/index.ts";
import { SHELL_KINDS } from "../../core/index.ts";
import type { WorkspaceGuard } from "../guards.ts";
import type { OxlintOverride, RuleEntry } from "../oxlint-types.ts";
import type { RuleScope } from "../rule-entries.ts";
import { definedFields, selectorOption } from "../rule-entries.ts";
import type { IoPackages } from "../rules/file-anatomy.ts";
import {
  DEFAULT_ADAPTER_MAX_BRANCHES,
  DEFAULT_ADAPTER_MAX_FILE_BRANCHES,
} from "../rules/io-walls.ts";
import { DEFAULT_SERVICE_MAX_COMPLEXITY, DEFAULT_UI_MAX_COMPLEXITY } from "../rules/thin-shell.ts";
import { TEST_SUPPORT_FILES } from "../test-files.ts";
import type { LintWorkspace } from "../workspaces.ts";
import { resolvablePackageOptions } from "../workspaces.ts";
import type { LintLayer, RuleTable } from "./layer.ts";

export const EFFECT_PLUGIN_NAME = "starship-effect";
export const ORACLE_PLUGIN_NAME = "oracle";

const DEFAULT_SHELL_MAX_DEPTH = 2;

const DEFAULT_SHELL_MAX_LINES_PER_FUNCTION = 60;

export const DEFAULT_DETERMINISTIC_KINDS: ReadonlyArray<StarshipKind> = ["domain", "shared"];

export const KIND_AWARE_RULES: ReadonlyArray<string> = [
  "starship/external-imports",
  "starship/no-ambient-env",
  "starship-effect/no-service-constructor-imports",
  "starship-effect/no-effect-run",
  "starship-effect/no-vendor-transport",
  "starship-effect/no-ambient-time-or-random",
  "starship-effect/no-raw-crypto",
  "starship-effect/no-raw-fetch",
  "starship-effect/prefer-effect-stdlib",
  "starship-effect/no-http-api-below-shell",
  "oracle/require-oracle-tests",
  "starship/io-imports",
  "starship/adapter-imports",
  "starship/adapter-io",
  "starship/adapter-branches",
  "starship/contract-boundary",
  "starship/no-test-imports",
  "starship/oracle-purity",
  "starship/e2e-no-internal-imports",
  "starship/thin-shell",
  "starship/no-pure-modules-in-shell",
];

export type ExternalImportBan = {
  readonly packages: ReadonlyArray<string>;
  readonly from: RuleSelector;
  readonly why: string;
  readonly allowTests?: boolean;
};

type PacksLayerOptions = {
  readonly config: StarshipConfig;
  readonly root: string;
  readonly scope: RuleScope;
  readonly policy: CompiledPolicy;
  readonly discovered: ReadonlyArray<LintWorkspace>;
  readonly jsPluginNames: ReadonlySet<string>;
  readonly externalImports: ReadonlyArray<ExternalImportBan>;
  readonly guards: ReadonlyArray<WorkspaceGuard>;
};

export function packOf<P extends Pack["pack"]>(
  config: Pick<StarshipConfig, "packs">,
  tag: P,
): Extract<Pack, { readonly pack: P }> | undefined {
  return config.packs.find(
    (pack): pack is Extract<Pack, { readonly pack: P }> => pack.pack === tag,
  );
}

function effectRules(pack: EffectPack, scope: RuleScope): RuleTable {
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
    "starship-effect/no-raw-crypto": ["error", { ...scope, hosts }],
    "starship-effect/no-raw-fetch": ["error", { ...scope, hosts }],
    "starship-effect/prefer-effect-stdlib": ["error", { ...scope, hosts }],
    "starship-effect/no-http-api-below-shell": ["error", { ...scope, hosts }],
    "starship-effect/prefer-inferred-service": "error",
    "starship-effect/one-http-api-group": "error",
    "starship-effect/http-api-error-reporter-ignore": "error",
    "unicorn/prefer-top-level-await": "off",
  };
}

function oracleRules(
  pack: OraclePack,
  scope: RuleScope,
  e2eWorkspaces: ReadonlyArray<string>,
): RuleTable {
  const harnesses = pack.testHarnesses;
  const maxChars = pack.maxStatementChars;
  const { maxWords, allowTerms } = pack;
  return {
    "oracle/no-direct-tanstack": "error",
    "oracle/no-unit-test":
      harnesses === undefined ? "error" : ["error", { harnesses: [...harnesses] }],
    "oracle/oracle-property-only": "error",
    "oracle/pure-model": "error",
    "oracle/replayable-seed": "error",
    "oracle/probe-form": "error",
    "oracle/require-oracle-tests": [
      "error",
      definedFields({
        ...scope,
        e2e: [...e2eWorkspaces],
        harnesses: harnesses === undefined ? undefined : [...harnesses],
      }),
    ],
    "oracle/law-concise": maxChars === undefined ? "off" : ["error", { maxChars }],
    "oracle/no-fake-attribution": pack.banFakeAttribution === true ? "error" : "off",
    "oracle/law-readability":
      maxWords === undefined && allowTerms === undefined
        ? "error"
        : [
            "error",
            definedFields({
              maxWords,
              allowTerms: allowTerms === undefined ? undefined : [...allowTerms],
            }),
          ],
    "oracle/no-redundant-callee-law": "error",
    "oracle/no-sibling-law-sprawl":
      maxChars === undefined
        ? "error"
        : ["error", { maxCombinedChars: Math.max(0, maxChars - 50) }],
    "no-unused-expressions": ["error", { allowShortCircuit: true }],
  };
}

function fileSizeRule(
  pack: FileSizePack,
  root: string,
  io: IoPackages,
  guards: ReadonlyArray<WorkspaceGuard>,
): RuleEntry {
  return [
    "error",
    {
      root,
      budgets: pack.budgets.map((budget) => ({ max: budget.max, paths: [...budget.paths] })),
      io: { db: [...io.db], http: [...io.http] },
      guards: [...guards],
    },
  ];
}

function thinShellRules(
  pack: ThinShellPack | undefined,
  scope: RuleScope,
  io: IoSetOptions,
  discovered: ReadonlyArray<LintWorkspace>,
  guards: ReadonlyArray<WorkspaceGuard>,
): RuleTable {
  return pack === undefined
    ? { "starship/thin-shell": "off", "starship/no-pure-modules-in-shell": "off" }
    : {
        "starship/thin-shell": [
          "error",
          {
            ...scope,
            serviceMaxComplexity: pack.serviceMaxComplexity ?? DEFAULT_SERVICE_MAX_COMPLEXITY,
            uiMaxComplexity: pack.uiMaxComplexity ?? DEFAULT_UI_MAX_COMPLEXITY,
            budgets: (pack.budgets ?? []).map((budget) => ({
              maxComplexity: budget.maxComplexity,
              paths: [...budget.paths],
            })),
            guards: [...guards],
          },
        ],
        "starship/no-pure-modules-in-shell": [
          "error",
          definedFields({
            ...scope,
            ...io,
            packages: resolvablePackageOptions(discovered),
            checkUiBrowserPureModules: pack.checkUiBrowserPureModules ?? true,
            browserPackages:
              pack.browserPackages === undefined ? undefined : [...pack.browserPackages],
            guards: [...guards],
          }),
        ],
      };
}

function thinShellOverrides(
  pack: ThinShellPack | undefined,
  policy: CompiledPolicy,
): ReadonlyArray<OxlintOverride> {
  const prefixes = policy.workspaces.flatMap(({ kind, dir }) =>
    SHELL_KINDS.includes(kind) ? [dir === "." ? "" : `${dir}/`] : [],
  );
  const nested = policy.workspaces.flatMap(({ kind, dir }) =>
    !SHELL_KINDS.includes(kind) && prefixes.some((prefix) => dir.startsWith(prefix))
      ? [`${dir}/**`]
      : [],
  );
  return pack === undefined || prefixes.length === 0
    ? []
    : [
        {
          files: prefixes.map((prefix) => `${prefix}**`),
          excludeFiles: [
            ...nested,
            ...prefixes.flatMap((prefix) => TEST_SUPPORT_FILES.map((glob) => `${prefix}${glob}`)),
          ],
          rules: {
            "max-depth": ["error", pack.maxDepth ?? DEFAULT_SHELL_MAX_DEPTH],
            "max-lines-per-function": [
              "error",
              {
                max: pack.maxLinesPerFunction ?? DEFAULT_SHELL_MAX_LINES_PER_FUNCTION,
                skipBlankLines: true,
                skipComments: true,
              },
            ],
          },
        },
      ];
}

function ambientEnvRule(pack: AmbientEnvPack, scope: RuleScope): RuleEntry {
  return [
    "error",
    definedFields({
      ...scope,
      allow: (pack.allow ?? []).map(selectorOption),
      allowPaths: pack.allowPaths === undefined ? undefined : [...pack.allowPaths],
      allowTests: true,
      envModules: (pack.envModules ?? []).map((module) => ({
        source: module.source,
        imports: [...module.imports],
      })),
    }),
  ];
}

function externalImportsRule(bans: ReadonlyArray<ExternalImportBan>, scope: RuleScope): RuleEntry {
  return bans.length === 0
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

type IoSetOptions = {
  readonly databasePackage: string | undefined;
  readonly ormPackages: ReadonlyArray<string>;
  readonly httpPackages: ReadonlyArray<string>;
};

function ioSetOptions(config: StarshipConfig, policy: CompiledPolicy): IoSetOptions {
  return {
    databasePackage: policy.database?.package,
    ormPackages: [...policy.ormPackages],
    httpPackages: [...(packOf(config, "ioWalls")?.httpPackages ?? [])],
  };
}

function ioWallsRules(
  config: StarshipConfig,
  policy: CompiledPolicy,
  scope: RuleScope,
  discovered: ReadonlyArray<LintWorkspace>,
  guards: ReadonlyArray<WorkspaceGuard>,
): RuleTable {
  const ioWalls = packOf(config, "ioWalls");
  const fields = definedFields({
    ...scope,
    ...ioSetOptions(config, policy),
    maxBranches: ioWalls?.adapters?.maxBranches ?? DEFAULT_ADAPTER_MAX_BRANCHES,
    maxFileBranches: ioWalls?.adapters?.maxFileBranches ?? DEFAULT_ADAPTER_MAX_FILE_BRANCHES,
  });
  const options: RuleEntry = ["error", fields];
  return {
    "starship/io-imports": options,
    "starship/adapter-imports": [
      "error",
      { ...scope, packages: resolvablePackageOptions(discovered) },
    ],
    "starship/adapter-io": options,
    "starship/adapter-branches": ["error", { ...fields, guards: [...guards] }],
  };
}

function ioPackagesOf(config: StarshipConfig, policy: CompiledPolicy): IoPackages {
  const database = policy.database?.package;
  return {
    db: [...(database === undefined ? [] : [database]), ...policy.ormPackages],
    http: [...(packOf(config, "ioWalls")?.httpPackages ?? [])],
  };
}

function testKindRules(
  config: StarshipConfig,
  policy: CompiledPolicy,
  scope: RuleScope,
  discovered: ReadonlyArray<LintWorkspace>,
): RuleTable {
  const { contractBoundaries = [], allowEmbeddedSqlite = [] } = packOf(config, "oracle") ?? {};
  const packages = resolvablePackageOptions(discovered);
  return {
    "starship/no-test-imports": ["error", { ...scope, packages }],
    "starship/oracle-purity": [
      "error",
      {
        ...scope,
        packages,
        contractBoundaries: [...contractBoundaries],
        allowEmbeddedSqlite: [...allowEmbeddedSqlite],
      },
    ],
    "starship/contract-boundary": [
      "error",
      definedFields({
        ...scope,
        ...ioSetOptions(config, policy),
        contractBoundaries: [...contractBoundaries],
      }),
    ],
  };
}

function e2eOverrides(
  e2e: E2ePack | undefined,
  policy: CompiledPolicy,
  scope: RuleScope,
): ReadonlyArray<OxlintOverride> {
  if (e2e === undefined || "disabled" in e2e) {
    return [];
  }
  const dirs = policy.workspaces.flatMap((workspace) =>
    e2e.workspaces.includes(workspace.name)
      ? [workspace.dir === "." ? "**" : `${workspace.dir}/**`]
      : [],
  );
  return dirs.length === 0
    ? []
    : [
        {
          files: dirs,
          rules: {
            "starship/no-real-timers-in-tests": "off",
            "starship/e2e-no-retries": "error",
            "starship/e2e-no-blind-sleeps": "error",
            "starship/e2e-no-playwright": "error",
            "starship/e2e-no-internal-imports": [
              "error",
              definedFields({
                ...scope,
                e2eWorkspaces: [...e2e.workspaces],
                databasePackage: policy.database?.package,
                allowImports: [...(e2e.allowImports ?? [])],
              }),
            ],
            "starship/no-module-mock": "error",
            "starship/no-test-doubles": "error",
            "starship/no-snapshot-tests": "error",
            "starship/no-dom-render-tests": "error",
          },
        },
      ];
}

export function packsLayer(options: PacksLayerOptions): LintLayer {
  const { config, root, scope, policy } = options;
  const e2e = packOf(config, "e2e");
  const effect = options.jsPluginNames.has(EFFECT_PLUGIN_NAME)
    ? packOf(config, "effect")
    : undefined;
  const oracle = options.jsPluginNames.has(ORACLE_PLUGIN_NAME)
    ? packOf(config, "oracle")
    : undefined;
  const ambientEnv = packOf(config, "ambientEnv");
  const fileSize = packOf(config, "fileSize");
  const thinShell = packOf(config, "thinShell");
  const none: RuleTable = {};
  const tables: ReadonlyArray<RuleTable> = [
    {
      "starship/external-imports": externalImportsRule(
        [...(packOf(config, "externalImports")?.bans ?? []), ...options.externalImports],
        scope,
      ),
      "starship/no-ambient-env":
        ambientEnv === undefined ? "off" : ambientEnvRule(ambientEnv, scope),
      "starship/file-size":
        fileSize === undefined
          ? "off"
          : fileSizeRule(fileSize, root, ioPackagesOf(config, policy), options.guards),
    },
    thinShellRules(
      thinShell,
      scope,
      ioSetOptions(config, policy),
      options.discovered,
      options.guards,
    ),
    ioWallsRules(config, policy, scope, options.discovered, options.guards),
    testKindRules(config, policy, scope, options.discovered),
    effect === undefined ? none : effectRules(effect, scope),
    oracle === undefined
      ? none
      : oracleRules(oracle, scope, e2e === undefined || "disabled" in e2e ? [] : e2e.workspaces),
  ];
  return {
    rules: Object.fromEntries(tables.flatMap((table) => Object.entries(table))),
    overrides: [...thinShellOverrides(thinShell, policy), ...e2eOverrides(e2e, policy, scope)],
    jsPlugins: [],
  };
}
