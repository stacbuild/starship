import { Array, Predicate, Record, Result, Schema } from "effect";
import type {
  CompiledPolicy,
  CompiledWorkspace,
  CustomRule,
  DenySelector,
  Pack,
  StarshipConfig,
  WorkspaceDecl,
} from "../core/index.ts";
import { compilePolicy, evaluateImport, Starship } from "../core/index.ts";
import { discoverWorkspaces, loadStarshipConfig, STARSHIP_CONFIG_FILE } from "../dag/index.ts";
import { E2E_INTERNAL_KINDS } from "../lint/rules/e2e.ts";
import type { CliResult } from "./result.ts";

type Variant = {
  readonly label: string;
  readonly declared: string;
  readonly decl: WorkspaceDecl;
  readonly e2e?: true;
};

type Reach = "always" | "server" | "dev" | "never";

const SERVER_PATH = "src/server";

const UI_APP = "ui (app)";

const VARIANTS: ReadonlyArray<Variant> = [
  { label: "shared", declared: 'kind: "shared"', decl: { kind: "shared" } },
  { label: "wire", declared: 'kind: "shared", wire: true', decl: { kind: "shared", wire: true } },
  { label: "platform", declared: 'kind: "platform"', decl: { kind: "platform" } },
  {
    label: "platform (serviceOnly)",
    declared: 'kind: "platform", platform: { serviceOnly: true }',
    decl: { kind: "platform", platform: { serviceOnly: true } },
  },
  { label: "vendor", declared: 'kind: "vendor"', decl: { kind: "vendor" } },
  { label: "domain", declared: 'kind: "domain"', decl: { kind: "domain" } },
  { label: "service", declared: 'kind: "service"', decl: { kind: "service" } },
  {
    label: UI_APP,
    declared: 'kind: "ui", ui: { serverPaths, allowServer } when it has a server',
    decl: { kind: "ui" },
  },
  {
    label: "ui (library)",
    declared: 'kind: "ui", ui: { library: true }',
    decl: { kind: "ui", ui: { library: true } },
  },
  {
    label: "e2e",
    declared: 'kind: "tooling", listed in Starship.e2e({ workspaces })',
    decl: { kind: "tooling" },
    e2e: true,
  },
  { label: "tooling", declared: 'kind: "tooling"', decl: { kind: "tooling" } },
];

const sourceName = (index: number): string => `@from/k${index}`;

const targetName = (index: number): string => `@to/k${index}`;

function matrixPolicy(): CompiledPolicy {
  const targets = Array.map(VARIANTS, (_variant, index) => targetName(index));
  const packages = Array.flatMap(
    VARIANTS,
    ({ label, decl }, index): Array<[string, WorkspaceDecl]> => [
      [
        sourceName(index),
        label === UI_APP
          ? { ...decl, ui: { serverPaths: [SERVER_PATH], allowServer: targets } }
          : decl,
      ],
      [targetName(index), decl],
    ],
  );
  return compilePolicy(
    Starship.define({
      workspaces: { packages: Record.fromEntries(packages) },
      packs: [Starship.boundaries()],
    }),
    Array.map(packages, ([name]) => ({ name, dir: name })),
  );
}

function reachOf(policy: CompiledPolicy, from: number, to: number): Reach {
  const target = VARIANTS[to];
  if (VARIANTS[from]?.e2e === true && target !== undefined) {
    return E2E_INTERNAL_KINDS.has(target.decl.kind) ? "never" : "always";
  }
  const passes = (fromFileRelative: string, isTest: boolean): boolean =>
    evaluateImport(policy, {
      fromPackage: sourceName(from),
      fromFileRelative,
      targetPackage: targetName(to),
      specifier: targetName(to),
      isTest,
    }) === undefined;
  if (passes("src/index.ts", false)) {
    return "always";
  }
  if (passes(`${SERVER_PATH}/index.ts`, false)) {
    return "server";
  }
  return passes("src/index.ts", true) ? "dev" : "never";
}

function reachList(reach: (index: number) => Reach): string {
  const entries = Array.flatMap(VARIANTS, ({ label }, index) => {
    const found = reach(index);
    return found === "never" ? [] : [found === "always" ? label : `${label} [${found}]`];
  });
  return entries.length === 0 ? "nothing" : Array.join(entries, ", ");
}

function matrixLines(): ReadonlyArray<string> {
  const policy = matrixPolicy();
  return [
    "Kind dependency matrix",
    "  [server]  only from files under ui.serverPaths, and only a package that ui.allowServer lists",
    "  [dev]     only from devDependencies and test files",
    ...Array.flatMap(VARIANTS, ({ label, declared }, index) => [
      "",
      `${label}: { ${declared} }`,
      `  may use:  ${reachList((to) => reachOf(policy, index, to))}`,
      `  used by:  ${reachList((from) => reachOf(policy, from, index))}`,
    ]),
    "",
    "Server-only packages",
    "  - Browser files of a ui package import only shared, wire, and ui library packages.",
    "  - Files under ui.serverPaths also import the domain, vendor, and platform packages that ui.allowServer lists.",
    "  - A ui package without ui.serverPaths, and every ui library, has browser files only.",
    "  - platform: { serviceOnly: true } keeps a reporter or a worker runtime out of domain, vendor, shared, and other platform packages, in tests and devDependencies too.",
  ];
}

const encodeJson = Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown));

function packageLine(workspace: CompiledWorkspace, e2e: ReadonlySet<string>): string {
  const { name, dir, kind, db, ui, platform, vendor, domain, shared, wire, targets } = workspace;
  const modifiers = Record.filter(
    { db, ui, platform, vendor, domain, shared, wire, targets },
    (value) => value !== undefined,
  );
  return Array.join(
    [
      `  ${name} (${dir}): ${kind}`,
      ...(e2e.has(name) ? ["e2e"] : []),
      ...(Record.isEmptyRecord(modifiers) ? [] : [Result.getOrThrow(encodeJson(modifiers))]),
    ],
    " ",
  );
}

function selectorText(selector: DenySelector): string {
  return Predicate.isString(selector)
    ? selector
    : `every ${Array.join(selector.kind, " or ")} package`;
}

function customRuleLine(rule: CustomRule): string {
  const { deny } = rule;
  const denied = Predicate.isString(deny) || "kind" in deny ? [deny] : deny;
  const tests = rule.allowTests === true ? " outside tests" : "";
  return `  ${rule.id}: ${selectorText(rule.from)} must not use ${Array.join(Array.map(denied, selectorText), ", ")}${tests}. ${rule.why}`;
}

function databaseLines(policy: CompiledPolicy, e2e: ReadonlySet<string>): ReadonlyArray<string> {
  const { database, hosts, ormPackages } = policy;
  return database === undefined
    ? []
    : [
        `  database: a domain or vendor package uses ${database.package} only when it declares a db slice.`,
        `  database: only ${Array.join(["service, ui, and tooling packages", ...hosts], ", ")}, and tests import ${database.package}/${database.runtimeSubpath}.`,
        ...(ormPackages.length === 0
          ? []
          : [
              `  database: service and ui packages must not import ${Array.join(ormPackages, ", ")} outside tests.`,
            ]),
        ...(e2e.size === 0
          ? []
          : [
              `  database: an E2E workspace imports ${database.package} only through allowImports.`,
            ]),
      ];
}

function packRuleLines(pack: Pack): ReadonlyArray<string> {
  if (pack.pack === "externalImports") {
    return [
      ...Array.map(
        pack.bans,
        (ban) =>
          `  externalImports: ${selectorText(ban.from)} must not import ${Array.join(ban.packages, ", ")}${ban.allowTests === true ? " outside tests" : ""}. ${ban.why}`,
      ),
      ...Array.map(
        pack.allowFrameworks ?? [],
        (allowed) =>
          `  externalImports: ${selectorText(allowed.from)} may import ${Array.join(allowed.packages, ", ")}. ${allowed.why}`,
      ),
    ];
  }
  return pack.pack === "e2e" && "workspaces" in pack && (pack.allowImports ?? []).length > 0
    ? [
        `  e2e: ${Array.join(pack.workspaces, ", ")} may also import ${Array.join(pack.allowImports ?? [], ", ")}.`,
      ]
    : [];
}

function configLines(root: string, config: StarshipConfig): ReadonlyArray<string> {
  const policy = compilePolicy(
    config,
    Array.map(discoverWorkspaces(root).workspaces, ({ name, dir }) => ({ name, dir })),
  );
  const e2e = new Set(
    Array.flatMap(config.packs, (pack) =>
      pack.pack === "e2e" && "workspaces" in pack ? pack.workspaces : [],
    ),
  );
  const rules = [
    ...Array.map(policy.rules, customRuleLine),
    ...databaseLines(policy, e2e),
    ...Array.flatMap(config.packs, packRuleLines),
  ];
  return [
    "",
    `Packs in ${STARSHIP_CONFIG_FILE}`,
    `  ${Array.join(
      Array.map(config.packs, (pack) => pack.pack),
      ", ",
    )}`,
    "",
    `Packages in ${STARSHIP_CONFIG_FILE}`,
    ...(policy.workspaces.length === 0
      ? ["  none"]
      : Array.map(policy.workspaces, (workspace) => packageLine(workspace, e2e))),
    "",
    `Rules that ${STARSHIP_CONFIG_FILE} adds to the matrix`,
    ...(rules.length === 0 ? ["  none"] : rules),
  ];
}

export function runExplainKinds(root: string): CliResult {
  const config = loadStarshipConfig(root);
  const lines = Result.isSuccess(config)
    ? [...matrixLines(), ...configLines(root, config.success)]
    : matrixLines();
  return {
    exitCode: 0,
    stdout: `${Array.join(lines, "\n")}\n`,
    stderr: Result.isFailure(config)
      ? `! ${config.failure} Its packs, packages, and rules are not listed.\n`
      : "",
  };
}
