import { Array, Predicate, Record, Result, Schema } from "effect";
import { Pack } from "./packs.ts";
import type {
  AmbientEnvPack,
  BoundariesPack,
  ContextPack,
  CorePack,
  CustomRulesPack,
  DatabasePack,
  DeadCodePack,
  E2eDisabledPack,
  E2eEnabledPack,
  E2ePack,
  EffectPack,
  ExternalImportsPack,
  FileSizePack,
  IoWallsPack,
  LintBugsPack,
  LintStylePack,
  OraclePack,
  OracleStrictRule,
  OxlintPack,
  PapercutsPack,
  ProsePack,
  SunsetsPack,
  TestingPack,
  ThinShellPack,
  TsconfigPack,
} from "./packs.ts";
import {
  ISOLATED_KINDS,
  SHELL_KINDS,
  STRICT_KINDS,
  TARGETED_KINDS,
  WorkspacesConfig,
} from "./schema.ts";
import type { StarshipKind, WorkspaceDecl, ZoneRule } from "./schema.ts";

const StarshipConfigShape = Schema.Struct({
  workspaces: WorkspacesConfig,
  packs: Schema.Array(Pack),
});

function zoneProblems(key: string, zones: ReadonlyArray<ZoneRule>): ReadonlyArray<string> {
  const names = Array.map(zones, (zone) => zone.name);
  return Array.flatMap(zones, (zone, index) => [
    ...(names.indexOf(zone.name) === index
      ? []
      : [`"${key}": zone "${zone.name}" is declared more than once`]),
    ...Array.flatMap([...(zone.allowZones ?? []), ...(zone.denyZones ?? [])], (name) =>
      names.includes(name) ? [] : [`"${key}": zone "${zone.name}" names undeclared zone "${name}"`],
    ),
  ]);
}

function declarationProblems(key: string, decl: WorkspaceDecl): ReadonlyArray<string> {
  return [
    ...(decl.db === undefined || ISOLATED_KINDS.includes(decl.kind)
      ? []
      : [`"${key}": "db" is allowed only on kind "domain" or "vendor", not "${decl.kind}"`]),
    ...(decl.ui === undefined || decl.kind === "ui"
      ? []
      : [`"${key}": "ui" is allowed only on kind "ui", not "${decl.kind}"`]),
    ...(decl.platform === undefined || decl.kind === "platform"
      ? []
      : [`"${key}": "platform" is allowed only on kind "platform", not "${decl.kind}"`]),
    ...(decl.vendor === undefined || decl.kind === "vendor"
      ? []
      : [`"${key}": "vendor" is allowed only on kind "vendor", not "${decl.kind}"`]),
    ...(decl.domain === undefined || decl.kind === "domain"
      ? []
      : [`"${key}": "domain" is allowed only on kind "domain", not "${decl.kind}"`]),
    ...(decl.shared === undefined || decl.kind === "shared"
      ? []
      : [`"${key}": "shared" is allowed only on kind "shared", not "${decl.kind}"`]),
    ...(decl.wire === undefined || decl.kind === "shared"
      ? []
      : [`"${key}": "wire" is allowed only on kind "shared", not "${decl.kind}"`]),
    ...(decl.targets === undefined || TARGETED_KINDS.includes(decl.kind)
      ? []
      : [`"${key}": "targets" is allowed only on kind "shared" or "ui", not "${decl.kind}"`]),
    ...zoneProblems(key, decl.zones ?? []),
  ];
}

const STRICT_KIND_HINT =
  "shared, domain, and vendor packages are always strict-owned; stage a temporary exclusion with a sunsets.yaml waiveOwnership entry";

const SHELL_KIND_HINT =
  "service and ui packages hold no oracle tests; move pure logic into a domain, vendor, platform, or shared package";

function strictKindHint(kind: StarshipKind | undefined): string | undefined {
  return kind === undefined
    ? undefined
    : STRICT_KINDS.includes(kind)
      ? STRICT_KIND_HINT
      : SHELL_KINDS.includes(kind)
        ? SHELL_KIND_HINT
        : undefined;
}

type Declared = ReadonlyMap<string, WorkspaceDecl>;

function strictRuleProblems(
  rule: OracleStrictRule,
  index: number,
  declared: Declared,
): ReadonlyArray<string> {
  const label = `Starship.oracle strict rule ${index}`;
  return [
    ...(rule.kind === undefined && rule.packages === undefined
      ? [`${label} selects no package: give it "kind" or "packages"`]
      : []),
    ...Array.flatMap(rule.kind ?? [], (kind) => {
      const hint = strictKindHint(kind);
      return hint === undefined ? [] : [`${label} selects kind "${kind}": ${hint}`];
    }),
    ...Array.flatMap(rule.packages ?? [], (name) => {
      const kind = declared.get(name)?.kind;
      const hint = strictKindHint(kind);
      return hint === undefined ? [] : [`${label} names ${name}, a ${kind} package: ${hint}`];
    }),
  ];
}

function coveragePackages(coverage: E2eEnabledPack["coverage"]): ReadonlyArray<string> {
  return !Predicate.isObject(coverage)
    ? []
    : [
        ...(coverage.api === undefined ? [] : [coverage.api.package]),
        ...(coverage.routes === undefined ? [] : [coverage.routes.package]),
        ...Array.map(coverage.unions ?? [], (union) => union.package),
      ];
}

function e2eProblems(pack: E2ePack, declared: Declared): ReadonlyArray<string> {
  if ("disabled" in pack) {
    return [];
  }
  return [
    ...Array.flatMap(pack.workspaces, (name) => {
      const kind = declared.get(name)?.kind;
      return kind === undefined
        ? [`Starship.e2e workspace ${name} is not declared in workspaces.packages`]
        : kind === "tooling"
          ? []
          : [
              `Starship.e2e workspace ${name} is kind "${kind}"; an E2E workspace is kind "tooling"`,
            ];
    }),
    ...Array.flatMap(coveragePackages(pack.coverage), (name) =>
      declared.has(name)
        ? []
        : [`Starship.e2e coverage names ${name}, which is not declared in workspaces.packages`],
    ),
  ];
}

function configProblems(config: typeof StarshipConfigShape.Type): ReadonlyArray<string> {
  const tags = Array.map(config.packs, (pack) => pack.pack);
  const declarations = [
    ...Record.toEntries(config.workspaces.packages),
    ...Record.toEntries(config.workspaces.globs ?? {}),
  ];
  const ruleIds = Array.flatMap(config.packs, (pack) =>
    pack.pack === "rules" ? Array.map(pack.rules, (rule) => rule.id) : [],
  );
  const strictRules = Array.flatMap(config.packs, (pack) =>
    pack.pack === "oracle" ? (pack.strict ?? []) : [],
  );
  const declared: Declared = new Map(Record.toEntries(config.workspaces.packages));
  return [
    ...Array.flatMap(declarations, ([key, decl]) => declarationProblems(key, decl)),
    ...(tags.includes("core") || tags.includes("boundaries")
      ? []
      : ["packs must include Starship.core() (every layer) or Starship.boundaries() (Layer 1)"]),
    ...Array.flatMap(tags, (tag, index) =>
      tags.indexOf(tag) === index ? [] : [`pack "${tag}" appears more than once`],
    ),
    ...(tags.includes("database") || Array.every(declarations, ([, decl]) => decl.db === undefined)
      ? []
      : ['a workspace declares "db", so packs must include Starship.database()']),
    ...Array.flatMap(ruleIds, (id, index) =>
      ruleIds.indexOf(id) === index ? [] : [`rule "${id}" is declared more than once`],
    ),
    ...Array.flatMap(strictRules, (rule, index) => strictRuleProblems(rule, index, declared)),
    ...Array.flatMap(config.packs, (pack) =>
      pack.pack === "e2e" ? e2eProblems(pack, declared) : [],
    ),
  ];
}

export const StarshipConfig = StarshipConfigShape.check(Schema.makeFilter(configProblems));

export type StarshipConfig = typeof StarshipConfig.Type;

export type StarshipConfigInput = typeof StarshipConfig.Encoded;

export const Starship = {
  define: (input: StarshipConfigInput): StarshipConfig =>
    Result.getOrThrow(Schema.decodeResult(StarshipConfig, { onExcessProperty: "error" })(input)),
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
  fileSize: (options: Omit<FileSizePack, "pack"> = {}): FileSizePack => ({
    pack: "fileSize",
    ...options,
  }),
  thinShell: (options: Omit<ThinShellPack, "pack"> = {}): ThinShellPack => ({
    pack: "thinShell",
    ...options,
  }),
  rules: (rules: CustomRulesPack["rules"]): CustomRulesPack => ({ pack: "rules", rules }),
  oxlint: (options: Omit<OxlintPack, "pack"> = {}): OxlintPack => ({
    pack: "oxlint",
    ...options,
  }),
  externalImports: (
    bans: ExternalImportsPack["bans"],
    options: Omit<ExternalImportsPack, "pack" | "bans"> = {},
  ): ExternalImportsPack => ({ pack: "externalImports", bans, ...options }),
  ioWalls: (options: Omit<IoWallsPack, "pack"> = {}): IoWallsPack => ({
    pack: "ioWalls",
    ...options,
  }),
  e2e: (options: Omit<E2eEnabledPack, "pack"> | Omit<E2eDisabledPack, "pack">): E2ePack => ({
    pack: "e2e",
    ...options,
  }),
};
