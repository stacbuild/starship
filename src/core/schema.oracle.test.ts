import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import type { OracleLaw } from "@stacbuild/starship/oracle";
import { Array, Option, Record, Schema, String } from "effect";
import type {
  AmbientEnvPack,
  ContextPack,
  CustomRulesPack,
  DatabasePack,
  DeadCodePack,
  E2eDisabledPack,
  E2eEnabledPack,
  EffectPack,
  ExternalImportsPack,
  FileSizePack,
  FrameworkException,
  IoWallsPack,
  LintBugsPack,
  OracleLock,
  OraclePack,
  OxlintPack,
  Pack,
  PapercutsPack,
  ProsePack,
  SunsetsPack,
  TestingPack,
  ThinShellPack,
  TsconfigPack,
} from "./packs.ts";
import type {
  CustomRule,
  DomainWorkspaceConfig,
  PlatformWorkspaceConfig,
  RuleSelector,
  SharedWorkspaceConfig,
  StarshipKind,
  UiWorkspaceConfig,
  VendorWorkspaceConfig,
  WorkspaceDecl,
} from "./schema.ts";
import { Starship } from "./starship.ts";
import type { StarshipConfig, StarshipConfigInput } from "./starship.ts";

const LAW = {
  statement: Array.join(
    [
      "A valid config becomes plain data with every option.",
      "Schema errors:",
      "- Neither core nor boundaries.",
      "- A repeated pack, rule, or zone, or unknown key.",
      "- A slice outside domain and vendor, or lacking its pack.",
      "- A ui, platform, vendor, domain, or shared config on another kind, wire outside shared, or targets outside ui and shared.",
      "- A ui library with server paths or packages.",
      "- A zone naming an undeclared zone.",
      "- A malformed name, path, pattern, target, or term, or an empty needed list.",
      "- A strict rule selecting nothing or anything but platform and tooling.",
      "- A limit, budget, or cap below 1.",
      "- A custom rule taking a starship id or denying nothing.",
      "- An external ban or exception with no package.",
      "- An e2e pack disabled without reason, or with bad workspaces or coverage.",
    ],
    "\n",
  ),
  authority:
    "Starship v2 blueprint, sections 1.1 (one starship.config.ts, db on domain or vendor) and 1.2 (plain-data packs), approved for SV1; Track E F0 brief (zones and allowedPaths on any workspace entry); Wave 1 PR 1 brief (declarative strict ownership with exclude globs on Starship.oracle); Wave 1 PR 2 brief (file-size budgets as a plain-data pack); Wave 1 PR A brief (oracle lock, statement limit, and attribution options on Starship.oracle, and thin-shell budgets as a plain-data pack); Starship M2 blueprint, sections 1.1 (seven pyramid packs, Starship.boundaries() or Starship.core() as the foundation) and 1.3 (package patterns in custom rule deny lists and externalImports bans); Starship M3 blueprint, sections 4 (Starship.e2e workspaces declared and kind tooling, coverage packages), 5 (kind-derived strict ownership, Starship.ioWalls adapter caps), and 6 (contractBoundaries); starship#48, items 2 to 5 (law readability options, service and ui kinds, ui config on kind ui only, no strict rule for service or ui, and zero-argument Starship.thinShell with complexity caps); starship#87, #88, #89, and #92 (disabled e2e opt-out with reason, wire flag on kind shared only, browserPackages on Starship.thinShell, and allowPaths on Starship.ambientEnv); starship#136, #133, and #119 (oracle options that false turns off, default file-size budgets, framework exceptions, and a line cap for JSX functions); starship#121 and #122 (runtime targets node, workerd, browser, and hermes on kinds shared and ui); starship#171 and GLOSSARY.md, UI library (a ui config declares a server boundary or a library, never both); starship#194 and GLOSSARY.md, Service-only platform (a platform config on kind platform only); starship#192 (allowMarkdown and domainGlossaryMaxLines on Starship.context); starship#212 (featuresFrom on any workspace entry and features on Starship.oracle); starship#225 (a vendor config on kind vendor only); starship#228 (drivers in a vendor config); starship#230 (module patterns in httpPackages on Starship.ioWalls); starship#231 (a domain config on kind domain only); starship#232 (a shared config on kind shared only); starship#233 (allowSingleUiConsumer on Starship.deadCode).",
  limits:
    "Generated configs use a fixed vocabulary of package names, package patterns (exact names, scope globs, node:/bun: modules), module patterns with subpaths, paths, and pack options; a malformed name, path, or pattern is a valid one with one wrong character at its start or its end.",
} satisfies OracleLaw;

type PackMode = "absent" | "bare" | "full";

type E2eMode = PackMode | "uncovered" | "disabled";

type IoWallsMode = PackMode | "branches";

type OracleMode = PackMode | "disabled";

type UiPlan = { readonly allowServer: boolean } | { readonly library: true };

type TargetsPlan = "absent" | "mobile" | "every";

type FlagPlan = "absent" | "unset" | "off" | "on";

type VendorPlan = "absent" | "unset" | "off" | "parsers" | "drivers" | "both";

type MemberPlan = {
  readonly kind: StarshipKind;
  readonly db: boolean;
  readonly ui: UiPlan | null;
  readonly platform: FlagPlan;
  readonly vendor: VendorPlan;
  readonly domain: FlagPlan;
  readonly shared: FlagPlan;
  readonly wire: boolean | null;
  readonly targets: TargetsPlan;
  readonly zones: boolean;
  readonly allowedPaths: boolean;
  readonly featuresFrom: boolean;
};

type PackPlan = {
  readonly boundaries: PackMode;
  readonly tsconfig: PackMode;
  readonly lintBugs: PackMode;
  readonly lintStyle: PackMode;
  readonly deadCode: PackMode;
  readonly testing: PackMode;
  readonly prose: PackMode;
  readonly database: PackMode;
  readonly effect: PackMode;
  readonly ambientEnv: PackMode;
  readonly oracle: OracleMode;
  readonly sunsets: PackMode;
  readonly papercuts: PackMode;
  readonly context: PackMode;
  readonly fileSize: PackMode;
  readonly thinShell: PackMode;
  readonly rules: PackMode;
  readonly oxlint: PackMode;
  readonly externalImports: PackMode;
  readonly ioWalls: IoWallsMode;
  readonly e2e: E2eMode;
};

const MALFORMED = [
  "package-name",
  "slice-name",
  "zone-name",
  "path",
  "subpath",
  "subpath-prefix",
  "package-pattern",
  "module-pattern",
  "http-module-pattern",
  "rule-id",
] as const;

const CORRUPTIONS = [
  ...Array.flatMap(
    MALFORMED,
    (part) => [`${part}-with-wrong-start`, `${part}-with-wrong-end`] as const,
  ),
  "missing-foundation",
  "duplicate-pack",
  "db-on-shared",
  "ui-on-domain",
  "ui-on-service",
  "ui-library-on-shared",
  "ui-library-with-server-paths",
  "ui-library-with-allow-server",
  "ui-library-with-server-boundary",
  "ui-library-turned-off",
  "service-only-on-service",
  "service-only-on-domain",
  "service-only-off-on-tooling",
  "service-only-beside-unknown-key",
  "parsers-on-domain",
  "parsers-on-shared",
  "parsers-off-on-service",
  "parsers-beside-unknown-key",
  "drivers-on-domain",
  "drivers-on-shared",
  "drivers-off-on-service",
  "reads-on-shared",
  "reads-on-vendor",
  "reads-off-on-service",
  "reads-beside-unknown-key",
  "schemas-on-domain",
  "schemas-on-vendor",
  "schemas-off-on-service",
  "schemas-beside-unknown-key",
  "wire-on-domain",
  "wire-on-service",
  "targets-on-domain",
  "targets-on-service",
  "targets-empty",
  "target-unknown",
  "db-without-database",
  "duplicate-zone",
  "dangling-allow-zone",
  "dangling-deny-zone",
  "empty-allowed-paths",
  "feature-source-malformed",
  "strict-without-selector",
  "strict-selects-always-strict-kind",
  "strict-names-always-strict-package",
  "strict-selects-service-kind",
  "strict-selects-ui-kind",
  "strict-names-service-package",
  "strict-names-ui-package",
  "strict-kinds-empty",
  "strict-packages-empty",
  "strict-exclude-empty",
  "zone-without-paths",
  "ui-without-server-paths",
  "env-module-without-imports",
  "file-size-without-budgets",
  "thin-shell-without-budgets",
  "rules-empty",
  "deny-kinds-empty",
  "statement-limit-below-one",
  "word-limit-below-one",
  "allowed-term-empty",
  "lock-exclude-empty",
  "file-budget-below-one",
  "file-budget-without-paths",
  "complexity-budget-below-one",
  "complexity-budget-without-paths",
  "service-complexity-below-one",
  "ui-complexity-below-one",
  "max-depth-below-one",
  "max-lines-below-one",
  "max-jsx-lines-below-one",
  "adapter-cap-below-one",
  "e2e-without-workspaces",
  "e2e-disabled-empty-why",
  "e2e-disabled-false",
  "e2e-workspace-undeclared",
  "e2e-workspace-not-tooling",
  "e2e-api-undeclared",
  "e2e-routes-undeclared",
  "e2e-unions-undeclared",
  "excess-key-in-coverage",
  "duplicate-rule",
  "reserved-rule-id",
  "empty-deny",
  "empty-external-packages",
  "empty-framework-exceptions",
  "empty-framework-packages",
  "framework-exception-empty-why",
  "excess-key",
  "excess-key-in-pack",
  "excess-key-in-selector",
] as const;

type Corruption = (typeof CORRUPTIONS)[number];

type ConfigHistory = {
  readonly members: ReadonlyArray<MemberPlan>;
  readonly globs: boolean;
  readonly core: boolean;
  readonly packs: PackPlan;
  readonly corruption: Corruption | null;
};

type Decision =
  | { readonly accepted: true; readonly config: StarshipConfig }
  | { readonly accepted: false; readonly schemaError: boolean };

const targetsArbitrary: fc.Arbitrary<TargetsPlan> = fc.constantFrom("absent", "mobile", "every");

const flagArbitrary: fc.Arbitrary<FlagPlan> = fc.constantFrom("absent", "unset", "off", "on");

const layoutFields = {
  zones: fc.boolean(),
  allowedPaths: fc.boolean(),
  featuresFrom: fc.boolean(),
};

const memberArbitrary: fc.Arbitrary<MemberPlan> = fc.oneof(
  fc.record({
    kind: fc.constant("ui"),
    db: fc.constant(false),
    ui: fc.option(
      fc.oneof(
        fc.record({ allowServer: fc.boolean() }),
        fc.record({ library: fc.constant<true>(true) }),
      ),
      { nil: null },
    ),
    platform: fc.constant("absent"),
    vendor: fc.constant("absent"),
    domain: fc.constant("absent"),
    shared: fc.constant("absent"),
    wire: fc.constant(null),
    targets: targetsArbitrary,
    ...layoutFields,
  }),
  fc.record({
    kind: fc.constant("domain"),
    db: fc.boolean(),
    ui: fc.constant(null),
    platform: fc.constant("absent"),
    vendor: fc.constant("absent"),
    domain: flagArbitrary,
    shared: fc.constant("absent"),
    wire: fc.constant(null),
    targets: fc.constant("absent"),
    ...layoutFields,
  }),
  fc.record({
    kind: fc.constant("vendor"),
    db: fc.boolean(),
    ui: fc.constant(null),
    platform: fc.constant("absent"),
    vendor: fc.constantFrom("absent", "unset", "off", "parsers", "drivers", "both"),
    domain: fc.constant("absent"),
    shared: fc.constant("absent"),
    wire: fc.constant(null),
    targets: fc.constant("absent"),
    ...layoutFields,
  }),
  fc.record({
    kind: fc.constant("shared"),
    db: fc.constant(false),
    ui: fc.constant(null),
    platform: fc.constant("absent"),
    vendor: fc.constant("absent"),
    domain: fc.constant("absent"),
    shared: flagArbitrary,
    wire: fc.option(fc.boolean(), { nil: null }),
    targets: targetsArbitrary,
    ...layoutFields,
  }),
  fc.record({
    kind: fc.constant("platform"),
    db: fc.constant(false),
    ui: fc.constant(null),
    platform: flagArbitrary,
    vendor: fc.constant("absent"),
    domain: fc.constant("absent"),
    shared: fc.constant("absent"),
    wire: fc.constant(null),
    targets: fc.constant("absent"),
    ...layoutFields,
  }),
  fc.record({
    kind: fc.constantFrom("service", "tooling"),
    db: fc.constant(false),
    ui: fc.constant(null),
    platform: fc.constant("absent"),
    vendor: fc.constant("absent"),
    domain: fc.constant("absent"),
    shared: fc.constant("absent"),
    wire: fc.constant(null),
    targets: fc.constant("absent"),
    ...layoutFields,
  }),
);

const modeArbitrary: fc.Arbitrary<PackMode> = fc.constantFrom("absent", "bare", "full");

const historyArbitrary: fc.Arbitrary<ConfigHistory> = fc.record({
  members: fc.array(memberArbitrary, { minLength: 1, maxLength: 17 }),
  globs: fc.boolean(),
  core: fc.boolean(),
  packs: fc.record({
    boundaries: fc.constantFrom("absent", "full"),
    tsconfig: modeArbitrary,
    lintBugs: modeArbitrary,
    lintStyle: fc.constantFrom("absent", "full"),
    deadCode: modeArbitrary,
    testing: modeArbitrary,
    prose: modeArbitrary,
    database: modeArbitrary,
    effect: modeArbitrary,
    ambientEnv: modeArbitrary,
    oracle: fc.constantFrom("absent", "bare", "disabled", "full"),
    sunsets: modeArbitrary,
    papercuts: modeArbitrary,
    context: modeArbitrary,
    fileSize: modeArbitrary,
    thinShell: modeArbitrary,
    rules: fc.constantFrom("absent", "full"),
    oxlint: modeArbitrary,
    externalImports: modeArbitrary,
    ioWalls: fc.constantFrom("absent", "bare", "branches", "full"),
    e2e: fc.constantFrom("absent", "bare", "uncovered", "disabled", "full"),
  }),
  corruption: fc.oneof(
    { weight: 3, arbitrary: fc.constant(null) },
    { weight: 2, arbitrary: fc.constantFrom(...CORRUPTIONS) },
  ),
});

const memberName = (index: number): string => `@acme/m${index}`;

const VAULT = "@acme/vault";

const E2E_WORKSPACE = "@acme/e2e";

const GHOST = "@acme/ghost";

const boundariesMode = (history: ConfigHistory): PackMode =>
  history.core ? history.packs.boundaries : "full";

const databaseMode = (history: ConfigHistory): PackMode =>
  history.packs.database === "absent" && Array.some(history.members, (member) => member.db)
    ? "bare"
    : history.packs.database;

const WAYS: CustomRule["ways"] = [
  { safety: "safe", text: "Use the shared values." },
  { safety: "person", text: "Ask the owner." },
];

const FULL_RULES: CustomRulesPack["rules"] = [
  {
    id: "acme/no-wire",
    from: { kind: ["platform", "vendor"] },
    deny: ["@acme/m0", "@vitest/*", "node:*", { kind: ["service", "ui", "tooling"] }],
    why: "Wire types belong to services.",
    ways: WAYS,
    example: { finding: "a imports wire", fixed: "a imports model" },
    allowTests: true,
  },
  { id: "acme/no-orm", from: "@acme/m1", deny: { kind: ["shared"] }, why: "Keep it.", ways: WAYS },
  { id: "acme/no-bun", from: "@acme/m2", deny: "bun:test", why: "Use vitest.", ways: WAYS },
];

const TSCONFIG_FULL = {
  relax: ["noUncheckedIndexedAccess", "verbatimModuleSyntax"],
  exclude: ["legacy/tsconfig.json", "./tools/"],
} satisfies Omit<TsconfigPack, "pack">;

const LINT_BUGS_FULL = { typeAware: false } satisfies Omit<LintBugsPack, "pack">;

const DEAD_CODE_FULL = {
  entry: ["scripts/seed.ts"],
  ignore: ["templates/**", "./fixtures/"],
  exports: false,
  types: false,
  packageExports: "internal",
  allowSingleUiConsumer: ["packages/ui-kit", "./packages/charts/"],
} satisfies Omit<DeadCodePack, "pack">;

const TESTING_FULL = { testBlocks: ["it.prop", "effect"] } satisfies Omit<TestingPack, "pack">;

const PROSE_FULL = { exclude: ["changes/**"], comments: false } satisfies Omit<ProsePack, "pack">;

const DATABASE_BARE = { package: "@acme/db" } satisfies Omit<DatabasePack, "pack">;

const DATABASE_FULL = {
  package: "@acme/db",
  schemaPrefix: "tables/",
  runtimeSubpath: "connect",
  allowedSubpaths: ["migrate", "tables/platform"],
  banOrmInShells: ["orm-kit", "@orm/core"],
} satisfies Omit<DatabasePack, "pack">;

const EFFECT_FULL = {
  hosts: [memberName(0)],
  banVendorTransport: true,
  deterministicKinds: ["domain", "vendor"],
} satisfies Omit<EffectPack, "pack">;

const AMBIENT_FULL = {
  envModules: [{ source: "env:module", imports: ["env", "vars"] }],
  allow: [memberName(0), { kind: ["tooling"] }],
  allowPaths: ["apps/agent/src/watch.mjs", "./scripts/"],
} satisfies Omit<AmbientEnvPack, "pack">;

const ORACLE_FULL = {
  testHarnesses: ["@acme/testing"],
  contractBoundaries: ["@acme/testing/postgres", "@acme/db/schema/*", "node:fs/promises", "pg"],
  allowEmbeddedSqlite: ["@acme/device", VAULT],
  strict: [
    { kind: ["platform", "tooling"], exclude: ["src/repo/**", "./src/http/"] },
    { packages: [VAULT] },
    { kind: ["tooling"], packages: [VAULT, "@acme/undeclared"], exclude: ["src/legacy.ts"] },
  ],
  lock: { file: "ops/oracles.lock", exclude: ["@acme/*", "tools-kit"] },
  maxStatementChars: 1600,
  banFakeAttribution: true,
  maxWords: 24,
  allowTerms: ["rUSD", "gRPC"],
  features: true,
} satisfies Omit<OraclePack, "pack">;

const ORACLE_DISABLED = {
  lock: false,
  maxStatementChars: false,
  banFakeAttribution: false,
  features: false,
} satisfies Omit<OraclePack, "pack">;

const SUNSETS_FULL = { file: "ops/sunsets.yaml" } satisfies Omit<SunsetsPack, "pack">;

const PAPERCUTS_FULL = { file: "ops/papercuts.yaml" } satisfies Omit<PapercutsPack, "pack">;

const CONTEXT_FULL = {
  agentsMaxLines: 200,
  contextMapMaxLines: 150,
  domainGlossaryMaxLines: 300,
  allowMarkdown: ["packages/mail/SPEC.md", "./notes/**"],
} satisfies Omit<ContextPack, "pack">;

const FILE_SIZE_FULL = {
  budgets: [
    { max: 350, paths: ["apps/*/src/**"] },
    { max: 50, paths: ["apps/*/src/index.ts", "./tools/"] },
  ],
} satisfies Omit<FileSizePack, "pack">;

const THIN_SHELL_FULL = {
  serviceMaxComplexity: 5,
  uiMaxComplexity: 7,
  maxDepth: 3,
  maxLinesPerFunction: 80,
  maxLinesPerJsxFunction: 120,
  budgets: [
    { maxComplexity: 4, paths: ["packages/*/src/shell"] },
    { maxComplexity: 1, paths: ["packages/*/src/shell/http.ts", "./apps/"] },
  ],
  checkUiBrowserPureModules: true,
  browserPackages: ["three", "@acme/*"],
} satisfies Omit<ThinShellPack, "pack">;

const OXLINT_FULL = {
  ignorePatterns: ["**/dist/**", "./generated/**"],
  rules: {
    "oracle/replayable-seed": ["error", { envPrefix: "APP" }],
  },
  overrides: [
    {
      files: ["apps/api/src/index.ts"],
      rules: { "typescript/consistent-type-definitions": "off" },
      plugins: ["typescript"],
      env: { browser: false },
    },
    { files: ["apps/web/**"] },
  ],
} satisfies Omit<OxlintPack, "pack">;

const EXTERNAL_IMPORTS_FULL: ExternalImportsPack["bans"] = [
  {
    packages: ["react", "@tanstack/*", "node:*", "bun:test"],
    from: { kind: ["domain", "vendor"] },
    why: "Domains stay transport-neutral.",
  },
  {
    packages: ["@sentry/cloudflare"],
    from: memberName(0),
    why: "Use the telemetry wrapper.",
    allowTests: true,
  },
];

const ALLOW_FRAMEWORKS_FULL = {
  allowFrameworks: [
    { packages: ["react", "@tanstack/*"], from: { kind: ["platform"] }, why: "Mail templates." },
    { packages: ["hono"], from: memberName(0), why: "It wraps the server." },
  ],
} satisfies Omit<ExternalImportsPack, "pack" | "bans">;

const IO_WALLS_FULL = {
  httpPackages: ["@acme/http", "@vendor/*", "@acme/browser/driver/read"],
  adapters: { maxBranches: 6, maxFileBranches: 12 },
} satisfies Omit<IoWallsPack, "pack">;

const FRAMEWORK_EXCEPTION: FrameworkException = {
  packages: ["react"],
  from: memberName(0),
  why: "Keep it.",
};

const IO_WALLS_BRANCHES = {
  adapters: { maxBranches: 6 },
} satisfies Omit<IoWallsPack, "pack">;

const E2E_BARE = { workspaces: [E2E_WORKSPACE] } satisfies Omit<E2eEnabledPack, "pack">;

const E2E_UNCOVERED = {
  workspaces: [E2E_WORKSPACE],
  coverage: false,
} satisfies Omit<E2eEnabledPack, "pack">;

const E2E_DISABLED = {
  disabled: true,
  why: "CLI has no deployed web runtime.",
} satisfies Omit<E2eDisabledPack, "pack">;

const E2E_FULL = {
  workspaces: [E2E_WORKSPACE],
  allowImports: ["@acme/db/schema/*", "@acme/db/runtime"],
  coverage: {
    api: { package: memberName(0) },
    routes: { package: memberName(0), dir: "src/routes" },
    unions: [{ package: memberName(0), export: "Job" }],
    exempt: [{ target: "admin.event", why: "Admins reach it only by hand." }],
  },
} satisfies Omit<E2eEnabledPack, "pack">;

const e2eOptions = (
  mode: Exclude<E2eMode, "absent">,
): Omit<E2eEnabledPack, "pack"> | Omit<E2eDisabledPack, "pack"> =>
  mode === "bare"
    ? E2E_BARE
    : mode === "uncovered"
      ? E2E_UNCOVERED
      : mode === "disabled"
        ? E2E_DISABLED
        : E2E_FULL;

const uiOf = (plan: UiPlan): UiWorkspaceConfig =>
  "library" in plan
    ? { library: true }
    : {
        serverPaths: ["src/server", "./src/api/"],
        allowServer: plan.allowServer ? [memberName(0)] : [],
      };

const PLATFORM_CONFIGS: Readonly<Record<Exclude<FlagPlan, "absent">, PlatformWorkspaceConfig>> = {
  unset: {},
  off: { serviceOnly: false },
  on: { serviceOnly: true },
};

const DOMAIN_CONFIGS: Readonly<Record<Exclude<FlagPlan, "absent">, DomainWorkspaceConfig>> = {
  unset: {},
  off: { reads: false },
  on: { reads: true },
};

const SHARED_CONFIGS: Readonly<Record<Exclude<FlagPlan, "absent">, SharedWorkspaceConfig>> = {
  unset: {},
  off: { schemas: false },
  on: { schemas: true },
};

const VENDOR_CONFIGS: Readonly<Record<Exclude<VendorPlan, "absent">, VendorWorkspaceConfig>> = {
  unset: {},
  off: { parsers: false, drivers: false },
  parsers: { parsers: true },
  drivers: { drivers: true },
  both: { parsers: true, drivers: true },
};

const ZONES: NonNullable<WorkspaceDecl["zones"]> = [
  { name: "ui", paths: ["src/ui"], denyZones: ["server"], allowExternal: false },
  { name: "server", paths: ["src/server"], allowZones: ["ui"], allowExternal: true },
];

const ALLOWED_PATHS: NonNullable<WorkspaceDecl["allowedPaths"]> = [
  "src/index.ts",
  "./src/handlers/**",
];

const TARGETS: Readonly<
  Record<Exclude<TargetsPlan, "absent">, NonNullable<WorkspaceDecl["targets"]>>
> = {
  mobile: ["browser", "hermes"],
  every: ["node", "workerd", "browser", "hermes"],
};

const declarationOf = (member: MemberPlan, index: number): WorkspaceDecl => {
  const withDb: WorkspaceDecl = member.db
    ? { kind: member.kind, db: `slice${index}` }
    : { kind: member.kind };
  const withUi = member.ui === null ? withDb : { ...withDb, ui: uiOf(member.ui) };
  const withPlatform =
    member.platform === "absent"
      ? withUi
      : { ...withUi, platform: PLATFORM_CONFIGS[member.platform] };
  const withVendor =
    member.vendor === "absent"
      ? withPlatform
      : { ...withPlatform, vendor: VENDOR_CONFIGS[member.vendor] };
  const withDomain =
    member.domain === "absent"
      ? withVendor
      : { ...withVendor, domain: DOMAIN_CONFIGS[member.domain] };
  const withShared =
    member.shared === "absent"
      ? withDomain
      : { ...withDomain, shared: SHARED_CONFIGS[member.shared] };
  const withWire = member.wire === null ? withShared : { ...withShared, wire: member.wire };
  const withTargets =
    member.targets === "absent" ? withWire : { ...withWire, targets: TARGETS[member.targets] };
  const withZones = member.zones ? { ...withTargets, zones: ZONES } : withTargets;
  const withPaths = member.allowedPaths ? { ...withZones, allowedPaths: ALLOWED_PATHS } : withZones;
  return member.featuresFrom ? { ...withPaths, featuresFrom: VAULT } : withPaths;
};

const present = (packs: ReadonlyArray<Pack | null>): ReadonlyArray<Pack> =>
  Array.flatMap(packs, (pack) => (pack === null ? [] : [pack]));

const plainPacks = (history: ConfigHistory): ReadonlyArray<Pack> => {
  const { packs } = history;
  const database = databaseMode(history);
  return present([
    history.core ? { pack: "core" } : null,
    boundariesMode(history) === "absent" ? null : { pack: "boundaries" },
    packs.tsconfig === "absent"
      ? null
      : packs.tsconfig === "bare"
        ? { pack: "tsconfig" }
        : { pack: "tsconfig", ...TSCONFIG_FULL },
    packs.lintBugs === "absent"
      ? null
      : packs.lintBugs === "bare"
        ? { pack: "lintBugs" }
        : { pack: "lintBugs", ...LINT_BUGS_FULL },
    packs.lintStyle === "absent" ? null : { pack: "lintStyle" },
    packs.deadCode === "absent"
      ? null
      : packs.deadCode === "bare"
        ? { pack: "deadCode" }
        : { pack: "deadCode", ...DEAD_CODE_FULL },
    packs.testing === "absent"
      ? null
      : packs.testing === "bare"
        ? { pack: "testing" }
        : { pack: "testing", ...TESTING_FULL },
    packs.prose === "absent"
      ? null
      : packs.prose === "bare"
        ? { pack: "prose" }
        : { pack: "prose", ...PROSE_FULL },
    database === "absent"
      ? null
      : { pack: "database", ...(database === "bare" ? DATABASE_BARE : DATABASE_FULL) },
    packs.effect === "absent"
      ? null
      : packs.effect === "bare"
        ? { pack: "effect" }
        : { pack: "effect", ...EFFECT_FULL },
    packs.ambientEnv === "absent"
      ? null
      : packs.ambientEnv === "bare"
        ? { pack: "ambientEnv" }
        : { pack: "ambientEnv", ...AMBIENT_FULL },
    packs.oracle === "absent"
      ? null
      : packs.oracle === "bare"
        ? { pack: "oracle" }
        : { pack: "oracle", ...(packs.oracle === "disabled" ? ORACLE_DISABLED : ORACLE_FULL) },
    packs.sunsets === "absent"
      ? null
      : packs.sunsets === "bare"
        ? { pack: "sunsets" }
        : { pack: "sunsets", ...SUNSETS_FULL },
    packs.papercuts === "absent"
      ? null
      : packs.papercuts === "bare"
        ? { pack: "papercuts" }
        : { pack: "papercuts", ...PAPERCUTS_FULL },
    packs.context === "absent"
      ? null
      : packs.context === "bare"
        ? { pack: "context" }
        : { pack: "context", ...CONTEXT_FULL },
    packs.fileSize === "absent"
      ? null
      : packs.fileSize === "bare"
        ? { pack: "fileSize" }
        : { pack: "fileSize", ...FILE_SIZE_FULL },
    packs.thinShell === "absent"
      ? null
      : packs.thinShell === "bare"
        ? { pack: "thinShell" }
        : { pack: "thinShell", ...THIN_SHELL_FULL },
    packs.rules === "absent" ? null : { pack: "rules", rules: FULL_RULES },
    packs.oxlint === "absent"
      ? null
      : packs.oxlint === "bare"
        ? { pack: "oxlint" }
        : { pack: "oxlint", ...OXLINT_FULL },
    packs.externalImports === "absent"
      ? null
      : packs.externalImports === "bare"
        ? { pack: "externalImports", bans: EXTERNAL_IMPORTS_FULL }
        : { pack: "externalImports", bans: EXTERNAL_IMPORTS_FULL, ...ALLOW_FRAMEWORKS_FULL },
    packs.ioWalls === "absent"
      ? null
      : packs.ioWalls === "bare"
        ? { pack: "ioWalls" }
        : {
            pack: "ioWalls",
            ...(packs.ioWalls === "branches" ? IO_WALLS_BRANCHES : IO_WALLS_FULL),
          },
    packs.e2e === "absent" ? null : { pack: "e2e", ...e2eOptions(packs.e2e) },
  ]);
};

const builtPacks = (history: ConfigHistory): ReadonlyArray<Pack> => {
  const { packs } = history;
  const database = databaseMode(history);
  return present([
    history.core ? Starship.core() : null,
    boundariesMode(history) === "absent" ? null : Starship.boundaries(),
    packs.tsconfig === "absent"
      ? null
      : packs.tsconfig === "bare"
        ? Starship.tsconfig()
        : Starship.tsconfig(TSCONFIG_FULL),
    packs.lintBugs === "absent"
      ? null
      : packs.lintBugs === "bare"
        ? Starship.lintBugs()
        : Starship.lintBugs(LINT_BUGS_FULL),
    packs.lintStyle === "absent" ? null : Starship.lintStyle(),
    packs.deadCode === "absent"
      ? null
      : packs.deadCode === "bare"
        ? Starship.deadCode()
        : Starship.deadCode(DEAD_CODE_FULL),
    packs.testing === "absent"
      ? null
      : packs.testing === "bare"
        ? Starship.testing()
        : Starship.testing(TESTING_FULL),
    packs.prose === "absent"
      ? null
      : packs.prose === "bare"
        ? Starship.prose()
        : Starship.prose(PROSE_FULL),
    database === "absent"
      ? null
      : Starship.database(database === "bare" ? DATABASE_BARE : DATABASE_FULL),
    packs.effect === "absent"
      ? null
      : packs.effect === "bare"
        ? Starship.effect()
        : Starship.effect(EFFECT_FULL),
    packs.ambientEnv === "absent"
      ? null
      : packs.ambientEnv === "bare"
        ? Starship.ambientEnv()
        : Starship.ambientEnv(AMBIENT_FULL),
    packs.oracle === "absent"
      ? null
      : packs.oracle === "bare"
        ? Starship.oracle()
        : Starship.oracle(packs.oracle === "disabled" ? ORACLE_DISABLED : ORACLE_FULL),
    packs.sunsets === "absent"
      ? null
      : packs.sunsets === "bare"
        ? Starship.sunsets()
        : Starship.sunsets(SUNSETS_FULL),
    packs.papercuts === "absent"
      ? null
      : packs.papercuts === "bare"
        ? Starship.papercuts()
        : Starship.papercuts(PAPERCUTS_FULL),
    packs.context === "absent"
      ? null
      : packs.context === "bare"
        ? Starship.context()
        : Starship.context(CONTEXT_FULL),
    packs.fileSize === "absent"
      ? null
      : packs.fileSize === "bare"
        ? Starship.fileSize()
        : Starship.fileSize(FILE_SIZE_FULL),
    packs.thinShell === "absent"
      ? null
      : packs.thinShell === "bare"
        ? Starship.thinShell()
        : Starship.thinShell(THIN_SHELL_FULL),
    packs.rules === "absent" ? null : Starship.rules(FULL_RULES),
    packs.oxlint === "absent"
      ? null
      : packs.oxlint === "bare"
        ? Starship.oxlint()
        : Starship.oxlint(OXLINT_FULL),
    packs.externalImports === "absent"
      ? null
      : packs.externalImports === "bare"
        ? Starship.externalImports(EXTERNAL_IMPORTS_FULL)
        : Starship.externalImports(EXTERNAL_IMPORTS_FULL, ALLOW_FRAMEWORKS_FULL),
    packs.ioWalls === "absent"
      ? null
      : packs.ioWalls === "bare"
        ? Starship.ioWalls()
        : Starship.ioWalls(packs.ioWalls === "branches" ? IO_WALLS_BRANCHES : IO_WALLS_FULL),
    packs.e2e === "absent" ? null : Starship.e2e(e2eOptions(packs.e2e)),
  ]);
};

const plainConfig = (history: ConfigHistory): StarshipConfig => {
  const packages = {
    ...Record.fromEntries(
      Array.map(history.members, (member, index) => [
        memberName(index),
        declarationOf(member, index),
      ]),
    ),
    [VAULT]: { kind: "platform" } satisfies WorkspaceDecl,
    [E2E_WORKSPACE]: { kind: "tooling" } satisfies WorkspaceDecl,
  };
  return {
    workspaces: history.globs
      ? { packages, globs: { "tools/**": { kind: "tooling" }, infra: { kind: "tooling" } } }
      : { packages },
    packs: plainPacks(history),
  };
};

const zonedDomain = (zones: NonNullable<WorkspaceDecl["zones"]>): WorkspaceDecl => ({
  kind: "domain",
  zones,
});

const ruleWithId = (id: string): CustomRule => ({
  id,
  from: { kind: ["domain"] },
  deny: "@acme/m0",
  why: "Keep domains apart.",
  ways: WAYS,
});

const isFoundation = (pack: Pack): boolean => pack.pack === "core" || pack.pack === "boundaries";

const corruptedInput = (
  input: StarshipConfigInput,
  corruption: Corruption | null,
): StarshipConfigInput => {
  const packs = input.packs;
  const withPackage = (decl: WorkspaceDecl, name = "@acme/bad"): StarshipConfigInput => ({
    ...input,
    workspaces: {
      ...input.workspaces,
      packages: { ...input.workspaces.packages, [name]: decl },
    },
  });
  const withPack = (pack: Pack, base = input): StarshipConfigInput => ({
    ...base,
    packs: [...Array.filter(packs, (each) => each.pack !== pack.pack), pack],
  });
  const spoil = (text: string): string =>
    corruption !== null && String.endsWith("-start")(corruption) ? `/${text}` : `${text}\0`;
  const withoutRules = Array.filter(packs, (pack) => pack.pack !== "rules");
  const withBudget = (budget: NonNullable<FileSizePack["budgets"]>[number]): StarshipConfigInput =>
    withPack(Starship.fileSize({ budgets: [budget] }));
  const withThinShell = (options: Omit<ThinShellPack, "pack">): StarshipConfigInput =>
    withPack(Starship.thinShell(options));
  const withOracle = (options: Omit<OraclePack, "pack">, base = input): StarshipConfigInput =>
    withPack(Starship.oracle(options), base);
  const withFrameworkException = (exception: FrameworkException): StarshipConfigInput =>
    withPack(Starship.externalImports([], { allowFrameworks: [exception] }));
  const withE2e = (
    options: Omit<E2eEnabledPack, "pack"> | Omit<E2eDisabledPack, "pack">,
    base = input,
  ): StarshipConfigInput => withPack(Starship.e2e(options), base);
  switch (corruption) {
    case null:
      return input;
    case "package-name-with-wrong-start":
    case "package-name-with-wrong-end":
      return withPackage({ kind: "shared" }, spoil("@acme/bad"));
    case "slice-name-with-wrong-start":
    case "slice-name-with-wrong-end":
      return withPackage({ kind: "vendor", db: spoil("bad") });
    case "zone-name-with-wrong-start":
    case "zone-name-with-wrong-end":
      return withPackage(zonedDomain([{ name: spoil("pages"), paths: ["src"] }]));
    case "path-with-wrong-start":
    case "path-with-wrong-end":
      return withPack(Starship.sunsets({ file: spoil("ops/sunsets.yaml") }));
    case "subpath-with-wrong-start":
    case "subpath-with-wrong-end":
      return withPack(Starship.database({ package: "@acme/db", runtimeSubpath: spoil("connect") }));
    case "subpath-prefix-with-wrong-start":
    case "subpath-prefix-with-wrong-end":
      return withPack(Starship.database({ package: "@acme/db", schemaPrefix: spoil("tables/") }));
    case "package-pattern-with-wrong-start":
    case "package-pattern-with-wrong-end":
      return withThinShell({ browserPackages: [spoil("@vendor/*")] });
    case "module-pattern-with-wrong-start":
    case "module-pattern-with-wrong-end":
      return withPack(Starship.oracle({ contractBoundaries: [spoil("@acme/db/schema/*")] }));
    case "http-module-pattern-with-wrong-start":
    case "http-module-pattern-with-wrong-end":
      return withPack(Starship.ioWalls({ httpPackages: [spoil("@acme/browser/driver/read")] }));
    case "rule-id-with-wrong-start":
    case "rule-id-with-wrong-end":
      return withPack(Starship.rules([ruleWithId(spoil("acme/bad"))]));
    case "missing-foundation":
      return { ...input, packs: Array.filter(packs, (pack) => !isFoundation(pack)) };
    case "duplicate-pack":
      return { ...input, packs: [...packs, ...Array.filter(packs, isFoundation).slice(0, 1)] };
    case "db-on-shared": {
      const shared = withPackage({ kind: "shared", db: "bad" });
      return Array.some(packs, (pack) => pack.pack === "database")
        ? shared
        : { ...shared, packs: [...packs, Starship.database({ package: "@acme/db" })] };
    }
    case "ui-on-domain":
      return withPackage({
        kind: "domain",
        ui: { serverPaths: ["src/server"], allowServer: [] },
      });
    case "ui-on-service":
      return withPackage({
        kind: "service",
        ui: { serverPaths: ["src/server"], allowServer: [] },
      });
    case "ui-library-on-shared":
      return withPackage({ kind: "shared", ui: { library: true } });
    case "ui-library-with-server-paths":
      return withPackage({ kind: "ui", ui: { library: true, serverPaths: ["src/server"] } });
    case "ui-library-with-allow-server":
      return withPackage({ kind: "ui", ui: { library: true, allowServer: [] } });
    case "ui-library-with-server-boundary":
      return withPackage({
        kind: "ui",
        ui: { library: true, serverPaths: ["src/server"], allowServer: [] },
      });
    case "ui-library-turned-off":
      return withPackage({ kind: "ui", ui: withFalse({ library: true }, "library") });
    case "service-only-on-service":
      return withPackage({ kind: "service", platform: { serviceOnly: true } });
    case "service-only-on-domain":
      return withPackage({ kind: "domain", platform: { serviceOnly: true } });
    case "service-only-off-on-tooling":
      return withPackage({ kind: "tooling", platform: { serviceOnly: false } });
    case "service-only-beside-unknown-key":
      return withPackage({ kind: "platform", platform: withExtraKey({ serviceOnly: true }) });
    case "parsers-on-domain":
      return withPackage({ kind: "domain", vendor: { parsers: true } });
    case "parsers-on-shared":
      return withPackage({ kind: "shared", vendor: { parsers: true } });
    case "parsers-off-on-service":
      return withPackage({ kind: "service", vendor: { parsers: false } });
    case "parsers-beside-unknown-key":
      return withPackage({ kind: "vendor", vendor: withExtraKey({ parsers: true }) });
    case "drivers-on-domain":
      return withPackage({ kind: "domain", vendor: { drivers: true } });
    case "drivers-on-shared":
      return withPackage({ kind: "shared", vendor: { drivers: true } });
    case "drivers-off-on-service":
      return withPackage({ kind: "service", vendor: { drivers: false } });
    case "reads-on-shared":
      return withPackage({ kind: "shared", domain: { reads: true } });
    case "reads-on-vendor":
      return withPackage({ kind: "vendor", domain: { reads: true } });
    case "reads-off-on-service":
      return withPackage({ kind: "service", domain: { reads: false } });
    case "reads-beside-unknown-key":
      return withPackage({ kind: "domain", domain: withExtraKey({ reads: true }) });
    case "schemas-on-domain":
      return withPackage({ kind: "domain", shared: { schemas: true } });
    case "schemas-on-vendor":
      return withPackage({ kind: "vendor", shared: { schemas: true } });
    case "schemas-off-on-service":
      return withPackage({ kind: "service", shared: { schemas: false } });
    case "schemas-beside-unknown-key":
      return withPackage({ kind: "shared", shared: withExtraKey({ schemas: true }) });
    case "wire-on-domain":
      return withPackage({ kind: "domain", wire: true });
    case "wire-on-service":
      return withPackage({ kind: "service", wire: false });
    case "targets-on-domain":
      return withPackage({ kind: "domain", targets: ["hermes"] });
    case "targets-on-service":
      return withPackage({ kind: "service", targets: ["workerd"] });
    case "targets-empty":
      return withPackage(withEmpty({ kind: "shared", targets: TARGETS.every }, "targets"));
    case "target-unknown":
      return withPackage(withUnknownTarget({ kind: "shared" }));
    case "db-without-database":
      return {
        ...withPackage({ kind: "vendor", db: "bad" }),
        packs: Array.filter(packs, (pack) => pack.pack !== "database"),
      };
    case "duplicate-zone":
      return withPackage(
        zonedDomain([
          { name: "pages", paths: ["src/pages"] },
          { name: "pages", paths: ["src/views"] },
        ]),
      );
    case "dangling-allow-zone":
      return withPackage(
        zonedDomain([{ name: "pages", paths: ["src/pages"], allowZones: ["ghost"] }]),
      );
    case "dangling-deny-zone":
      return withPackage(
        zonedDomain([{ name: "pages", paths: ["src/pages"], denyZones: ["ghost"] }]),
      );
    case "empty-allowed-paths":
      return withPackage(
        withEmpty({ kind: "shared", allowedPaths: ALLOWED_PATHS }, "allowedPaths"),
      );
    case "feature-source-malformed":
      return withPackage({ kind: "shared", featuresFrom: "Accounts" });
    case "strict-without-selector":
      return withOracle({ strict: [{ packages: [VAULT] }, { exclude: ["src/repo"] }] });
    case "strict-selects-always-strict-kind":
      return withOracle({ strict: [{ kind: ["platform", "shared"], exclude: ["src/repo"] }] });
    case "strict-names-always-strict-package":
      return withOracle(
        { strict: [{ packages: [VAULT, "@acme/bad"] }] },
        withPackage({ kind: "vendor" }),
      );
    case "strict-selects-service-kind":
      return withOracle({ strict: [{ kind: ["service"], exclude: ["src/repo"] }] });
    case "strict-selects-ui-kind":
      return withOracle({ strict: [{ kind: ["tooling", "ui"] }] });
    case "strict-names-service-package":
      return withOracle(
        { strict: [{ packages: [VAULT, "@acme/bad"] }] },
        withPackage({ kind: "service" }),
      );
    case "strict-names-ui-package":
      return withOracle({ strict: [{ packages: ["@acme/bad"] }] }, withPackage({ kind: "ui" }));
    case "strict-kinds-empty":
      return withOracle({ strict: [withEmpty({ kind: ["tooling"] }, "kind")] });
    case "strict-packages-empty":
      return withOracle({ strict: [withEmpty({ packages: [VAULT] }, "packages")] });
    case "strict-exclude-empty":
      return withOracle({
        strict: [withEmpty({ packages: [VAULT], exclude: ["src/repo"] }, "exclude")],
      });
    case "zone-without-paths":
      return withPackage(zonedDomain([withEmpty({ name: "pages", paths: ["src"] }, "paths")]));
    case "ui-without-server-paths":
      return withPackage({
        kind: "ui",
        ui: withEmpty({ serverPaths: ["src/server"], allowServer: [] }, "serverPaths"),
      });
    case "env-module-without-imports":
      return withPack(
        Starship.ambientEnv({
          envModules: [withEmpty({ source: "env:module", imports: ["env"] }, "imports")],
        }),
      );
    case "file-size-without-budgets":
      return withPack(Starship.fileSize(withEmpty(FILE_SIZE_FULL, "budgets")));
    case "thin-shell-without-budgets":
      return withThinShell(withEmpty(THIN_SHELL_FULL, "budgets"));
    case "rules-empty":
      return withPack(withEmpty(Starship.rules(FULL_RULES), "rules"));
    case "deny-kinds-empty":
      return withPack(
        Starship.rules([
          {
            ...ruleWithId("acme/kinds"),
            deny: withEmpty<{ kind: ["shared"] }>({ kind: ["shared"] }, "kind"),
          },
        ]),
      );
    case "word-limit-below-one":
      return withOracle({ maxWords: 0 });
    case "allowed-term-empty":
      return withOracle({ allowTerms: ["rUSD", ""] });
    case "statement-limit-below-one":
      return withOracle({ maxStatementChars: 0 });
    case "lock-exclude-empty":
      return withOracle({ lock: withEmpty<OracleLock>({ exclude: ["@acme/*"] }, "exclude") });
    case "file-budget-below-one":
      return withBudget({ max: 0, paths: ["src"] });
    case "file-budget-without-paths":
      return withBudget(withEmpty({ max: 10, paths: ["src"] }, "paths"));
    case "complexity-budget-below-one":
      return withThinShell({ budgets: [{ maxComplexity: 0, paths: ["src/shell"] }] });
    case "complexity-budget-without-paths":
      return withThinShell({
        budgets: [withEmpty({ maxComplexity: 3, paths: ["src/shell"] }, "paths")],
      });
    case "service-complexity-below-one":
      return withThinShell({ serviceMaxComplexity: 0 });
    case "ui-complexity-below-one":
      return withThinShell({ uiMaxComplexity: 0 });
    case "max-depth-below-one":
      return withThinShell({ maxDepth: 0 });
    case "max-lines-below-one":
      return withThinShell({ maxLinesPerFunction: 0 });
    case "max-jsx-lines-below-one":
      return withThinShell({ maxLinesPerJsxFunction: 0 });
    case "adapter-cap-below-one":
      return {
        ...input,
        packs: [
          ...Array.filter(packs, (pack) => pack.pack !== "ioWalls"),
          Starship.ioWalls({ adapters: { maxBranches: 6, maxFileBranches: 0 } }),
        ],
      };
    case "e2e-without-workspaces":
      return withE2e(withEmpty(E2E_UNCOVERED, "workspaces"));
    case "e2e-disabled-empty-why":
      return withE2e({ disabled: true, why: "" });
    case "e2e-disabled-false":
      return withE2e(withFalse(E2E_DISABLED, "disabled"));
    case "e2e-workspace-undeclared":
      return withE2e({ workspaces: [E2E_WORKSPACE, GHOST] });
    case "e2e-workspace-not-tooling":
      return withE2e({ workspaces: ["@acme/bad"] }, withPackage({ kind: "service" }));
    case "e2e-api-undeclared":
      return withE2e({ workspaces: [E2E_WORKSPACE], coverage: { api: { package: GHOST } } });
    case "e2e-routes-undeclared":
      return withE2e({
        workspaces: [E2E_WORKSPACE],
        coverage: { api: { package: memberName(0) }, routes: { package: GHOST } },
      });
    case "e2e-unions-undeclared":
      return withE2e({
        workspaces: [E2E_WORKSPACE],
        coverage: {
          routes: { package: memberName(0) },
          unions: [
            { package: memberName(0), export: "Job" },
            { package: GHOST, export: "Event" },
          ],
        },
      });
    case "duplicate-rule":
      return {
        ...input,
        packs: [
          ...withoutRules,
          Starship.rules([ruleWithId("acme/twice"), ruleWithId("acme/twice")]),
        ],
      };
    case "reserved-rule-id":
      return { ...input, packs: [...withoutRules, Starship.rules([ruleWithId("starship/mine")])] };
    case "empty-deny":
      return {
        ...input,
        packs: [...withoutRules, Starship.rules([withEmpty(ruleWithId("acme/empty"), "deny")])],
      };
    case "empty-external-packages":
      return {
        ...input,
        packs: [
          ...Array.filter(packs, (pack) => pack.pack !== "externalImports"),
          Starship.externalImports([
            withEmpty({ packages: ["react"], from: memberName(0), why: "Keep it." }, "packages"),
          ]),
        ],
      };
    case "empty-framework-exceptions":
      return withPack(
        Starship.externalImports([], withEmpty(ALLOW_FRAMEWORKS_FULL, "allowFrameworks")),
      );
    case "empty-framework-packages":
      return withFrameworkException(withEmpty(FRAMEWORK_EXCEPTION, "packages"));
    case "framework-exception-empty-why":
      return withFrameworkException({ ...FRAMEWORK_EXCEPTION, why: "" });
    case "excess-key-in-coverage":
      return withE2e({
        workspaces: [E2E_WORKSPACE],
        coverage: { api: withExtraKey({ package: memberName(0) }) },
      });
    case "excess-key":
      return withExtraKey(input);
    case "excess-key-in-pack":
      return {
        ...input,
        packs: Array.map(packs, (pack) => (isFoundation(pack) ? withExtraKey(pack) : pack)),
      };
    case "excess-key-in-selector": {
      const selector: Exclude<RuleSelector, string> = withExtraKey({ kind: ["domain"] });
      return {
        ...input,
        packs: [...withoutRules, Starship.rules([{ ...ruleWithId("acme/odd"), from: selector }])],
      };
    }
  }
};

const withExtraKey = <T extends object>(value: T): T => {
  const extended = { ...value, extra: true };
  return extended;
};

const withEmpty = <T extends object>(value: T, key: keyof T): T => {
  const emptied = { ...value, [key]: [] };
  return emptied;
};

const withUnknownTarget = <T extends object>(value: T): T => {
  const targeted = { ...value, targets: ["browser", "chakra"] };
  return targeted;
};

const withFalse = <T extends object>(value: T, key: keyof T): T => {
  const turnedOff = { ...value, [key]: false };
  return turnedOff;
};

const decide = (history: ConfigHistory): Decision => {
  try {
    const config = plainConfig(history);
    const input: StarshipConfigInput = {
      workspaces: config.workspaces,
      packs: builtPacks(history),
    };
    return {
      accepted: true,
      config: Starship.define(corruptedInput(input, history.corruption)),
    };
  } catch (error) {
    return { accepted: false, schemaError: Schema.isSchemaError(error) };
  }
};

const STATE_FULL = "accepted-every-pack-with-every-option";
const STATE_MINIMAL = "accepted-core-only";
const STATE_BOUNDARIES = "accepted-boundaries-only";
const STATE_THIN_SHELL_BARE = "accepted-thin-shell-without-options";
const STATE_ORACLE_DISABLED = "accepted-oracle-defaults-turned-off";
const STATE_FILE_SIZE_BARE = "accepted-file-size-without-budgets";
const STATE_E2E_BARE = "accepted-e2e-without-coverage";
const STATE_E2E_UNCOVERED = "accepted-e2e-with-coverage-off";
const STATE_E2E_DISABLED = "accepted-e2e-disabled-with-why";
const corruptionState = (corruption: Corruption): string => `rejected-${corruption}`;

const FULL_PACKS: PackPlan = {
  boundaries: "full",
  tsconfig: "full",
  lintBugs: "full",
  lintStyle: "full",
  deadCode: "full",
  testing: "full",
  prose: "full",
  database: "full",
  effect: "full",
  ambientEnv: "full",
  oracle: "full",
  sunsets: "full",
  papercuts: "full",
  context: "full",
  fileSize: "full",
  thinShell: "full",
  rules: "full",
  oxlint: "full",
  externalImports: "full",
  ioWalls: "full",
  e2e: "full",
};

const NO_PACKS: PackPlan = {
  boundaries: "absent",
  tsconfig: "absent",
  lintBugs: "absent",
  lintStyle: "absent",
  deadCode: "absent",
  testing: "absent",
  prose: "absent",
  database: "absent",
  effect: "absent",
  ambientEnv: "absent",
  oracle: "absent",
  sunsets: "absent",
  papercuts: "absent",
  context: "absent",
  fileSize: "absent",
  thinShell: "absent",
  rules: "absent",
  oxlint: "absent",
  externalImports: "absent",
  ioWalls: "absent",
  e2e: "absent",
};

const EVERY_KIND: ReadonlyArray<MemberPlan> = [
  {
    kind: "ui",
    db: false,
    ui: { allowServer: true },
    platform: "absent",
    vendor: "absent",
    domain: "absent",
    shared: "absent",
    wire: null,
    targets: "mobile",
    zones: true,
    allowedPaths: true,
    featuresFrom: true,
  },
  {
    kind: "ui",
    db: false,
    ui: null,
    platform: "absent",
    vendor: "absent",
    domain: "absent",
    shared: "absent",
    wire: null,
    targets: "absent",
    zones: false,
    allowedPaths: false,
    featuresFrom: false,
  },
  {
    kind: "ui",
    db: false,
    ui: { library: true },
    platform: "absent",
    vendor: "absent",
    domain: "absent",
    shared: "absent",
    wire: null,
    targets: "mobile",
    zones: false,
    allowedPaths: false,
    featuresFrom: false,
  },
  {
    kind: "service",
    db: false,
    ui: null,
    platform: "absent",
    vendor: "absent",
    domain: "absent",
    shared: "absent",
    wire: null,
    targets: "absent",
    zones: false,
    allowedPaths: true,
    featuresFrom: true,
  },
  {
    kind: "domain",
    db: true,
    ui: null,
    platform: "absent",
    vendor: "absent",
    domain: "on",
    shared: "absent",
    wire: null,
    targets: "absent",
    zones: true,
    allowedPaths: false,
    featuresFrom: false,
  },
  {
    kind: "vendor",
    db: true,
    ui: null,
    platform: "absent",
    vendor: "both",
    domain: "absent",
    shared: "absent",
    wire: null,
    targets: "absent",
    zones: false,
    allowedPaths: true,
    featuresFrom: true,
  },
  {
    kind: "vendor",
    db: false,
    ui: null,
    platform: "absent",
    vendor: "off",
    domain: "absent",
    shared: "absent",
    wire: null,
    targets: "absent",
    zones: false,
    allowedPaths: false,
    featuresFrom: false,
  },
  {
    kind: "vendor",
    db: false,
    ui: null,
    platform: "absent",
    vendor: "parsers",
    domain: "absent",
    shared: "absent",
    wire: null,
    targets: "absent",
    zones: false,
    allowedPaths: false,
    featuresFrom: false,
  },
  {
    kind: "vendor",
    db: false,
    ui: null,
    platform: "absent",
    vendor: "drivers",
    domain: "absent",
    shared: "absent",
    wire: null,
    targets: "absent",
    zones: false,
    allowedPaths: false,
    featuresFrom: false,
  },
  {
    kind: "platform",
    db: false,
    ui: null,
    platform: "on",
    vendor: "absent",
    domain: "absent",
    shared: "absent",
    wire: null,
    targets: "absent",
    zones: false,
    allowedPaths: true,
    featuresFrom: true,
  },
  {
    kind: "platform",
    db: false,
    ui: null,
    platform: "off",
    vendor: "absent",
    domain: "absent",
    shared: "absent",
    wire: null,
    targets: "absent",
    zones: false,
    allowedPaths: false,
    featuresFrom: false,
  },
  {
    kind: "shared",
    db: false,
    ui: null,
    platform: "absent",
    vendor: "absent",
    domain: "absent",
    shared: "on",
    wire: true,
    targets: "every",
    zones: true,
    allowedPaths: true,
    featuresFrom: true,
  },
  {
    kind: "tooling",
    db: false,
    ui: null,
    platform: "absent",
    vendor: "absent",
    domain: "absent",
    shared: "absent",
    wire: null,
    targets: "absent",
    zones: false,
    allowedPaths: false,
    featuresFrom: false,
  },
  {
    kind: "domain",
    db: false,
    ui: null,
    platform: "absent",
    vendor: "absent",
    domain: "off",
    shared: "absent",
    wire: null,
    targets: "absent",
    zones: false,
    allowedPaths: false,
    featuresFrom: false,
  },
  {
    kind: "domain",
    db: false,
    ui: null,
    platform: "absent",
    vendor: "absent",
    domain: "unset",
    shared: "absent",
    wire: null,
    targets: "absent",
    zones: false,
    allowedPaths: false,
    featuresFrom: false,
  },
  {
    kind: "shared",
    db: false,
    ui: null,
    platform: "absent",
    vendor: "absent",
    domain: "absent",
    shared: "off",
    wire: null,
    targets: "absent",
    zones: false,
    allowedPaths: false,
    featuresFrom: false,
  },
  {
    kind: "shared",
    db: false,
    ui: null,
    platform: "absent",
    vendor: "absent",
    domain: "absent",
    shared: "unset",
    wire: null,
    targets: "absent",
    zones: false,
    allowedPaths: false,
    featuresFrom: false,
  },
];

oracleProperty({
  id: "starship-config-decode",
  owns: [
    "src/core/schema.ts",
    "src/core/packs.ts",
    "src/core/starship.ts",
    "src/core/patterns.ts#PackagePattern",
    "src/core/patterns.ts#ModulePattern",
  ],
  law: LAW,
  histories: {
    arbitrary: historyArbitrary,
    runs: 100,
    fixedSeeds: [1],
    states: [
      STATE_FULL,
      STATE_MINIMAL,
      STATE_BOUNDARIES,
      STATE_THIN_SHELL_BARE,
      STATE_ORACLE_DISABLED,
      STATE_FILE_SIZE_BARE,
      STATE_E2E_BARE,
      STATE_E2E_UNCOVERED,
      STATE_E2E_DISABLED,
      ...Array.map(CORRUPTIONS, corruptionState),
    ],
    constructed: [
      {
        name: "every kind with every pack and option decodes unchanged",
        enters: [STATE_FULL],
        build: () => ({
          members: EVERY_KIND,
          globs: true,
          core: true,
          packs: FULL_PACKS,
          corruption: null,
        }),
      },
      {
        name: "one shared package with only the core pack decodes unchanged",
        enters: [STATE_MINIMAL],
        build: () => ({
          members: [
            {
              kind: "shared",
              db: false,
              ui: null,
              platform: "absent",
              vendor: "absent",
              domain: "absent",
              shared: "absent",
              wire: null,
              targets: "absent",
              zones: false,
              allowedPaths: false,
              featuresFrom: false,
            },
          ],
          globs: false,
          core: true,
          packs: NO_PACKS,
          corruption: null,
        }),
      },
      {
        name: "one shared package with only the boundaries pack decodes unchanged",
        enters: [STATE_BOUNDARIES],
        build: () => ({
          members: [
            {
              kind: "shared",
              db: false,
              ui: null,
              platform: "absent",
              vendor: "absent",
              domain: "absent",
              shared: "absent",
              wire: null,
              targets: "absent",
              zones: false,
              allowedPaths: false,
              featuresFrom: false,
            },
          ],
          globs: false,
          core: false,
          packs: NO_PACKS,
          corruption: null,
        }),
      },
      {
        name: "a thin-shell pack without options decodes unchanged",
        enters: [STATE_THIN_SHELL_BARE],
        build: () => ({
          members: EVERY_KIND,
          globs: false,
          core: true,
          packs: { ...NO_PACKS, database: "bare", thinShell: "bare" },
          corruption: null,
        }),
      },
      {
        name: "oracle defaults turned off and file sizes without budgets decode unchanged",
        enters: [STATE_ORACLE_DISABLED, STATE_FILE_SIZE_BARE],
        build: () => ({
          members: EVERY_KIND,
          globs: false,
          core: true,
          packs: { ...NO_PACKS, database: "bare", oracle: "disabled", fileSize: "bare" },
          corruption: null,
        }),
      },
      ...Array.map(["bare", "uncovered", "disabled"] as const, (e2e) => ({
        name: `an E2E pack ${e2e === "bare" ? "without coverage" : e2e === "uncovered" ? "with coverage off" : "disabled with a reason"} decodes unchanged`,
        enters: [
          e2e === "bare"
            ? STATE_E2E_BARE
            : e2e === "uncovered"
              ? STATE_E2E_UNCOVERED
              : STATE_E2E_DISABLED,
        ],
        build: (generated: ConfigHistory): ConfigHistory => ({
          members: generated.members,
          globs: generated.globs,
          core: true,
          packs: { ...NO_PACKS, e2e },
          corruption: null,
        }),
      })),
      ...Array.map(CORRUPTIONS, (corruption) => ({
        name: `a config with ${corruption} is rejected`,
        enters: [corruptionState(corruption)],
        build: (generated: ConfigHistory): ConfigHistory => ({
          members: EVERY_KIND,
          globs: generated.globs,
          core: generated.core,
          packs: FULL_PACKS,
          corruption,
        }),
      })),
    ],
  },
  model: (history): Decision =>
    history.corruption === null
      ? { accepted: true, config: plainConfig(history) }
      : { accepted: false, schemaError: true },
  driver: (history, observe) => {
    observe("define", decide(history));
  },
  check: (_history, observations, expected) => {
    const seen = Option.getOrUndefined(
      Array.findFirst(observations, ({ checkpoint }) => checkpoint === "define"),
    )?.value;
    return differs("define", "decode", seen, expected) ?? pass;
  },
  reached: (history) => {
    const hit: Array<string> =
      history.corruption === null && history.packs.e2e === "bare"
        ? [STATE_E2E_BARE]
        : history.corruption === null && history.packs.e2e === "uncovered"
          ? [STATE_E2E_UNCOVERED]
          : history.corruption === null && history.packs.e2e === "disabled"
            ? [STATE_E2E_DISABLED]
            : [];
    if (history.corruption === null && history.packs.thinShell === "bare") {
      hit.push(STATE_THIN_SHELL_BARE);
    }
    if (history.corruption === null && history.packs.oracle === "disabled") {
      hit.push(STATE_ORACLE_DISABLED);
    }
    if (history.corruption === null && history.packs.fileSize === "bare") {
      hit.push(STATE_FILE_SIZE_BARE);
    }
    if (history.corruption !== null) {
      hit.push(corruptionState(history.corruption));
    } else if (
      Array.every(Record.values(history.packs), (mode) => mode === "full") &&
      history.core &&
      history.globs &&
      Array.some(history.members, (member) => member.zones && member.kind !== "ui") &&
      Array.some(history.members, (member) => member.allowedPaths)
    ) {
      hit.push(STATE_FULL);
    } else if (plainPacks(history).length === 1) {
      hit.push(history.core ? STATE_MINIMAL : STATE_BOUNDARIES);
    }
    return hit;
  },
  calibrations: [
    {
      name: "accepting a shared package that declares db fails",
      law: "decode",
      history: { constructed: "a config with db-on-shared is rejected" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "define"
            ? { ...observation, value: { accepted: true, config: {} } }
            : observation,
        ),
    },
    {
      name: "dropping an option from a decoded config fails",
      law: "decode",
      history: { constructed: "every kind with every pack and option decodes unchanged" },
      corrupt: (observations, history) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "define"
            ? {
                ...observation,
                value: {
                  accepted: true,
                  config: { ...plainConfig(history), packs: [{ pack: "core" }] },
                },
              }
            : observation,
        ),
    },
  ],
});
