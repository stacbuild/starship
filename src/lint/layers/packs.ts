import { Array, Function, Option, Record, String } from "effect";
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
import { DEFAULT_MAX_STATEMENT_CHARS, SHELL_KINDS } from "../../core/index.ts";
import type { WorkspaceGuard } from "../guards.ts";
import type { OxlintOverride, RuleEntry } from "../oxlint-types.ts";
import type { RuleScope } from "../rule-entries.ts";
import { definedFields, selectorOption } from "../rule-entries.ts";
import { POSTGRES_HARNESS } from "../rules/contract-scans.ts";
import type { IoPackages } from "../rules/file-anatomy.ts";
import {
  DEFAULT_MAX_FUNCTION_LINES,
  DEFAULT_MAX_JSX_FUNCTION_LINES,
} from "../rules/function-lines.ts";
import {
  DEFAULT_ADAPTER_MAX_BRANCHES,
  DEFAULT_ADAPTER_MAX_FILE_BRANCHES,
} from "../rules/io-walls.ts";
import { DEFAULT_SERVICE_MAX_COMPLEXITY, DEFAULT_UI_MAX_COMPLEXITY } from "../rules/thin-shell.ts";
import { TEST_SUPPORT_FILES } from "../test-files.ts";
import type { LintWorkspace } from "../workspaces.ts";
import { resolvablePackageOptions } from "../workspaces.ts";
import { fileBudgets } from "./file-budgets.ts";
import { externalImportsRule } from "./frameworks.ts";
import type { LintLayer, RuleTable } from "./layer.ts";

export const EFFECT_PLUGIN_NAME = "starship-effect";
export const ORACLE_PLUGIN_NAME = "oracle";

const DEFAULT_SHELL_MAX_DEPTH = 2;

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
  "starship-effect/domain-core-imports",
  "starship-effect/no-domain-mutable-state",
  "starship-effect/immutable-domain-signatures",
  "starship-effect/compose-domain-layers",
  "oracle/require-oracle-tests",
  "starship/io-imports",
  "starship/no-db-reexport",
  "starship/adapter-imports",
  "starship/adapter-io",
  "starship/adapter-branches",
  "starship/driver-io",
  "starship/page-script-isolation",
  "starship/contract-boundary",
  "starship/require-parser-tests",
  "starship/require-read-tests",
  "starship/require-schema-tests",
  "starship/schema-module-only",
  "starship/no-test-imports",
  "starship/oracle-purity",
  "starship/e2e-no-internal-imports",
  "starship/thin-shell",
  "starship/no-pure-modules-in-shell",
  "starship/runtime-targets",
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
  readonly databasePackages: ReadonlyArray<string>;
  readonly discovered: ReadonlyArray<LintWorkspace>;
  readonly jsPluginNames: ReadonlySet<string>;
  readonly externalImports: ReadonlyArray<ExternalImportBan>;
  readonly guards: ReadonlyArray<WorkspaceGuard>;
};

export const packOf: {
  <P extends Pack["pack"]>(
    tag: P,
  ): (config: Pick<StarshipConfig, "packs">) => Extract<Pack, { readonly pack: P }> | undefined;
  <P extends Pack["pack"]>(
    config: Pick<StarshipConfig, "packs">,
    tag: P,
  ): Extract<Pack, { readonly pack: P }> | undefined;
} = Function.dual(
  2,
  <P extends Pack["pack"]>(
    config: Pick<StarshipConfig, "packs">,
    tag: P,
  ): Extract<Pack, { readonly pack: P }> | undefined =>
    Option.getOrUndefined(
      Array.findFirst(
        config.packs,
        (pack): pack is Extract<Pack, { readonly pack: P }> => pack.pack === tag,
      ),
    ),
);

function effectRules(
  pack: EffectPack,
  scope: RuleScope,
  discovered: ReadonlyArray<LintWorkspace>,
): RuleTable {
  const deterministicKinds = [...(pack.deterministicKinds ?? DEFAULT_DETERMINISTIC_KINDS)];
  const hosts = [...(pack.hosts ?? [])];
  return {
    "starship-effect/no-manual-effect-error-tag": "error",
    "starship-effect/no-manual-tag-comparison": "error",
    "starship-effect/no-manual-tagged-construction": "error",
    "starship-effect/prefer-effect-match": "error",
    "starship-effect/no-schema-class": "error",
    "starship-effect/no-error-in-success-channel": [
      "error",
      { root: scope.root, packages: resolvablePackageOptions(discovered) },
    ],
    "starship-effect/no-service-constructor-imports": ["error", { ...scope, deterministicKinds }],
    "starship-effect/no-effect-run": ["error", { ...scope, hosts }],
    "starship-effect/no-vendor-transport":
      pack.banVendorTransport === false ? "off" : ["error", scope],
    "starship-effect/no-ambient-time-or-random": ["error", { ...scope, deterministicKinds, hosts }],
    "starship-effect/no-raw-crypto": ["error", { ...scope, hosts }],
    "starship-effect/no-raw-fetch": ["error", { ...scope, hosts }],
    "starship-effect/prefer-effect-stdlib": ["error", { ...scope, hosts }],
    "starship-effect/no-http-api-below-shell": ["error", { ...scope, hosts }],
    "starship-effect/domain-core-imports": ["error", scope],
    "starship-effect/no-domain-mutable-state": ["error", scope],
    "starship-effect/immutable-domain-signatures": ["error", scope],
    "starship-effect/compose-domain-layers": ["error", scope],
    "starship-effect/prefer-inferred-service": "error",
    "starship-effect/one-http-api-group": "error",
    "starship-effect/http-api-error-reporter-ignore": "error",
    "unicorn/prefer-top-level-await": "off",
  };
}

function lawFeatureRule(pack: OraclePack, root: string, policy: CompiledPolicy): RuleEntry {
  return pack.features === true
    ? [
        "error",
        {
          root,
          workspaces: Array.map(policy.workspaces, ({ name, dir, kind, featuresFrom }) =>
            definedFields({ name, dir, kind, featuresFrom }),
          ),
        },
      ]
    : "off";
}

const bansUiBrowserPureModules = (config: StarshipConfig): true | undefined =>
  packOf(config, "thinShell")?.checkUiBrowserPureModules === true ? true : undefined;

function oracleRules(
  pack: OraclePack,
  { config, scope, policy }: PacksLayerOptions,
  e2eWorkspaces: ReadonlyArray<string>,
): RuleTable {
  const harnesses = pack.testHarnesses;
  const maxChars = pack.maxStatementChars ?? DEFAULT_MAX_STATEMENT_CHARS;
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
        checkUiBrowserPureModules: bansUiBrowserPureModules(config),
        harnesses: harnesses === undefined ? undefined : [...harnesses],
      }),
    ],
    "oracle/law-concise": maxChars === false ? "off" : ["error", { maxChars }],
    "oracle/no-fake-attribution": pack.banFakeAttribution === false ? "off" : "error",
    "oracle/no-readme-authority": "error",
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
    "oracle/no-declaration-only-law": "error",
    "oracle/no-redundant-callee-law": "error",
    "oracle/no-sibling-law-sprawl": [
      "error",
      definedFields({
        ...scope,
        maxCombinedChars: maxChars === false ? undefined : Math.max(0, maxChars - 50),
      }),
    ],
    "oracle/law-feature": lawFeatureRule(pack, scope.root, policy),
    "no-unused-expressions": ["error", { allowShortCircuit: true }],
  };
}

function fileSizeRule(
  pack: FileSizePack,
  root: string,
  policy: CompiledPolicy,
  io: IoPackages,
  guards: ReadonlyArray<WorkspaceGuard>,
): RuleEntry {
  return [
    "error",
    {
      root,
      budgets: Array.map(fileBudgets(pack, policy), (budget) => ({
        max: budget.max,
        paths: [...budget.paths],
      })),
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
            budgets: Array.map(pack.budgets ?? [], (budget) => ({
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
            checkUiBrowserPureModules: pack.checkUiBrowserPureModules ?? false,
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
  const prefixes = Array.flatMap(policy.workspaces, ({ kind, dir }) =>
    SHELL_KINDS.includes(kind) ? [dir === "." ? "" : `${dir}/`] : [],
  );
  const nested = Array.flatMap(policy.workspaces, ({ kind, dir }) =>
    !SHELL_KINDS.includes(kind) && Array.some(prefixes, (prefix) => String.startsWith(prefix)(dir))
      ? [`${dir}/**`]
      : [],
  );
  return pack === undefined || prefixes.length === 0
    ? []
    : [
        {
          files: Array.map(prefixes, (prefix) => `${prefix}**`),
          excludeFiles: [
            ...nested,
            ...Array.flatMap(prefixes, (prefix) =>
              Array.map(TEST_SUPPORT_FILES, (glob) => `${prefix}${glob}`),
            ),
          ],
          rules: {
            "max-depth": ["error", pack.maxDepth ?? DEFAULT_SHELL_MAX_DEPTH],
            "max-lines-per-function": "off",
            "starship/max-lines-per-function": [
              "error",
              {
                max: pack.maxLinesPerFunction ?? DEFAULT_MAX_FUNCTION_LINES,
                maxJsx: pack.maxLinesPerJsxFunction ?? DEFAULT_MAX_JSX_FUNCTION_LINES,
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
      allow: Array.map(pack.allow ?? [], selectorOption),
      allowPaths: pack.allowPaths === undefined ? undefined : [...pack.allowPaths],
      allowTests: true,
      envModules: Array.map(pack.envModules ?? [], (module) => ({
        source: module.source,
        imports: [...module.imports],
      })),
    }),
  ];
}

type IoSetOptions = {
  readonly databasePackage: string | undefined;
  readonly ormPackages: ReadonlyArray<string>;
  readonly httpPackages: ReadonlyArray<string>;
};

function ioSetOptions({ config, policy, databasePackages }: PacksLayerOptions): IoSetOptions {
  return {
    databasePackage: policy.database?.package,
    ormPackages: [...databasePackages],
    httpPackages: [...(packOf(config, "ioWalls")?.httpPackages ?? [])],
  };
}

function ioWallsRules(
  { config, policy, scope, discovered, guards }: PacksLayerOptions,
  io: IoSetOptions,
): RuleTable {
  const ioWalls = packOf(config, "ioWalls");
  const fields = definedFields({
    ...scope,
    ...io,
    maxBranches: ioWalls?.adapters?.maxBranches ?? DEFAULT_ADAPTER_MAX_BRANCHES,
    maxFileBranches: ioWalls?.adapters?.maxFileBranches ?? DEFAULT_ADAPTER_MAX_FILE_BRANCHES,
  });
  const options: RuleEntry = ["error", fields];
  const packages = resolvablePackageOptions(discovered);
  return {
    "starship/io-imports": options,
    "starship/no-db-reexport": ["error", { ...scope, ormPackages: [...policy.ormPackages] }],
    "starship/adapter-imports": ["error", { ...scope, packages }],
    "starship/adapter-io": options,
    "starship/adapter-branches": ["error", { ...fields, guards: [...guards] }],
    "starship/driver-io": ["error", definedFields({ ...scope, ...io, packages })],
  };
}

function ioPackagesOf({ databasePackage, ormPackages, httpPackages }: IoSetOptions): IoPackages {
  return {
    db: [...(databasePackage === undefined ? [] : [databasePackage]), ...ormPackages],
    http: httpPackages,
  };
}

function testKindRules(
  { config, scope, discovered }: PacksLayerOptions,
  io: IoSetOptions,
): RuleTable {
  const oracle = packOf(config, "oracle");
  const contractBoundaries = [POSTGRES_HARNESS, ...(oracle?.contractBoundaries ?? [])];
  const packages = resolvablePackageOptions(discovered);
  return {
    "starship/no-test-imports": ["error", { ...scope, packages }],
    "starship/require-parser-tests": ["error", { ...scope, packages }],
    "starship/require-read-tests": ["error", { ...scope, packages }],
    "starship/require-schema-tests": ["error", { ...scope, packages }],
    "starship/schema-module-only": ["error", { ...scope, packages }],
    "starship/oracle-purity": [
      "error",
      {
        ...scope,
        packages,
        contractBoundaries,
        allowEmbeddedSqlite: [...(oracle?.allowEmbeddedSqlite ?? [])],
      },
    ],
    "starship/contract-boundary": [
      "error",
      definedFields({
        ...scope,
        ...io,
        packages,
        contractBoundaries,
        checkUiBrowserPureModules: bansUiBrowserPureModules(config),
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
  const dirs = Array.flatMap(policy.workspaces, (workspace) =>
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
  const io = ioSetOptions(options);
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
  const externalImports = packOf(config, "externalImports");
  const none: RuleTable = {};
  const tables: ReadonlyArray<RuleTable> = [
    {
      "starship/external-imports": externalImportsRule(
        [...(externalImports?.bans ?? []), ...options.externalImports],
        externalImports?.allowFrameworks ?? [],
        scope,
      ),
      "starship/no-ambient-env":
        ambientEnv === undefined ? "off" : ambientEnvRule(ambientEnv, scope),
      "starship/file-size":
        fileSize === undefined
          ? "off"
          : fileSizeRule(fileSize, root, policy, ioPackagesOf(io), options.guards),
    },
    thinShellRules(thinShell, scope, io, options.discovered, options.guards),
    ioWallsRules(options, io),
    {
      "starship/runtime-targets": ["error", scope],
      "starship/page-script-isolation": ["error", scope],
    },
    testKindRules(options, io),
    effect === undefined ? none : effectRules(effect, scope, options.discovered),
    oracle === undefined
      ? none
      : oracleRules(oracle, options, e2e === undefined || "disabled" in e2e ? [] : e2e.workspaces),
  ];
  return {
    rules: Record.fromEntries(Array.flatMap(tables, (table) => Record.toEntries(table))),
    overrides: [...thinShellOverrides(thinShell, policy), ...e2eOverrides(e2e, policy, scope)],
    jsPlugins: [],
  };
}
