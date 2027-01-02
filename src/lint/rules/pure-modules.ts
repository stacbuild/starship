import { resolve } from "node:path";
import { formatOxlintMessage, matchGlobWithin } from "../../core/index.ts";
import { Array, Schema } from "effect";
import { GUARDS_SCHEMA_PROPERTY, GuardsField, withGuardNote } from "../guards.ts";
import { LINT_RULE_META } from "../meta.ts";
import { isProductionFile } from "../test-files.ts";
import type { RuleDefinition } from "./ast.ts";
import { exportedFunctions } from "./exported-functions.ts";
import { ResolvablePackage } from "./resolve.ts";
import {
  cachedOptions,
  describeWorkspace,
  isLintedFile,
  owningWorkspace,
  packageRelative,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
} from "./scope.ts";
import { reachesShell } from "./shell-signals.ts";

const PureModulesOptions = Schema.Struct({
  ...ScopeFields,
  databasePackage: Schema.optionalKey(Schema.String),
  ormPackages: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  httpPackages: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  packages: ResolvablePackage.pipe(Schema.Array, Schema.optionalKey),
  checkUiBrowserPureModules: Schema.optionalKey(Schema.Boolean),
  browserPackages: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  ...GuardsField,
});

type PureModulesOptions = typeof PureModulesOptions.Type;

const optionsOf = cachedOptions(Schema.decodeUnknownOption(PureModulesOptions));

const JSX_FILE = /\.[jt]sx$/i;

const MAX_LISTED_NAMES = 8;

type ShellFile = {
  readonly options: PureModulesOptions;
  readonly workspace: PureModulesOptions["workspaces"][number];
  readonly rel: string;
};

function inScope(options: PureModulesOptions, { workspace, rel }: Omit<ShellFile, "options">) {
  switch (workspace.kind) {
    case "service":
      return true;
    case "ui":
      return (
        options.checkUiBrowserPureModules === true ||
        Array.some(workspace.uiServerPaths ?? [], (path) =>
          matchGlobWithin(path, packageRelative(workspace, rel)),
        )
      );
    default:
      return false;
  }
}

function shellFile(filename: string, options: PureModulesOptions): ShellFile | undefined {
  const rel =
    isProductionFile(filename) && !JSX_FILE.test(filename)
      ? repoRelative(options.root, filename)
      : undefined;
  const workspace = rel === undefined ? undefined : owningWorkspace(options.workspaces, rel);
  return rel !== undefined && workspace !== undefined && inScope(options, { workspace, rel })
    ? { options, workspace, rel }
    : undefined;
}

function nameList(names: ReadonlyArray<string>): string {
  const listed = Array.map(names.slice(0, MAX_LISTED_NAMES), (name) => `\`${name}\``);
  const more = names.length - MAX_LISTED_NAMES;
  return Array.join([...listed, ...(more > 0 ? [`and ${more} more`] : [])], ", ");
}

export const noPureModulesInShell: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Reject a non-JSX production file of a service or ui workspace that exports functions while neither it nor a module of its workspace that it imports reaches I/O, async code, an Effect service, a platform package, two domain or vendor packages, a runtime global, a bundled asset, or UI. Browser adapters such as three or wa-sqlite and packages that declare ui: { library: true } count as UI, and browserPackages adds more. A ui workspace is checked in its ui.serverPaths only; checkUiBrowserPureModules: true opts into checking its browser files outside ui.serverPaths too.",
    },
    schema: [
      {
        type: "object",
        properties: {
          ...SCOPE_SCHEMA_PROPERTIES,
          databasePackage: { type: "string" },
          ormPackages: { type: "array", items: { type: "string" } },
          httpPackages: { type: "array", items: { type: "string" } },
          packages: { type: "array", items: { type: "object" } },
          checkUiBrowserPureModules: { type: "boolean" },
          browserPackages: { type: "array", items: { type: "string" } },
          ...GUARDS_SCHEMA_PROPERTY,
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = isLintedFile(context.filename) ? optionsOf(context.options) : undefined;
    const file = resolve(context.filename);
    const shell = options === undefined ? undefined : shellFile(file, options);
    if (shell === undefined) {
      return {};
    }
    const { options: sets, workspace, rel } = shell;
    const ownerOf = (path: string): string | undefined => {
      const target = repoRelative(sets.root, path);
      return target === undefined ? undefined : owningWorkspace(sets.workspaces, target)?.name;
    };
    const search = {
      file,
      root: sets.root,
      sets,
      workspace,
      kinds: new Map(Array.map(sets.workspaces, ({ name, kind }) => [name, kind])),
      uiLibraries: new Set(
        Array.flatMap(sets.workspaces, ({ name, uiLibrary }) => (uiLibrary === true ? [name] : [])),
      ),
      packages: sets.packages ?? [],
      browserPackages: sets.browserPackages ?? [],
      ownerOf,
    };
    return {
      Program(program) {
        const functions = exportedFunctions(program);
        const [first] = functions;
        if (first === undefined || reachesShell(program, search)) {
          return;
        }
        const names = nameList(Array.map(functions, ({ name }) => name));
        const detail = `${rel} is a pure module in ${describeWorkspace(workspace)}: it exports ${names} and reaches no I/O, Effect service, platform package, runtime global, or UI, so no oracle can own it here.`;
        context.report({
          node: first.node,
          message: withGuardNote(
            formatOxlintMessage(detail, LINT_RULE_META["starship/no-pure-modules-in-shell"]),
            "starship/no-pure-modules-in-shell",
            sets.guards,
            rel,
          ),
        });
      },
    };
  },
};
