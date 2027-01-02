import { Array, Function, Option, Predicate, Schema } from "effect";
import type { CustomRule, RuleMeta } from "./schema.ts";

export const CoreRuleId = Schema.Literals([
  "starship/kind-matrix",
  "starship/domain-vendor-isolation",
  "starship/db-owner-required",
  "starship/db-slice-isolation",
  "starship/db-unique-owner",
  "starship/db-missing-export",
  "starship/db-runtime-subpath",
  "starship/db-no-orm-in-shells",
  "starship/ui-browser-boundary",
  "starship/wire-isolation",
  "starship/shared-browser-safe",
  "starship/domain-no-fetch",
  "starship/tooling-no-prod-import",
  "starship/import-zone",
  "starship/allowed-paths",
  "starship/undeclared-workspace",
  "starship/stale-workspace",
  "starship/unused-glob",
  "starship/ambiguous-glob",
  "starship/features-from",
  "starship/cycle",
  "starship/shadowed-zone",
  "starship/tsconfig-missing",
  "starship/tsconfig-unresolved",
  "starship/tsconfig-floor",
  "starship/tsconfig-effect-plugin",
]);

export type CoreRuleId = typeof CoreRuleId.Type;

export const CORE_RULE_IDS: ReadonlyArray<CoreRuleId> = CoreRuleId.literals;

export type DependencyField =
  "dependencies" | "devDependencies" | "peerDependencies" | "optionalDependencies";

export type PolicyEdge = {
  readonly from: string;
  readonly to: string;
  readonly field: DependencyField;
};

export type PolicyFinding = {
  readonly rule: string;
  readonly file?: string;
  readonly detail: string;
  readonly meta: RuleMeta;
  readonly edge?: PolicyEdge;
};

export const CORE_RULE_META = {
  "starship/kind-matrix": {
    id: "starship/kind-matrix",
    why: "Dependencies point down service -> domain | vendor -> platform -> shared and ui -> ui library -> shared, and only tooling depends on a service or an app ui package, so a change to a lower layer never has to know about the layers above it. A platform package that declares platform: { serviceOnly: true } serves only service packages, ui server paths, tooling, and other serviceOnly platform packages, so retries and error reporting stay out of domain code.",
    ways: [
      { safety: "care", text: "Move the code both packages need into a package of a lower kind." },
      {
        safety: "care",
        text: "Invert the dependency: the lower package declares a port and the service wires it.",
      },
      { safety: "person", text: "Ask the owner whether the package has the right kind." },
    ],
    example: {
      finding: "@acme/model (shared) depends on @acme/db (platform)",
      fixed: "@acme/db depends on @acme/model, and @acme/model keeps only pure values.",
    },
  },
  "starship/domain-vendor-isolation": {
    id: "starship/domain-vendor-isolation",
    why: "Domain and vendor packages are independent units: only a service composes them, so each can change, test, and deploy without its siblings.",
    ways: [
      {
        safety: "care",
        text: "Declare a port in the calling package and let the service wire the sibling into it.",
      },
      {
        safety: "care",
        text: "Move the shared values into a shared package both siblings may use.",
      },
      {
        safety: "person",
        text: "Ask the owner to record a sunset waiver while the edge is retired.",
      },
    ],
    example: {
      finding: "@acme/orders (domain) imports @acme/payments-api (vendor)",
      fixed:
        "@acme/orders declares a PaymentsPort, and the service provides a layer built on @acme/payments-api.",
    },
  },
  "starship/db-owner-required": {
    id: "starship/db-owner-required",
    why: "Only domain and vendor packages that own a database slice may reach the database package, so every table has one owner.",
    ways: [
      { safety: "care", text: "Declare the package's own slice with db in starship.config.ts." },
      { safety: "care", text: "Call the domain that owns the data instead of the database." },
    ],
    example: {
      finding: "@acme/catalog (domain, no db) depends on @acme/db",
      fixed: '"@acme/catalog": { kind: "domain", db: "catalog" } in starship.config.ts',
    },
  },
  "starship/db-slice-isolation": {
    id: "starship/db-slice-isolation",
    why: "A package that owns a database slice reads and writes only its own tables, so a schema change has exactly one owner to review it.",
    ways: [
      {
        safety: "safe",
        text: "Import the package's own schema slice or the database package root.",
      },
      { safety: "care", text: "Call the owning domain's public API for data in another slice." },
    ],
    example: {
      finding: '@acme/orders (db "orders") imports @acme/db/schema/catalog',
      fixed: "@acme/orders calls @acme/catalog through a port the service wires.",
    },
  },
  "starship/db-unique-owner": {
    id: "starship/db-unique-owner",
    why: "Each database slice has one owning package, so ownership of every table stays unambiguous.",
    ways: [
      { safety: "care", text: "Give each package its own db slice name." },
      {
        safety: "person",
        text: "Ask the owners which package keeps the slice, and merge or split the packages.",
      },
    ],
    example: {
      finding: '@acme/orders and @acme/billing both declare db "orders"',
      fixed: '@acme/billing declares db "billing" and owns its own tables.',
    },
  },
  "starship/db-missing-export": {
    id: "starship/db-missing-export",
    why: "A declared database slice must exist as a subpath export of the database package, or its owner cannot import its own schema.",
    ways: [
      { safety: "safe", text: "Add the slice's schema subpath to the database package's exports." },
      { safety: "care", text: "Fix the db slice name in starship.config.ts." },
    ],
    example: {
      finding: '@acme/orders declares db "orders", but @acme/db exports no "./schema/orders"',
      fixed: '"./schema/orders": "./src/schema/orders.ts" in the exports of @acme/db',
    },
  },
  "starship/db-runtime-subpath": {
    id: "starship/db-runtime-subpath",
    why: "Only composition roots, Effect hosts, tooling, and tests open database connections, so domain code stays transport-neutral and testable.",
    ways: [
      {
        safety: "safe",
        text: "Depend on the database service and let the service provide its layer.",
      },
      {
        safety: "care",
        text: "Move the connection wiring into the service or an Effect host package.",
      },
    ],
    example: {
      finding: "@acme/orders imports @acme/db/runtime",
      fixed:
        "@acme/orders requires the Database service, and the service provides the runtime layer.",
    },
  },
  "starship/db-no-orm-in-shells": {
    id: "starship/db-no-orm-in-shells",
    why: "Services and ui packages are shells; queries live in the domain that owns the data, so a shell never bypasses domain rules.",
    ways: [
      { safety: "safe", text: "Keep ORM imports in test files only." },
      { safety: "care", text: "Move the query into the domain package that owns the table." },
      {
        safety: "care",
        text: "For local-first browser storage, return pure { sql, params } query plans from a shared package and run them through a thin worker executor.",
      },
    ],
    example: {
      finding: "@acme/api imports drizzle-orm",
      fixed: "@acme/api calls @acme/orders, which runs the query.",
    },
  },
  "starship/wire-isolation": {
    id: "starship/wire-isolation",
    why: "A wire package holds the external HTTP, MCP, or event contract that shells expose; packages below service and ui, and non-wire shared packages, stay decoupled from it so domain and model code can change without breaking clients.",
    ways: [
      {
        safety: "safe",
        text: "Import the shared value or schema from a non-wire shared model package instead.",
      },
      {
        safety: "care",
        text: "Return a plain domain or model value and map it to the wire contract inside the service or ui shell.",
      },
    ],
    example: {
      finding: "@acme/orders (domain) depends on @acme/wire (wire)",
      fixed:
        "@acme/orders imports shared types from @acme/model, and @acme/api maps results to @acme/wire.",
    },
  },
  "starship/ui-browser-boundary": {
    id: "starship/ui-browser-boundary",
    why: "Browser modules ship to users, so a ui package's browser files import only shared and ui library packages, and only its server paths import the packages its ui.allowServer lists.",
    ways: [
      { safety: "safe", text: "Import the browser-safe values from a shared package." },
      { safety: "care", text: "Move the import into a file under the package's ui.serverPaths." },
      { safety: "person", text: "Ask the owner to add the package to ui.allowServer." },
    ],
    example: {
      finding: "apps/web/src/routes/index.tsx imports @acme/db",
      fixed:
        "apps/web/src/server/orders.ts imports the domain, and the route calls the server function.",
    },
  },
  "starship/shared-browser-safe": {
    id: "starship/shared-browser-safe",
    why: "Shared packages run in every runtime, including the browser, so they never import Node or Bun runtime modules outside tests.",
    ways: [
      { safety: "safe", text: "Use a web-standard API, or take the value as a parameter." },
      { safety: "care", text: "Move the runtime-specific code into a platform package." },
    ],
    example: {
      finding: '@acme/model imports "node:crypto"',
      fixed: "@acme/model uses globalThis.crypto.randomUUID().",
    },
  },
  "starship/domain-no-fetch": {
    id: "starship/domain-no-fetch",
    why: "Domain packages stay transport-neutral; external HTTP belongs in a vendor package behind a service.",
    ways: [
      { safety: "care", text: "Call a vendor package's service instead of fetch." },
      { safety: "care", text: "Move the HTTP call into a new vendor package." },
    ],
    example: {
      finding: '@acme/orders calls fetch("https://payments.example")',
      fixed:
        "@acme/orders requires PaymentsPort, and the service provides it from a vendor package.",
    },
  },
  "starship/tooling-no-prod-import": {
    id: "starship/tooling-no-prod-import",
    why: "Tooling serves development and operations, so production code never depends on it and it never ships to users.",
    ways: [
      {
        safety: "safe",
        text: "Move the dependency to devDependencies and use it only from tests.",
      },
      { safety: "care", text: "Move the code production needs out of the tooling package." },
    ],
    example: {
      finding: "@acme/orders depends on @acme/test-kit in dependencies",
      fixed: "@acme/orders lists @acme/test-kit in devDependencies and imports it only from tests.",
    },
  },
  "starship/import-zone": {
    id: "starship/import-zone",
    why: "Zones keep a package's internal layers apart, so a component never reaches into code its zone must not know about.",
    ways: [
      { safety: "care", text: "Move the shared code into a zone both sides may import." },
      {
        safety: "care",
        text: "Pass the value in from the caller, as a parameter, a prop, or a Layer, instead of importing it.",
      },
      { safety: "person", text: "Ask the owner to change the zone's allowZones or denyZones." },
    ],
    example: {
      finding: 'src/components/cart.tsx in zone "components" imports src/server/db.ts',
      fixed: "src/components/cart.tsx receives the data as a prop from its route.",
    },
  },
  "starship/allowed-paths": {
    id: "starship/allowed-paths",
    why: "A workspace that declares allowedPaths keeps each linted file under one of them, so new code lands only in the layers its layout names; test files follow the code they test and are exempt.",
    ways: [
      {
        safety: "care",
        text: "Move the file under the allowed path of the layer it belongs to, and split it first when it holds code for more than one layer.",
      },
      {
        safety: "person",
        text: "Ask the owner to list the path, such as a root config file, in allowedPaths.",
      },
    ],
    example: {
      finding:
        "src/util.ts is outside the allowedPaths of @acme/api: src/index.ts, src/handlers/**",
      fixed: "the helper moves to src/handlers/util.ts",
    },
  },
  "starship/undeclared-workspace": {
    id: "starship/undeclared-workspace",
    why: "Every workspace has a declared kind, so the architecture checks never skip a package.",
    ways: [
      { safety: "safe", text: "Add the package under packages in starship.config.ts." },
      { safety: "safe", text: "Add a glob under globs that matches its directory." },
    ],
    example: {
      finding: "packages/search (@acme/search) matches no packages or globs entry",
      fixed: '"@acme/search": { kind: "domain" } in starship.config.ts',
    },
  },
  "starship/stale-workspace": {
    id: "starship/stale-workspace",
    why: "Configuration names only packages that exist, so a rename or deletion never leaves a silent, dead rule.",
    ways: [
      { safety: "safe", text: "Remove the entry, or rename it to the package's current name." },
    ],
    example: {
      finding: 'packages declares "@acme/legacy", but no workspace has that name',
      fixed: 'the "@acme/legacy" entry is removed from starship.config.ts',
    },
  },
  "starship/unused-glob": {
    id: "starship/unused-glob",
    why: "Every glob matches at least one workspace directory, so a moved directory never leaves a silent, dead rule.",
    ways: [{ safety: "safe", text: "Remove the glob, or point it at the directory that moved." }],
    example: {
      finding: 'glob "libs/*" matches no workspace directory',
      fixed: 'the glob is "packages/*", where the workspaces now live',
    },
  },
  "starship/ambiguous-glob": {
    id: "starship/ambiguous-glob",
    why: "A workspace's kind comes from one declaration, so two matching globs never disagree about it.",
    ways: [
      { safety: "safe", text: "Declare the package under packages, which wins over globs." },
      { safety: "care", text: "Narrow the globs so only one matches the directory." },
    ],
    example: {
      finding: 'tooling/ci matches globs "tooling/*" and "tooling/**"',
      fixed: 'only "tooling/**" remains in globs',
    },
  },
  "starship/features-from": {
    id: "starship/features-from",
    why: "featuresFrom lets the laws of one workspace use the features of another workspace's GLOSSARY.md. It names a declared workspace that lists its own features, so every law reaches its feature list in one step.",
    ways: [
      {
        safety: "safe",
        text: "Name the workspace whose GLOSSARY.md holds the features, and never one that has featuresFrom itself.",
      },
      {
        safety: "safe",
        text: "Remove featuresFrom when the workspace lists features in its own GLOSSARY.md.",
      },
    ],
    example: {
      finding: "@acme/ids has featuresFrom @acme/model, which has featuresFrom @acme/accounts",
      fixed:
        '"@acme/ids": { kind: "shared", featuresFrom: "@acme/accounts" } in starship.config.ts',
    },
  },
  "starship/cycle": {
    id: "starship/cycle",
    why: "Production dependencies form a DAG, so every package can build, test, and change without its dependents.",
    ways: [
      { safety: "care", text: "Move the code both packages need into a package of a lower kind." },
      { safety: "person", text: "Ask the owners which edge to remove." },
    ],
    example: {
      finding: "production dependency cycle: @acme/a -> @acme/b -> @acme/a",
      fixed: "@acme/a and @acme/b both depend on @acme/common.",
    },
  },
  "starship/shadowed-zone": {
    id: "starship/shadowed-zone",
    why: "A file belongs to the first zone in declaration order that holds it, so a zone path an earlier zone already holds never applies and its import rules silently do nothing.",
    ways: [
      { safety: "safe", text: "Move the more specific zone above the broader one." },
      { safety: "care", text: "Merge the two zones into one zone with both paths." },
    ],
    example: {
      finding:
        '"@acme/app": zone "device" path "src/web/device" is never reached: zone "web" path "src/web" comes first',
      fixed: 'zone "device" is declared before zone "web" in starship.config.ts',
    },
  },
  "starship/tsconfig-missing": {
    id: "starship/tsconfig-missing",
    why: "Every workspace that holds TypeScript files has its own tsconfig.json, so those files typecheck under the strict floor instead of an editor's defaults.",
    ways: [
      {
        safety: "safe",
        text: 'Add a tsconfig.json that extends @stacbuild/starship/tsconfig.json and lists the package\'s runtime types (for example "types": ["bun"]).',
      },
      {
        safety: "care",
        text: "Extend the repository's shared base tsconfig if it keeps the floor.",
      },
    ],
    example: {
      finding: "@acme/search holds TypeScript files but has no packages/search/tsconfig.json",
      fixed: 'packages/search/tsconfig.json extends "@stacbuild/starship/tsconfig.json"',
    },
  },
  "starship/tsconfig-unresolved": {
    id: "starship/tsconfig-unresolved",
    why: "A tsconfig whose extends chain cannot be read gives TypeScript options nobody can check, so the floor cannot vouch for it.",
    ways: [
      { safety: "safe", text: "Fix the extends path, or install the package it names." },
      {
        safety: "care",
        text: "Break the extends cycle so each file extends a base, never itself.",
      },
    ],
    example: {
      finding: 'apps/web/tsconfig.json extends "@acme/tsconfig/base.json", which does not resolve',
      fixed: "@acme/tsconfig is a devDependency of apps/web, so the extends target resolves",
    },
  },
  "starship/tsconfig-floor": {
    id: "starship/tsconfig-floor",
    why: "Strict type checking is the floor every workspace builds on, so a weakened flag lets unsound code typecheck where the rest of the repository rejects it.",
    ways: [
      { safety: "safe", text: "Remove the override, or set the flag to true." },
      { safety: "care", text: "Fix the type errors the flag reports once it is on." },
      {
        safety: "person",
        text: "Ask the owner to list the flag in Starship.tsconfig({ relax }) with a sunset.",
      },
    ],
    example: {
      finding:
        "packages/legacy/tsconfig.json: noUncheckedIndexedAccess resolves to false, set in packages/legacy/tsconfig.json",
      fixed:
        "the override is gone, so the flag resolves to true from @stacbuild/starship/tsconfig.json",
    },
  },
  "starship/tsconfig-effect-plugin": {
    id: "starship/tsconfig-effect-plugin",
    why: "With Starship.effect(), every tsconfig runs @effect/language-service with all required rules at error severity and exit-code flags enabled, so Effect diagnostics gate the build.",
    ways: [
      {
        safety: "safe",
        text: "Extend @stacbuild/starship/effect/tsconfig.json (or @stacbuild/starship/effect/tsconfig.hybrid.json for ui and tooling packages).",
      },
      {
        safety: "care",
        text: "Remove any plugin flags, diagnosticSeverity entries, or overrides that disable diagnostics or weaken required rules below error. An override whose include globs all end in a test or testkit suffix, such as **/*.test.ts, may still turn off strictEffectProvide and asyncFunction.",
      },
    ],
    example: {
      finding:
        "apps/api/tsconfig.json: plugins is unset: @effect/language-service no @effect/language-service plugin is configured",
      fixed: 'apps/api/tsconfig.json extends "@stacbuild/starship/effect/tsconfig.json"',
    },
  },
} satisfies { readonly [Id in CoreRuleId]: RuleMeta };

const isCoreRuleId = Schema.is(CoreRuleId);

export function customRuleMeta(rule: CustomRule): RuleMeta {
  return rule.example === undefined
    ? { id: rule.id, why: rule.why, ways: rule.ways }
    : { id: rule.id, why: rule.why, ways: rule.ways, example: rule.example };
}

export const lookupRuleMeta: {
  (customRules?: ReadonlyArray<CustomRule>): (ruleId: string) => RuleMeta | undefined;
  (ruleId: string, customRules?: ReadonlyArray<CustomRule>): RuleMeta | undefined;
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  (ruleId: string, customRules: ReadonlyArray<CustomRule> = []): RuleMeta | undefined => {
    if (isCoreRuleId(ruleId)) {
      return CORE_RULE_META[ruleId];
    }
    const custom = Option.getOrUndefined(
      Array.findFirst(customRules, (rule) => rule.id === ruleId),
    );
    return custom === undefined ? undefined : customRuleMeta(custom);
  },
);

export const formatOxlintMessage: {
  (meta: RuleMeta): (detail: string) => string;
  (detail: string, meta: RuleMeta): string;
} = Function.dual(2, (detail: string, meta: RuleMeta): string => {
  const [way] = meta.ways;
  return `${detail} [${way.safety}] ${way.text} (run \`starship explain ${meta.id}\`)`;
});

function explanationLines(meta: RuleMeta): ReadonlyArray<string> {
  return [
    `  why: ${meta.why}`,
    "  fix:",
    ...Array.map(meta.ways, (way) => `    [${way.safety}] ${way.text}`),
    ...(meta.example === undefined
      ? []
      : ["  example:", `    finding: ${meta.example.finding}`, `    fixed: ${meta.example.fixed}`]),
  ];
}

export function formatRuleExplanation(meta: RuleMeta): string {
  return Array.join([meta.id, ...explanationLines(meta)], "\n");
}

export function formatCliFinding(finding: PolicyFinding): string {
  return Array.join(
    [
      `${finding.rule}: ${finding.detail}`,
      ...(finding.file === undefined ? [] : [`  file: ${finding.file}`]),
      ...explanationLines(finding.meta),
      `  explain: starship explain ${finding.meta.id}`,
    ],
    "\n",
  );
}
