import { Schema } from "effect";

export const StarshipKind = Schema.Literals([
  "app",
  "domain",
  "vendor",
  "platform",
  "shared",
  "tooling",
]);

export type StarshipKind = typeof StarshipKind.Type;

export const ISOLATED_KINDS: ReadonlyArray<StarshipKind> = ["domain", "vendor"];

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

const SLUG = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/;

const RELATIVE_PATH = /^(?![/\\])(?![A-Za-z]:)(?!(?:.*[/\\])?\.\.(?:[/\\]|$))[^\0]+$/;

const SUBPATH = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*$/;

const SUBPATH_PREFIX = /^(?:[a-z0-9][a-z0-9._-]*\/)+$/;

const CUSTOM_RULE_ID = /^(?!starship\/)[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/;

export const PackageName = Schema.String.check(Schema.isPattern(PACKAGE_NAME));

export const DbSliceName = Schema.String.check(Schema.isPattern(SLUG));

export const ZoneName = Schema.String.check(Schema.isPattern(SLUG));

export const RelativePath = Schema.String.check(Schema.isPattern(RELATIVE_PATH));

export const Subpath = Schema.String.check(Schema.isPattern(SUBPATH));

export const SubpathPrefix = Schema.String.check(Schema.isPattern(SUBPATH_PREFIX));

export const ZoneRule = Schema.Struct({
  name: ZoneName,
  paths: Schema.NonEmptyArray(RelativePath),
  allowZones: Schema.optionalKey(Schema.Array(ZoneName)),
  denyZones: Schema.optionalKey(Schema.Array(ZoneName)),
  allowExternal: Schema.optionalKey(Schema.Boolean),
});

export type ZoneRule = typeof ZoneRule.Type;

export const UiWorkspaceConfig = Schema.Struct({
  serverPaths: Schema.NonEmptyArray(RelativePath),
  allowServer: Schema.Array(PackageName),
});

export type UiWorkspaceConfig = typeof UiWorkspaceConfig.Type;

export const WorkspaceDecl = Schema.Struct({
  kind: StarshipKind,
  db: Schema.optionalKey(DbSliceName),
  ui: Schema.optionalKey(UiWorkspaceConfig),
  zones: Schema.optionalKey(Schema.Array(ZoneRule)),
  allowedPaths: Schema.optionalKey(Schema.NonEmptyArray(RelativePath)),
});

export type WorkspaceDecl = typeof WorkspaceDecl.Type;

export const WorkspacesConfig = Schema.Struct({
  packages: Schema.Record(PackageName, WorkspaceDecl),
  globs: Schema.optionalKey(Schema.Record(RelativePath, WorkspaceDecl)),
});

export type WorkspacesConfig = typeof WorkspacesConfig.Type;

export const KindSelector = Schema.Struct({ kind: Schema.NonEmptyArray(StarshipKind) });

export const RuleSelector = Schema.Union([PackageName, KindSelector]);

export type RuleSelector = typeof RuleSelector.Type;

export const FixSafety = Schema.Literals(["safe", "care", "person"]);

export type FixSafety = typeof FixSafety.Type;

export const FixWay = Schema.Struct({ safety: FixSafety, text: Schema.NonEmptyString });

export type FixWay = typeof FixWay.Type;

export const RuleExample = Schema.Struct({
  finding: Schema.NonEmptyString,
  fixed: Schema.NonEmptyString,
});

export type RuleExample = typeof RuleExample.Type;

export type RuleMeta = {
  readonly id: string;
  readonly why: string;
  readonly ways: readonly [FixWay, ...Array<FixWay>];
  readonly example?: RuleExample;
};

export const CustomRule = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(CUSTOM_RULE_ID)),
  from: RuleSelector,
  deny: RuleSelector,
  why: Schema.NonEmptyString,
  ways: Schema.NonEmptyArray(FixWay),
  example: Schema.optionalKey(RuleExample),
  allowTests: Schema.optionalKey(Schema.Boolean),
});

export type CustomRule = typeof CustomRule.Type;

export const CorePack = Schema.Struct({ pack: Schema.Literal("core") });

export type CorePack = typeof CorePack.Type;

export const DatabasePack = Schema.Struct({
  pack: Schema.Literal("database"),
  package: PackageName,
  schemaPrefix: Schema.optionalKey(SubpathPrefix),
  runtimeSubpath: Schema.optionalKey(Subpath),
  allowedSubpaths: Schema.optionalKey(Schema.Array(Subpath)),
  banOrmInApps: Schema.optionalKey(Schema.Array(PackageName)),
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

export const OraclePack = Schema.Struct({
  pack: Schema.Literal("oracle"),
  testHarnesses: Schema.optionalKey(Schema.Array(PackageName)),
  strict: Schema.optionalKey(Schema.Array(OracleStrictRule)),
  lock: Schema.optionalKey(OracleLock),
  maxStatementChars: Schema.optionalKey(LineLimit),
  banFakeAttribution: Schema.optionalKey(Schema.Boolean),
});

export type OraclePack = typeof OraclePack.Type;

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
  budgets: Schema.NonEmptyArray(FileBudget),
});

export type FileSizePack = typeof FileSizePack.Type;

export const ThinShellBudget = Schema.Struct({
  maxBranches: LineLimit,
  paths: Schema.NonEmptyArray(RelativePath),
});

export type ThinShellBudget = typeof ThinShellBudget.Type;

export const ThinShellPack = Schema.Struct({
  pack: Schema.Literal("thinShell"),
  budgets: Schema.NonEmptyArray(ThinShellBudget),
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
  packages: Schema.Array(Schema.String),
  from: RuleSelector,
  why: Schema.String,
  allowTests: Schema.optionalKey(Schema.Boolean),
});

export type ExternalImportBanConfig = typeof ExternalImportBanConfig.Type;

export const ExternalImportsPack = Schema.Struct({
  pack: Schema.Literal("externalImports"),
  bans: Schema.Array(ExternalImportBanConfig),
});

export type ExternalImportsPack = typeof ExternalImportsPack.Type;

export const Pack = Schema.Union([
  CorePack,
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
]);

export type Pack = typeof Pack.Type;

export const CompiledWorkspace = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  kind: StarshipKind,
  db: Schema.optionalKey(DbSliceName),
  ui: Schema.optionalKey(UiWorkspaceConfig),
  zones: Schema.optionalKey(Schema.Array(ZoneRule)),
  allowedPaths: Schema.optionalKey(Schema.NonEmptyArray(RelativePath)),
});

export type CompiledWorkspace = typeof CompiledWorkspace.Type;

export const UnresolvedWorkspace = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  globs: Schema.Array(Schema.String),
});

export type UnresolvedWorkspace = typeof UnresolvedWorkspace.Type;

export const CompiledDatabase = Schema.Struct({
  package: Schema.String,
  schemaPrefix: Schema.String,
  runtimeSubpath: Schema.String,
  allowedSubpaths: Schema.Array(Schema.String),
  exports: Schema.optionalKey(Schema.Array(Schema.String)),
});

export type CompiledDatabase = typeof CompiledDatabase.Type;

export const CompiledPolicy = Schema.Struct({
  workspaces: Schema.Array(CompiledWorkspace),
  unresolved: Schema.Array(UnresolvedWorkspace),
  stalePackages: Schema.Array(Schema.String),
  unusedGlobs: Schema.Array(Schema.String),
  database: Schema.optionalKey(CompiledDatabase),
  ormPackages: Schema.Array(Schema.String),
  hosts: Schema.Array(Schema.String),
  rules: Schema.Array(CustomRule),
});

export type CompiledPolicy = typeof CompiledPolicy.Type;

const StarshipConfigShape = Schema.Struct({
  workspaces: WorkspacesConfig,
  packs: Schema.Array(Pack),
});

function zoneProblems(key: string, zones: ReadonlyArray<ZoneRule>): ReadonlyArray<string> {
  const names = zones.map((zone) => zone.name);
  return zones.flatMap((zone, index) => [
    ...(names.indexOf(zone.name) === index
      ? []
      : [`"${key}": zone "${zone.name}" is declared more than once`]),
    ...[...(zone.allowZones ?? []), ...(zone.denyZones ?? [])].flatMap((name) =>
      names.includes(name) ? [] : [`"${key}": zone "${zone.name}" names undeclared zone "${name}"`],
    ),
  ]);
}

function declarationProblems(key: string, decl: WorkspaceDecl): ReadonlyArray<string> {
  return [
    ...(decl.db === undefined || ISOLATED_KINDS.includes(decl.kind)
      ? []
      : [`"${key}": "db" is allowed only on kind "domain" or "vendor", not "${decl.kind}"`]),
    ...(decl.ui === undefined || decl.kind === "app"
      ? []
      : [`"${key}": "ui" is allowed only on kind "app", not "${decl.kind}"`]),
    ...zoneProblems(key, decl.zones ?? []),
  ];
}

function configProblems(config: typeof StarshipConfigShape.Type): ReadonlyArray<string> {
  const tags = config.packs.map((pack) => pack.pack);
  const declarations = [
    ...Object.entries(config.workspaces.packages),
    ...Object.entries(config.workspaces.globs ?? {}),
  ];
  const ruleIds = config.packs.flatMap((pack) =>
    pack.pack === "rules" ? pack.rules.map((rule) => rule.id) : [],
  );
  const strictRules = config.packs.flatMap((pack) =>
    pack.pack === "oracle" ? (pack.strict ?? []) : [],
  );
  return [
    ...declarations.flatMap(([key, decl]) => declarationProblems(key, decl)),
    ...(tags.includes("core") ? [] : ["packs must include Starship.core()"]),
    ...tags.flatMap((tag, index) =>
      tags.indexOf(tag) === index ? [] : [`pack "${tag}" appears more than once`],
    ),
    ...(tags.includes("database") || declarations.every(([, decl]) => decl.db === undefined)
      ? []
      : ['a workspace declares "db", so packs must include Starship.database()']),
    ...ruleIds.flatMap((id, index) =>
      ruleIds.indexOf(id) === index ? [] : [`rule "${id}" is declared more than once`],
    ),
    ...strictRules.flatMap((rule, index) =>
      rule.kind === undefined && rule.packages === undefined
        ? [`Starship.oracle strict rule ${index} selects no package: give it "kind" or "packages"`]
        : [],
    ),
  ];
}

export const StarshipConfig = StarshipConfigShape.check(Schema.makeFilter(configProblems));

export type StarshipConfig = typeof StarshipConfig.Type;

export type StarshipConfigInput = typeof StarshipConfig.Encoded;

export const Starship = {
  define: (input: StarshipConfigInput): StarshipConfig =>
    Schema.decodeSync(StarshipConfig, { onExcessProperty: "error" })(input),
  core: (): CorePack => ({ pack: "core" }),
  database: (options: Omit<DatabasePack, "pack">): DatabasePack => ({
    pack: "database",
    ...options,
  }),
  effect: (options: Omit<EffectPack, "pack"> = {}): EffectPack => ({ pack: "effect", ...options }),
  ambientEnv: (options: Omit<AmbientEnvPack, "pack"> = {}): AmbientEnvPack => ({
    pack: "ambientEnv",
    ...options,
  }),
  oracle: (options: Omit<OraclePack, "pack"> = {}): OraclePack => ({ pack: "oracle", ...options }),
  sunsets: (options: Omit<SunsetsPack, "pack"> = {}): SunsetsPack => ({
    pack: "sunsets",
    ...options,
  }),
  papercuts: (options: Omit<PapercutsPack, "pack"> = {}): PapercutsPack => ({
    pack: "papercuts",
    ...options,
  }),
  context: (options: Omit<ContextPack, "pack"> = {}): ContextPack => ({
    pack: "context",
    ...options,
  }),
  fileSize: (options: Omit<FileSizePack, "pack">): FileSizePack => ({
    pack: "fileSize",
    ...options,
  }),
  thinShell: (options: Omit<ThinShellPack, "pack">): ThinShellPack => ({
    pack: "thinShell",
    ...options,
  }),
  rules: (rules: CustomRulesPack["rules"]): CustomRulesPack => ({ pack: "rules", rules }),
  oxlint: (options: Omit<OxlintPack, "pack"> = {}): OxlintPack => ({
    pack: "oxlint",
    ...options,
  }),
  externalImports: (bans: ExternalImportsPack["bans"]): ExternalImportsPack => ({
    pack: "externalImports",
    bans,
  }),
};
