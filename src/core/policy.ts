import { Array, Function, Option, Predicate, Record, String } from "effect";
import { CORE_RULE_META, customRuleMeta } from "./diagnostics.ts";
import type { CoreRuleId, DependencyField, PolicyFinding } from "./diagnostics.ts";
import { matchGlob, matchGlobWithin } from "./glob.ts";
import type { CustomRulesPack, DatabasePack, EffectPack, Pack } from "./packs.ts";
import { matchPackagePattern, packageNameOf } from "./patterns.ts";
import { ISOLATED_KINDS, SHELL_KINDS } from "./schema.ts";
import type {
  CompiledDatabase,
  CompiledPolicy,
  CompiledWorkspace,
  CustomRule,
  PlatformWorkspaceConfig,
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

export { strictOwnershipOf } from "./strict-ownership.ts";
export type { StrictOwnership } from "./strict-ownership.ts";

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

const SERVICE_ONLY_CALLERS: ReadonlySet<StarshipKind> = new Set(["service", "ui", "tooling"]);

const RUNTIME_MODULE = /^(?:node|bun):/;

const isDatabasePack = (pack: Pack): pack is DatabasePack => pack.pack === "database";

const isEffectPack = (pack: Pack): pack is EffectPack => pack.pack === "effect";

const isRulesPack = (pack: Pack): pack is CustomRulesPack => pack.pack === "rules";

function finding(rule: CoreRuleId, detail: string, file?: string): PolicyFinding {
  return file === undefined
    ? { rule, detail, meta: CORE_RULE_META[rule] }
    : { rule, file, detail, meta: CORE_RULE_META[rule] };
}

function compileDatabase(
  pack: DatabasePack,
  discovered: ReadonlyArray<DiscoveredWorkspaceSummary>,
): CompiledDatabase {
  const exports = Option.getOrUndefined(
    Array.findFirst(discovered, (workspace) => workspace.name === pack.package),
  )?.exports;
  const compiled: CompiledDatabase = {
    package: pack.package,
    schemaPrefix: pack.schemaPrefix ?? "schema/",
    runtimeSubpath: pack.runtimeSubpath ?? "runtime",
    allowedSubpaths: pack.allowedSubpaths ?? [],
  };
  return exports === undefined ? compiled : { ...compiled, exports };
}

export const compilePolicy: {
  (
    discovered: ReadonlyArray<DiscoveredWorkspaceSummary>,
  ): (config: StarshipConfig) => CompiledPolicy;
  (config: StarshipConfig, discovered: ReadonlyArray<DiscoveredWorkspaceSummary>): CompiledPolicy;
} = Function.dual(
  2,
  (
    config: StarshipConfig,
    discovered: ReadonlyArray<DiscoveredWorkspaceSummary>,
  ): CompiledPolicy => {
    const explicit = new Map(Record.toEntries(config.workspaces.packages));
    const globs = Record.toEntries(config.workspaces.globs ?? {});
    const resolved = Array.map(discovered, (workspace) => {
      const matched = Array.filter(globs, ([glob]) => matchGlob(glob, workspace.dir));
      const [only, ...others] = matched;
      const decl = explicit.get(workspace.name) ?? (others.length === 0 ? only?.[1] : undefined);
      return { workspace, matched, decl };
    });
    const database = Option.getOrUndefined(Array.findFirst(config.packs, isDatabasePack));
    const policy: CompiledPolicy = {
      workspaces: Array.flatMap(resolved, ({ workspace, decl }) =>
        decl === undefined ? [] : [{ ...decl, name: workspace.name, dir: workspace.dir }],
      ),
      unresolved: Array.flatMap(resolved, ({ workspace, matched, decl }) =>
        decl === undefined
          ? [
              {
                name: workspace.name,
                dir: workspace.dir,
                globs: Array.map(matched, ([glob]) => glob),
              },
            ]
          : [],
      ),
      stalePackages: Array.filter(
        [...explicit.keys()],
        (name) => !Array.some(discovered, (workspace) => workspace.name === name),
      ),
      unusedGlobs: Array.flatMap(globs, ([glob]) =>
        Array.some(discovered, (workspace) => matchGlob(glob, workspace.dir)) ? [] : [glob],
      ),
      ormPackages: database?.banOrmInShells ?? [],
      hosts: Option.getOrUndefined(Array.findFirst(config.packs, isEffectPack))?.hosts ?? [],
      rules: Option.getOrUndefined(Array.findFirst(config.packs, isRulesPack))?.rules ?? [],
    };
    return database === undefined
      ? policy
      : { ...policy, database: compileDatabase(database, discovered) };
  },
);

export const workspaceOf: {
  (name: string | undefined): (policy: CompiledPolicy) => CompiledWorkspace | undefined;
  (policy: CompiledPolicy, name: string | undefined): CompiledWorkspace | undefined;
} = Function.dual(
  2,
  (policy: CompiledPolicy, name: string | undefined): CompiledWorkspace | undefined =>
    Option.getOrUndefined(
      Array.findFirst(policy.workspaces, (workspace) => workspace.name === name),
    ),
);

type UiConfigured = { readonly ui?: UiWorkspaceConfig };

export function isUiLibrary({ ui }: UiConfigured): boolean {
  return ui !== undefined && "library" in ui;
}

export function uiServerOf({ ui }: UiConfigured): UiServerConfig | undefined {
  return ui === undefined || "library" in ui ? undefined : ui;
}

type PlatformConfigured = { readonly platform?: PlatformWorkspaceConfig };

export function isServiceOnly({ platform }: PlatformConfigured): boolean {
  return platform?.serviceOnly === true;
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
    : Array.flatMap(policy.workspaces, ({ name, db }) => {
        if (db === undefined) {
          return [];
        }
        const subpath = `./${database.schemaPrefix}${db}`;
        return Array.some(exports, (key) => matchGlob(key, subpath))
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
    ...Array.map(policy.unresolved, (workspace) =>
      workspace.globs.length === 0
        ? finding(
            "starship/undeclared-workspace",
            `${workspace.name} (${workspace.dir}) matches no "packages" entry and no "globs" entry`,
            `${workspace.dir}/package.json`,
          )
        : finding(
            "starship/ambiguous-glob",
            `${workspace.name} (${workspace.dir}) matches more than one glob: ${Array.join(workspace.globs, ", ")}`,
            `${workspace.dir}/package.json`,
          ),
    ),
    ...Array.map(policy.stalePackages, (name) =>
      finding(
        "starship/stale-workspace",
        `"packages" declares ${name}, but no workspace has that name`,
      ),
    ),
    ...Array.map(policy.unusedGlobs, (glob) =>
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
  return Array.some(selectors, (selector) =>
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
  return Array.some(
    waivers,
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
  return (
    allowed.includes(to.kind) &&
    (!isServiceOnly(to) || SERVICE_ONLY_CALLERS.has(from.kind) || isServiceOnly(from))
  );
}

const KIND_MATRIX_REASON =
  "dependencies point down service -> domain | vendor -> platform -> shared and ui -> ui library -> shared, and only tooling depends on a service or an app ui package";

const SERVICE_ONLY_REASON =
  "it declares platform: { serviceOnly: true }, so only service packages, the ui.serverPaths of a ui package whose ui.allowServer lists it, other serviceOnly platform packages, and tooling use it";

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
          `${from.name} (${from.kind}) must not use ${to.name} (${to.kind}); ${isServiceOnly(to) ? SERVICE_ONLY_REASON : KIND_MATRIX_REASON}`,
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
  const rule = Option.getOrUndefined(
    Array.findFirst(
      policy.rules,
      (candidate) =>
        !(dev && candidate.allowTests === true) &&
        selects(candidate.from, from.name, from.kind) &&
        denies(candidate.deny, target, targetKind),
    ),
  );
  return rule === undefined
    ? undefined
    : {
        rule: rule.id,
        detail: `${from.name} (${from.kind}) must not use ${target}`,
        meta: customRuleMeta(rule),
      };
}

export const evaluateDependency: {
  (input: DependencyInput): (policy: CompiledPolicy) => PolicyFinding | undefined;
  (policy: CompiledPolicy, input: DependencyInput): PolicyFinding | undefined;
} = Function.dual(
  2,
  (policy: CompiledPolicy, input: DependencyInput): PolicyFinding | undefined => {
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
  },
);

function subpathOf(specifier: string, name: string): string {
  return specifier === name
    ? ""
    : String.startsWith(`${name}/`)(specifier)
      ? String.slice(name.length + 1)(specifier)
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
    Array.some(database.allowedSubpaths, (allowed) => matchGlobWithin(allowed, subpath))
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

export const evaluateImport: {
  (input: ImportInput): (policy: CompiledPolicy) => PolicyFinding | undefined;
  (policy: CompiledPolicy, input: ImportInput): PolicyFinding | undefined;
} = Function.dual(2, (policy: CompiledPolicy, input: ImportInput): PolicyFinding | undefined => {
  const from = workspaceOf(policy, input.fromPackage);
  if (from === undefined || input.targetPackage === input.fromPackage) {
    return undefined;
  }
  const to = workspaceOf(policy, input.targetPackage);
  const server = Array.some(uiServerOf(from)?.serverPaths ?? [], (path) =>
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
});

export const evaluateAllowedPath: {
  (input: AllowedPathInput): (workspace: AllowedPathsWorkspace) => PolicyFinding | undefined;
  (workspace: AllowedPathsWorkspace, input: AllowedPathInput): PolicyFinding | undefined;
} = Function.dual(
  2,
  (workspace: AllowedPathsWorkspace, input: AllowedPathInput): PolicyFinding | undefined => {
    const allowed = workspace.allowedPaths;
    return allowed === undefined ||
      input.isTest ||
      Array.some(allowed, (path) => matchGlobWithin(path, input.fileRelative))
      ? undefined
      : finding(
          "starship/allowed-paths",
          `${input.fileRelative} is outside the allowedPaths of ${workspace.name}: ${Array.join(allowed, ", ")}`,
        );
  },
);
