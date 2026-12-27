import { Schema } from "effect";
import { ModulePattern, PackagePattern } from "./patterns.ts";
import {
  CustomRule,
  PackageName,
  RelativePath,
  RuleSelector,
  StarshipKind,
  Subpath,
  SubpathPrefix,
} from "./schema.ts";

export const CorePack = Schema.Struct({ pack: Schema.Literal("core") });

export type CorePack = typeof CorePack.Type;

export const DatabasePack = Schema.Struct({
  pack: Schema.Literal("database"),
  package: PackageName,
  schemaPrefix: Schema.optionalKey(SubpathPrefix),
  runtimeSubpath: Schema.optionalKey(Subpath),
  allowedSubpaths: Schema.optionalKey(Schema.Array(Subpath)),
  banOrmInShells: Schema.optionalKey(Schema.Array(PackageName)),
});

export type DatabasePack = typeof DatabasePack.Type;

export const EffectPack = Schema.Struct({
  pack: Schema.Literal("effect"),
  hosts: Schema.optionalKey(Schema.Array(PackageName)),
  banVendorTransport: Schema.optionalKey(Schema.Boolean),
  deterministicKinds: Schema.optionalKey(Schema.Array(StarshipKind)),
});

export type EffectPack = typeof EffectPack.Type;

export const EnvModule = Schema.Struct({
  source: Schema.NonEmptyString,
  imports: Schema.NonEmptyArray(Schema.NonEmptyString),
});

export const AmbientEnvPack = Schema.Struct({
  pack: Schema.Literal("ambientEnv"),
  envModules: Schema.optionalKey(Schema.Array(EnvModule)),
  allow: Schema.optionalKey(Schema.Array(RuleSelector)),
  allowPaths: Schema.optionalKey(Schema.Array(RelativePath)),
});

export type AmbientEnvPack = typeof AmbientEnvPack.Type;

export const OracleStrictRule = Schema.Struct({
  kind: Schema.optionalKey(Schema.NonEmptyArray(StarshipKind)),
  packages: Schema.optionalKey(Schema.NonEmptyArray(PackageName)),
  exclude: Schema.optionalKey(Schema.NonEmptyArray(RelativePath)),
});

export type OracleStrictRule = typeof OracleStrictRule.Type;

const LineLimit = Schema.Int.check(Schema.isGreaterThan(0));

export const OracleLock = Schema.Struct({
  file: Schema.optionalKey(RelativePath),
  exclude: Schema.optionalKey(Schema.NonEmptyArray(Schema.NonEmptyString)),
});

export type OracleLock = typeof OracleLock.Type;

export const DEFAULT_MAX_STATEMENT_CHARS = 750;

export const OraclePack = Schema.Struct({
  pack: Schema.Literal("oracle"),
  testHarnesses: Schema.optionalKey(Schema.Array(PackageName)),
  contractBoundaries: Schema.optionalKey(Schema.Array(ModulePattern)),
  allowEmbeddedSqlite: Schema.optionalKey(Schema.Array(PackageName)),
  strict: Schema.optionalKey(Schema.Array(OracleStrictRule)),
  lock: Schema.optionalKey(Schema.Union([Schema.Literal(false), OracleLock])),
  maxStatementChars: Schema.optionalKey(Schema.Union([Schema.Literal(false), LineLimit])),
  banFakeAttribution: Schema.optionalKey(Schema.Boolean),
  maxWords: Schema.optionalKey(LineLimit),
  allowTerms: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
});

export type OraclePack = typeof OraclePack.Type;

export const AdapterBudget = Schema.Struct({
  maxBranches: Schema.optionalKey(LineLimit),
  maxFileBranches: Schema.optionalKey(LineLimit),
});

export type AdapterBudget = typeof AdapterBudget.Type;

export const IoWallsPack = Schema.Struct({
  pack: Schema.Literal("ioWalls"),
  httpPackages: Schema.optionalKey(Schema.Array(PackagePattern)),
  adapters: Schema.optionalKey(AdapterBudget),
});

export type IoWallsPack = typeof IoWallsPack.Type;

export const E2eCoverageExemption = Schema.Struct({
  target: Schema.NonEmptyString,
  why: Schema.NonEmptyString,
});

export type E2eCoverageExemption = typeof E2eCoverageExemption.Type;

export const E2eCoverageConfig = Schema.Struct({
  api: Schema.optionalKey(Schema.Struct({ package: PackageName })),
  routes: Schema.optionalKey(
    Schema.Struct({ package: PackageName, dir: Schema.optionalKey(RelativePath) }),
  ),
  unions: Schema.optionalKey(
    Schema.Array(Schema.Struct({ package: PackageName, export: Schema.NonEmptyString })),
  ),
  exempt: Schema.optionalKey(Schema.Array(E2eCoverageExemption)),
});

export type E2eCoverageConfig = typeof E2eCoverageConfig.Type;

export const E2eEnabledPack = Schema.Struct({
  pack: Schema.Literal("e2e"),
  workspaces: Schema.NonEmptyArray(PackageName),
  allowImports: Schema.optionalKey(Schema.Array(ModulePattern)),
  coverage: Schema.optionalKey(Schema.Union([Schema.Literal(false), E2eCoverageConfig])),
});

export type E2eEnabledPack = typeof E2eEnabledPack.Type;

export const E2eDisabledPack = Schema.Struct({
  pack: Schema.Literal("e2e"),
  disabled: Schema.Literal(true),
  why: Schema.NonEmptyString,
});

export type E2eDisabledPack = typeof E2eDisabledPack.Type;

export const E2ePack = Schema.Union([E2eEnabledPack, E2eDisabledPack]);

export type E2ePack = typeof E2ePack.Type;

export const SunsetsPack = Schema.Struct({
  pack: Schema.Literal("sunsets"),
  file: Schema.optionalKey(RelativePath),
});

export type SunsetsPack = typeof SunsetsPack.Type;

export const PapercutsPack = Schema.Struct({
  pack: Schema.Literal("papercuts"),
  file: Schema.optionalKey(RelativePath),
});

export type PapercutsPack = typeof PapercutsPack.Type;

export const ContextPack = Schema.Struct({
  pack: Schema.Literal("context"),
  agentsMaxLines: Schema.optionalKey(LineLimit),
  contextMapMaxLines: Schema.optionalKey(LineLimit),
  domainContextMaxLines: Schema.optionalKey(LineLimit),
});

export type ContextPack = typeof ContextPack.Type;

export const FileBudget = Schema.Struct({
  max: LineLimit,
  paths: Schema.NonEmptyArray(RelativePath),
});

export type FileBudget = typeof FileBudget.Type;

export const FileSizePack = Schema.Struct({
  pack: Schema.Literal("fileSize"),
  budgets: Schema.optionalKey(Schema.NonEmptyArray(FileBudget)),
});

export type FileSizePack = typeof FileSizePack.Type;

export const ThinShellBudget = Schema.Struct({
  maxComplexity: LineLimit,
  paths: Schema.NonEmptyArray(RelativePath),
});

export type ThinShellBudget = typeof ThinShellBudget.Type;

export const ThinShellPack = Schema.Struct({
  pack: Schema.Literal("thinShell"),
  serviceMaxComplexity: Schema.optionalKey(LineLimit),
  uiMaxComplexity: Schema.optionalKey(LineLimit),
  maxDepth: Schema.optionalKey(LineLimit),
  maxLinesPerFunction: Schema.optionalKey(LineLimit),
  maxLinesPerJsxFunction: Schema.optionalKey(LineLimit),
  budgets: Schema.optionalKey(Schema.NonEmptyArray(ThinShellBudget)),
  checkUiBrowserPureModules: Schema.optionalKey(Schema.Boolean),
  browserPackages: Schema.optionalKey(Schema.Array(PackagePattern)),
});

export type ThinShellPack = typeof ThinShellPack.Type;

export const CustomRulesPack = Schema.Struct({
  pack: Schema.Literal("rules"),
  rules: Schema.NonEmptyArray(CustomRule),
});

export type CustomRulesPack = typeof CustomRulesPack.Type;

export const OxlintOverrideConfig = Schema.Struct({
  files: Schema.Array(RelativePath),
  rules: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  plugins: Schema.optionalKey(Schema.Array(Schema.String)),
  env: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)),
});

export type OxlintOverrideConfig = typeof OxlintOverrideConfig.Type;

export const OxlintPack = Schema.Struct({
  pack: Schema.Literal("oxlint"),
  ignorePatterns: Schema.optionalKey(Schema.Array(RelativePath)),
  rules: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  overrides: Schema.optionalKey(Schema.Array(OxlintOverrideConfig)),
});

export type OxlintPack = typeof OxlintPack.Type;

export const ExternalImportBanConfig = Schema.Struct({
  packages: Schema.NonEmptyArray(PackagePattern),
  from: RuleSelector,
  why: Schema.NonEmptyString,
  allowTests: Schema.optionalKey(Schema.Boolean),
});

export type ExternalImportBanConfig = typeof ExternalImportBanConfig.Type;

export const FrameworkException = Schema.Struct({
  packages: Schema.NonEmptyArray(PackagePattern),
  from: RuleSelector,
  why: Schema.NonEmptyString,
});

export type FrameworkException = typeof FrameworkException.Type;

export const ExternalImportsPack = Schema.Struct({
  pack: Schema.Literal("externalImports"),
  bans: Schema.Array(ExternalImportBanConfig),
  allowFrameworks: Schema.optionalKey(Schema.NonEmptyArray(FrameworkException)),
});

export type ExternalImportsPack = typeof ExternalImportsPack.Type;

export const RelaxableFlag = Schema.Literals([
  "noUncheckedIndexedAccess",
  "exactOptionalPropertyTypes",
  "verbatimModuleSyntax",
  "isolatedModules",
  "noImplicitOverride",
  "noFallthroughCasesInSwitch",
]);

export type RelaxableFlag = typeof RelaxableFlag.Type;

export const BoundariesPack = Schema.Struct({ pack: Schema.Literal("boundaries") });

export type BoundariesPack = typeof BoundariesPack.Type;

export const TsconfigPack = Schema.Struct({
  pack: Schema.Literal("tsconfig"),
  relax: Schema.optionalKey(Schema.Array(RelaxableFlag)),
  exclude: Schema.optionalKey(Schema.Array(RelativePath)),
});

export type TsconfigPack = typeof TsconfigPack.Type;

export const LintBugsPack = Schema.Struct({
  pack: Schema.Literal("lintBugs"),
  typeAware: Schema.optionalKey(Schema.Boolean),
});

export type LintBugsPack = typeof LintBugsPack.Type;

export const LintStylePack = Schema.Struct({ pack: Schema.Literal("lintStyle") });

export type LintStylePack = typeof LintStylePack.Type;

export const DeadCodePack = Schema.Struct({
  pack: Schema.Literal("deadCode"),
  entry: Schema.optionalKey(Schema.Array(RelativePath)),
  ignore: Schema.optionalKey(Schema.Array(RelativePath)),
  exports: Schema.optionalKey(Schema.Boolean),
  types: Schema.optionalKey(Schema.Boolean),
  packageExports: Schema.optionalKey(Schema.Literals(["public", "internal"])),
});

export type DeadCodePack = typeof DeadCodePack.Type;

export const TestingPack = Schema.Struct({
  pack: Schema.Literal("testing"),
  testBlocks: Schema.optionalKey(Schema.Array(Schema.NonEmptyString)),
});

export type TestingPack = typeof TestingPack.Type;

export const ProsePack = Schema.Struct({
  pack: Schema.Literal("prose"),
  exclude: Schema.optionalKey(Schema.Array(RelativePath)),
  comments: Schema.optionalKey(Schema.Boolean),
});

export type ProsePack = typeof ProsePack.Type;

export const Pack = Schema.Union([
  CorePack,
  BoundariesPack,
  TsconfigPack,
  LintBugsPack,
  LintStylePack,
  DeadCodePack,
  TestingPack,
  ProsePack,
  DatabasePack,
  EffectPack,
  AmbientEnvPack,
  OraclePack,
  SunsetsPack,
  PapercutsPack,
  ContextPack,
  FileSizePack,
  ThinShellPack,
  CustomRulesPack,
  OxlintPack,
  ExternalImportsPack,
  IoWallsPack,
  E2ePack,
]);

export type Pack = typeof Pack.Type;
