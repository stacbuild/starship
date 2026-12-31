import { Schema } from "effect";
import { PackagePattern } from "./patterns.ts";

export const StarshipKind = Schema.Literals([
  "service",
  "ui",
  "domain",
  "vendor",
  "platform",
  "shared",
  "tooling",
]);

export type StarshipKind = typeof StarshipKind.Type;

export const ISOLATED_KINDS: ReadonlyArray<StarshipKind> = ["domain", "vendor"];

export const SHELL_KINDS: ReadonlyArray<StarshipKind> = ["service", "ui"];

export const STRICT_KINDS: ReadonlyArray<StarshipKind> = ["shared", "domain", "vendor"];

export const RuntimeTarget = Schema.Literals(["node", "workerd", "browser", "hermes"]);

export type RuntimeTarget = typeof RuntimeTarget.Type;

export const TARGETED_KINDS: ReadonlyArray<StarshipKind> = ["shared", "ui"];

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
  allowZones: ZoneName.pipe(Schema.Array, Schema.optionalKey),
  denyZones: ZoneName.pipe(Schema.Array, Schema.optionalKey),
  allowExternal: Schema.optionalKey(Schema.Boolean),
});

export type ZoneRule = typeof ZoneRule.Type;

export const UiServerConfig = Schema.Struct({
  serverPaths: Schema.NonEmptyArray(RelativePath),
  allowServer: Schema.Array(PackageName),
});

export type UiServerConfig = typeof UiServerConfig.Type;

export const UiLibraryConfig = Schema.Struct({ library: Schema.Literal(true) });

export type UiLibraryConfig = typeof UiLibraryConfig.Type;

export const UiWorkspaceConfig = Schema.Union([UiServerConfig, UiLibraryConfig]);

export type UiWorkspaceConfig = typeof UiWorkspaceConfig.Type;

export const PlatformWorkspaceConfig = Schema.Struct({
  serviceOnly: Schema.optionalKey(Schema.Boolean),
});

export type PlatformWorkspaceConfig = typeof PlatformWorkspaceConfig.Type;

export const VendorWorkspaceConfig = Schema.Struct({
  parsers: Schema.optionalKey(Schema.Boolean),
  drivers: Schema.optionalKey(Schema.Boolean),
});

export type VendorWorkspaceConfig = typeof VendorWorkspaceConfig.Type;

export const DomainWorkspaceConfig = Schema.Struct({
  reads: Schema.optionalKey(Schema.Boolean),
});

export type DomainWorkspaceConfig = typeof DomainWorkspaceConfig.Type;

export const SharedWorkspaceConfig = Schema.Struct({
  schemas: Schema.optionalKey(Schema.Boolean),
});

export type SharedWorkspaceConfig = typeof SharedWorkspaceConfig.Type;

export const WorkspaceDecl = Schema.Struct({
  kind: StarshipKind,
  db: Schema.optionalKey(DbSliceName),
  ui: Schema.optionalKey(UiWorkspaceConfig),
  platform: Schema.optionalKey(PlatformWorkspaceConfig),
  vendor: Schema.optionalKey(VendorWorkspaceConfig),
  domain: Schema.optionalKey(DomainWorkspaceConfig),
  shared: Schema.optionalKey(SharedWorkspaceConfig),
  wire: Schema.optionalKey(Schema.Boolean),
  targets: RuntimeTarget.pipe(Schema.NonEmptyArray, Schema.optionalKey),
  zones: ZoneRule.pipe(Schema.Array, Schema.optionalKey),
  allowedPaths: RelativePath.pipe(Schema.NonEmptyArray, Schema.optionalKey),
  featuresFrom: Schema.optionalKey(PackageName),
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

export const DenySelector = Schema.Union([PackagePattern, KindSelector]);

export type DenySelector = typeof DenySelector.Type;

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
  deny: Schema.Union([DenySelector, Schema.NonEmptyArray(DenySelector)]),
  why: Schema.NonEmptyString,
  ways: Schema.NonEmptyArray(FixWay),
  example: Schema.optionalKey(RuleExample),
  allowTests: Schema.optionalKey(Schema.Boolean),
});

export type CustomRule = typeof CustomRule.Type;

export const CompiledWorkspace = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  ...WorkspaceDecl.fields,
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
  exports: Schema.String.pipe(Schema.Array, Schema.optionalKey),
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
