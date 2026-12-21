import { Schema } from "effect";
import { Pack } from "./packs.ts";
import type {
  AmbientEnvPack,
  BoundariesPack,
  ContextPack,
  CorePack,
  CustomRulesPack,
  DatabasePack,
  DeadCodePack,
  EffectPack,
  ExternalImportsPack,
  FileSizePack,
  LintBugsPack,
  LintStylePack,
  OraclePack,
  OxlintPack,
  PapercutsPack,
  ProsePack,
  SunsetsPack,
  TestingPack,
  ThinShellPack,
  TsconfigPack,
} from "./packs.ts";
import { ISOLATED_KINDS, WorkspacesConfig } from "./schema.ts";
import type { WorkspaceDecl, ZoneRule } from "./schema.ts";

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
    ...(tags.includes("core") || tags.includes("boundaries")
      ? []
      : ["packs must include Starship.core() (every layer) or Starship.boundaries() (Layer 1)"]),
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
  boundaries: (): BoundariesPack => ({ pack: "boundaries" }),
  tsconfig: (options: Omit<TsconfigPack, "pack"> = {}): TsconfigPack => ({
    pack: "tsconfig",
    ...options,
  }),
  lintBugs: (options: Omit<LintBugsPack, "pack"> = {}): LintBugsPack => ({
    pack: "lintBugs",
    ...options,
  }),
  lintStyle: (): LintStylePack => ({ pack: "lintStyle" }),
  deadCode: (options: Omit<DeadCodePack, "pack"> = {}): DeadCodePack => ({
    pack: "deadCode",
    ...options,
  }),
  testing: (options: Omit<TestingPack, "pack"> = {}): TestingPack => ({
    pack: "testing",
    ...options,
  }),
  prose: (options: Omit<ProsePack, "pack"> = {}): ProsePack => ({ pack: "prose", ...options }),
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
