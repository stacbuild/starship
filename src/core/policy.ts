import { Predicate } from "effect";
import { CORE_RULE_META, customRuleMeta } from "./diagnostics.ts";
import type { CoreRuleId, DependencyField, PolicyFinding } from "./diagnostics.ts";
import { matchGlob, matchGlobWithin } from "./glob.ts";
import type { CustomRulesPack, DatabasePack, EffectPack, OraclePack, Pack } from "./packs.ts";
import { matchPackagePattern, packageNameOf } from "./patterns.ts";
import { ISOLATED_KINDS, SHELL_KINDS, STRICT_KINDS } from "./schema.ts";
import type {
  CompiledDatabase,
  CompiledPolicy,
  CompiledWorkspace,
  CustomRule,
  RuleSelector,
  StarshipKind,
  UiServerConfig,
  UiWorkspaceConfig,
} from "./schema.ts";
import type { StarshipConfig } from "./starship.ts";

export type DiscoveredWorkspaceSummary = {
  readonly name: string;
  readonly dir: string;
  readonly exports?: ReadonlyArray<string>;
};

export type WaiverRecord = {
  readonly status: "active" | "inactive";
  readonly kind: "dag-edge" | "import";
  readonly from: string;
  readonly target: string;
};

export type DependencyInput = {
  readonly from: string;
  readonly to: string;
  readonly field: DependencyField;
  readonly waivers?: ReadonlyArray<WaiverRecord>;
};

export type AllowedPathsWorkspace = {
  readonly name: string;
  readonly allowedPaths?: ReadonlyArray<string> | undefined;
};

export type AllowedPathInput = {
  readonly fileRelative: string;
  readonly isTest: boolean;
};

export type StrictOwnership = {
  readonly exclude: ReadonlyArray<string>;
};

export type ImportInput = {
  readonly fromPackage: string;
  readonly fromFileRelative: string;
  readonly targetPackage?: string;
  readonly specifier: string;
  readonly isTest: boolean;
  readonly waivers?: ReadonlyArray<WaiverRecord>;
};

const DOWNWARD = {
  service: ["domain", "vendor", "platform", "shared"],
  ui: ["domain", "vendor", "platform", "shared"],
  domain: ["platform", "shared"],
  vendor: ["platform", "shared"],
  platform: ["platform", "shared"],
  shared: ["shared"],
  tooling: ["service", "ui", "domain", "vendor", "platform", "shared", "tooling"],
} satisfies { readonly [Kind in StarshipKind]: ReadonlyArray<StarshipKind> };

const LIBRARY_DOWNWARD: ReadonlyArray<StarshipKind> = ["shared"];

const RUNTIME_MODULE = /^(?:node|bun):/;

const isDatabasePack = (pack: Pack): pack is DatabasePack => pack.pack === "database";

const isEffectPack = (pack: Pack): pack is EffectPack => pack.pack === "effect";

const isRulesPack = (pack: Pack): pack is CustomRulesPack => pack.pack === "rules";

const isOraclePack = (pack: Pack): pack is OraclePack => pack.pack === "oracle";

function finding(rule: CoreRuleId, detail: string, file?: string): PolicyFinding {
  return file === undefined
    ? { rule, detail, meta: CORE_RULE_META[rule] }
    : { rule, file, detail, meta: CORE_RULE_META[rule] };
}

function compileDatabase(
  pack: DatabasePack,
  discovered: ReadonlyArray<DiscoveredWorkspaceSummary>,
): CompiledDatabase {
  const exports = discovered.find((workspace) => workspace.name === pack.package)?.exports;
  const compiled: CompiledDatabase = {
    package: pack.package,
    schemaPrefix: pack.schemaPrefix ?? "schema/",
    runtimeSubpath: pack.runtimeSubpath ?? "runtime",
    allowedSubpaths: pack.allowedSubpaths ?? [],
  };
  return exports === undefined ? compiled : { ...compiled, exports };
}

export function compilePolicy(
  config: StarshipConfig,
  discovered: ReadonlyArray<DiscoveredWorkspaceSummary>,
): CompiledPolicy {
  const explicit = new Map(Object.entries(config.workspaces.packages));
  const globs = Object.entries(config.workspaces.globs ?? {});
  const resolved = discovered.map((workspace) => {
    const matched = globs.filter(([glob]) => matchGlob(glob, workspace.dir));
    const [only, ...others] = matched;
    const decl = explicit.get(workspace.name) ?? (others.length === 0 ? only?.[1] : undefined);
    return { workspace, matched, decl };
  });
  const database = config.packs.find(isDatabasePack);
  const policy: CompiledPolicy = {
    workspaces: resolved.flatMap(({ workspace, decl }) =>
      decl === undefined ? [] : [{ ...decl, name: workspace.name, dir: workspace.dir }],
    ),
    unresolved: resolved.flatMap(({ workspace, matched, decl }) =>
      decl === undefined
        ? [{ name: workspace.name, dir: workspace.dir, globs: matched.map(([glob]) => glob) }]
        : [],
    ),
    stalePackages: [...explicit.keys()].filter(
      (name) => !discovered.some((workspace) => workspace.name === name),
    ),
    unusedGlobs: globs.flatMap(([glob]) =>
      discovered.some((workspace) => matchGlob(glob, workspace.dir)) ? [] : [glob],
    ),
    ormPackages: database?.banOrmInShells ?? [],
    hosts: config.packs.find(isEffectPack)?.hosts ?? [],
    rules: config.packs.find(isRulesPack)?.rules ?? [],
  };
  return database === undefined
    ? policy
    : { ...policy, database: compileDatabase(database, discovered) };
}

export function workspaceOf(
  policy: CompiledPolicy,
  name: string | undefined,
): CompiledWorkspace | undefined {
  return policy.workspaces.find((workspace) => workspace.name === name);
}

type UiConfigured = { readonly ui?: UiWorkspaceConfig };

export function isUiLibrary({ ui }: UiConfigured): boolean {
  return ui !== undefined && "library" in ui;
}

export function uiServerOf({ ui }: UiConfigured): UiServerConfig | undefined {
  return ui === undefined || "library" in ui ? undefined : ui;
}

function duplicateOwners(
  workspaces: ReadonlyArray<CompiledWorkspace>,
): ReadonlyArray<PolicyFinding> {
  const owners = new Map<string, CompiledWorkspace>();
  const findings: Array<PolicyFinding> = [];
  for (const workspace of workspaces) {
    const db = workspace.db;
    if (db === undefined) {
      continue;
    }
    const owner = owners.get(db);
    if (owner === undefined) {
      owners.set(db, workspace);
    } else {
      findings.push(
        finding(
          "starship/db-unique-owner",
          `${workspace.name} declares db slice "${db}", which ${owner.name} already owns`,
          `${workspace.dir}/package.json`,
        ),
      );
    }
  }
  return findings;
}

function databaseFindings(
  policy: CompiledPolicy,
  database: CompiledDatabase,
): ReadonlyArray<PolicyFinding> {
  const owner = workspaceOf(policy, database.package);
  if (owner === undefined) {
    return [
      finding(
        "starship/stale-workspace",
        `the database pack names ${database.package}, which is not a declared workspace`,
      ),
    ];
  }
  const exports = database.exports;
  return exports === undefined
    ? []
    : policy.workspaces.flatMap(({ name, db }) => {
        if (db === undefined) {
          return [];
        }
        const subpath = `./${database.schemaPrefix}${db}`;
        return exports.some((key) => matchGlob(key, subpath))
          ? []
          : [
              finding(
                "starship/db-missing-export",
                `${name} owns db slice "${db}", but ${database.package} exports no "${subpath}" subpath`,
                `${owner.dir}/package.json`,
              ),
            ];
      });
}

export function evaluateWorkspaces(policy: CompiledPolicy): ReadonlyArray<PolicyFinding> {
  const database = policy.database;
  return [
    ...policy.unresolved.map((workspace) =>
      workspace.globs.length === 0
        ? finding(
            "starship/undeclared-workspace",
            `${workspace.name} (${workspace.dir}) matches no "packages" entry and no "globs" entry`,
            `${workspace.dir}/package.json`,
          )
        : finding(
            "starship/ambiguous-glob",
            `${workspace.name} (${workspace.dir}) matches more than one glob: ${workspace.globs.join(", ")}`,
            `${workspace.dir}/package.json`,
          ),
    ),
    ...policy.stalePackages.map((name) =>
      finding(
        "starship/stale-workspace",
        `"packages" declares ${name}, but no workspace has that name`,
      ),
    ),
    ...policy.unusedGlobs.map((glob) =>
      finding("starship/unused-glob", `glob "${glob}" matches no workspace directory`),
    ),
    ...duplicateOwners(policy.workspaces),
    ...(database === undefined ? [] : databaseFindings(policy, database)),
  ];
}

function selects(selector: RuleSelector, name: string, kind: StarshipKind | undefined): boolean {
  return Predicate.isString(selector)
    ? selector === name
    : kind !== undefined && selector.kind.includes(kind);
}

function denies(deny: CustomRule["deny"], target: string, kind: StarshipKind | undefined): boolean {
  const selectors = Predicate.isString(deny) || "kind" in deny ? [deny] : deny;
  return selectors.some((selector) =>
    Predicate.isString(selector)
      ? matchPackagePattern(selector, target)
      : selects(selector, target, kind),
  );
}

function waived(
  waivers: ReadonlyArray<WaiverRecord> = [],
  kind: WaiverRecord["kind"],
  from: string,
  target: string,
): boolean {
  return waivers.some(
    (waiver) =>
      waiver.status === "active" &&
      waiver.kind === kind &&
      waiver.from === from &&
      waiver.target === target,
  );
}

function pointsDown(from: CompiledWorkspace, to: CompiledWorkspace): boolean {
  if (isUiLibrary(to)) {
    return from.kind === "ui" || from.kind === "tooling";
  }
  const allowed: ReadonlyArray<StarshipKind> = isUiLibrary(from)
    ? LIBRARY_DOWNWARD
    : DOWNWARD[from.kind];
  return allowed.includes(to.kind);
}

function edgeFinding(
  policy: CompiledPolicy,
  from: CompiledWorkspace,
  to: CompiledWorkspace,
  dev: boolean,
  server: boolean,
): PolicyFinding | undefined {
  if (to.kind === "tooling") {
    return dev || from.kind === "tooling"
      ? undefined
      : finding(
          "starship/tooling-no-prod-import",
          `${from.name} (${from.kind}) may use tooling package ${to.name} only from devDependencies or test files`,
        );
  }
  if (!pointsDown(from, to)) {
    return ISOLATED_KINDS.includes(from.kind) && ISOLATED_KINDS.includes(to.kind)
      ? finding(
          "starship/domain-vendor-isolation",
          `${from.name} (${from.kind}) must not use ${to.name} (${to.kind}); only a service composes domain and vendor packages`,
        )
      : finding(
          "starship/kind-matrix",
          `${from.name} (${from.kind}) must not use ${to.name} (${to.kind}); dependencies point down service -> domain | vendor -> platform -> shared and ui -> ui library -> shared, and only tooling depends on a service or an app ui package`,
        );
  }
  if (
    from.kind === "ui" &&
    to.kind !== "shared" &&
    to.kind !== "ui" &&
    !(server && uiServerOf(from)?.allowServer.includes(to.name) === true)
  ) {
    return finding(
      "starship/ui-browser-boundary",
      `${from.name} (ui) may use ${to.name} (${to.kind}) only from its ui.serverPaths, and only when ui.allowServer lists it`,
    );
  }
  if (
    policy.database?.package === to.name &&
    from.db === undefined &&
    ISOLATED_KINDS.includes(from.kind)
  ) {
    return finding(
      "starship/db-owner-required",
      `${from.name} (${from.kind}) owns no db slice, so it must not use database package ${to.name}`,
    );
  }
  return to.wire === true &&
    !SHELL_KINDS.includes(from.kind) &&
    from.kind !== "tooling" &&
    from.wire !== true
    ? finding(
        "starship/wire-isolation",
        `${from.name} (${from.kind}) must not use wire package ${to.name}; only service, ui, tooling, and wire packages import the wire contract`,
      )
    : undefined;
}

function customFinding(
  policy: CompiledPolicy,
  from: CompiledWorkspace,
  target: string,
  targetKind: StarshipKind | undefined,
  dev: boolean,
): PolicyFinding | undefined {
  const rule = policy.rules.find(
    (candidate) =>
      !(dev && candidate.allowTests === true) &&
      selects(candidate.from, from.name, from.kind) &&
      denies(candidate.deny, target, targetKind),
  );
  return rule === undefined
    ? undefined
    : {
        rule: rule.id,
        detail: `${from.name} (${from.kind}) must not use ${target}`,
        meta: customRuleMeta(rule),
      };
}

export function evaluateDependency(
  policy: CompiledPolicy,
  input: DependencyInput,
): PolicyFinding | undefined {
  const from = workspaceOf(policy, input.from);
  if (from === undefined) {
    return undefined;
  }
  const to = workspaceOf(policy, input.to);
  const dev = input.field === "devDependencies";
  const found =
    (to === undefined ? undefined : edgeFinding(policy, from, to, dev, true)) ??
    customFinding(policy, from, input.to, to?.kind, dev);
  return found === undefined || waived(input.waivers, "dag-edge", input.from, input.to)
    ? undefined
    : { ...found, edge: { from: input.from, to: input.to, field: input.field } };
}

function subpathOf(specifier: string, name: string): string {
  return specifier === name
    ? ""
    : specifier.startsWith(`${name}/`)
      ? specifier.slice(name.length + 1)
      : specifier;
}

function databaseImportFinding(
  policy: CompiledPolicy,
  from: CompiledWorkspace,
  to: CompiledWorkspace,
  input: ImportInput,
): PolicyFinding | undefined {
  const database = policy.database;
  if (database === undefined || database.package !== to.name) {
    return undefined;
  }
  const subpath = subpathOf(input.specifier, to.name);
  if (matchGlobWithin(database.runtimeSubpath, subpath)) {
    return input.isTest ||
      SHELL_KINDS.includes(from.kind) ||
      from.kind === "tooling" ||
      policy.hosts.includes(from.name)
      ? undefined
      : finding(
          "starship/db-runtime-subpath",
          `${from.name} (${from.kind}) must not import ${input.specifier}; only services, ui packages, Effect hosts, tooling, and tests open database connections`,
        );
  }
  const db = from.db;
  return db === undefined ||
    subpath === "" ||
    matchGlobWithin(`${database.schemaPrefix}${db}`, subpath) ||
    database.allowedSubpaths.some((allowed) => matchGlobWithin(allowed, subpath))
    ? undefined
    : finding(
        "starship/db-slice-isolation",
        `${from.name} owns db slice "${db}" and must not import ${input.specifier}`,
      );
}

function runtimeImportFinding(
  policy: CompiledPolicy,
  from: CompiledWorkspace,
  input: ImportInput,
): PolicyFinding | undefined {
  if (input.isTest) {
    return undefined;
  }
  if (from.kind === "shared" && RUNTIME_MODULE.test(input.specifier)) {
    return finding(
      "starship/shared-browser-safe",
      `shared package ${from.name} must stay browser-safe, so it must not import ${input.specifier}`,
    );
  }
  return SHELL_KINDS.includes(from.kind) &&
    policy.ormPackages.includes(packageNameOf(input.specifier))
    ? finding(
        "starship/db-no-orm-in-shells",
        `${from.name} (${from.kind}) must not import ${input.specifier}; queries live in the domain that owns the data`,
      )
    : undefined;
}

export function evaluateImport(
  policy: CompiledPolicy,
  input: ImportInput,
): PolicyFinding | undefined {
  const from = workspaceOf(policy, input.fromPackage);
  if (from === undefined || input.targetPackage === input.fromPackage) {
    return undefined;
  }
  const to = workspaceOf(policy, input.targetPackage);
  const server = (uiServerOf(from)?.serverPaths ?? []).some((path) =>
    matchGlobWithin(path, input.fromFileRelative),
  );
  const found =
    runtimeImportFinding(policy, from, input) ??
    (to === undefined
      ? undefined
      : (edgeFinding(policy, from, to, input.isTest, server) ??
        databaseImportFinding(policy, from, to, input))) ??
    customFinding(
      policy,
      from,
      input.targetPackage ?? packageNameOf(input.specifier),
      to?.kind,
      input.isTest,
    );
  return found === undefined || waived(input.waivers, "import", input.fromPackage, input.specifier)
    ? undefined
    : found;
}

export function strictOwnershipOf(
  config: StarshipConfig,
  workspace: { readonly name: string; readonly kind: StarshipKind },
): StrictOwnership | undefined {
  const oracle = config.packs.find(isOraclePack);
  if (oracle === undefined) {
    return undefined;
  }
  if (STRICT_KINDS.includes(workspace.kind)) {
    return { exclude: [] };
  }
  const selecting = (oracle.strict ?? []).filter(
    (rule) =>
      rule.packages?.includes(workspace.name) === true ||
      rule.kind?.includes(workspace.kind) === true,
  );
  return selecting.length === 0
    ? undefined
    : { exclude: [...new Set(selecting.flatMap((rule) => rule.exclude ?? []))] };
}

export function evaluateAllowedPath(
  workspace: AllowedPathsWorkspace,
  input: AllowedPathInput,
): PolicyFinding | undefined {
  const allowed = workspace.allowedPaths;
  return allowed === undefined ||
    input.isTest ||
    allowed.some((path) => matchGlobWithin(path, input.fileRelative))
    ? undefined
    : finding(
        "starship/allowed-paths",
        `${input.fileRelative} is outside the allowedPaths of ${workspace.name}: ${allowed.join(", ")}`,
      );
}
