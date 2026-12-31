import { resolve } from "node:path";
import { Array, Schema } from "effect";
import { formatOxlintMessage } from "../../core/index.ts";
import { LINT_RULE_META } from "../meta.ts";
import { isProductionFile } from "../test-files.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import { programBody } from "./exported-functions.ts";
import type { IoScan } from "./io-modules.ts";
import { adapterOf, isBrowserDriverModule, scanIo } from "./io-modules.ts";
import { hasAdapterIo } from "./io-walls.ts";
import { scanOf } from "./known-scans.ts";
import { repositoryTargets, ResolvablePackage } from "./resolve.ts";
import {
  cachedOptions,
  describeWorkspace,
  isLintedFile,
  isVendorDriverPath,
  owningWorkspace,
  packageRelative,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
} from "./scope.ts";

const DriverIoOptions = Schema.Struct({
  ...ScopeFields,
  databasePackage: Schema.optionalKey(Schema.String),
  ormPackages: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  httpPackages: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  packages: ResolvablePackage.pipe(Schema.Array, Schema.optionalKey),
});

type DriverIoOptions = typeof DriverIoOptions.Type;

type Workspace = DriverIoOptions["workspaces"][number];

const optionsOf = cachedOptions(Schema.decodeUnknownOption(DriverIoOptions));

const FILE_START = { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } };

const PAGE_SCRIPT = /\.page-script\.(?:ts|mts|cts)$/i;

const TYPE_DECLARATIONS: ReadonlySet<string> = new Set([
  "TSInterfaceDeclaration",
  "TSTypeAliasDeclaration",
]);

function isTypeStatement(node: AstNode): boolean {
  switch (node.type) {
    case "ImportDeclaration":
      return node.importKind === "type" || (node.specifiers ?? []).length > 0;
    case "ExportAllDeclaration":
      return node.exportKind === "type";
    case "ExportNamedDeclaration": {
      const { declaration } = node;
      return (
        node.exportKind === "type" ||
        (declaration !== undefined && declaration !== null
          ? TYPE_DECLARATIONS.has(declaration.type)
          : Array.every(node.specifiers ?? [], (specifier) => specifier?.exportKind === "type"))
      );
    }
    default:
      return TYPE_DECLARATIONS.has(node.type);
  }
}

function driverTargets(
  options: DriverIoOptions,
  workspace: Workspace,
  targets: ReadonlyArray<string>,
): ReadonlyArray<string> {
  return Array.filter(targets, (target) => {
    const rel = repoRelative(options.root, target);
    if (rel === undefined || owningWorkspace(options.workspaces, rel) !== workspace) {
      return false;
    }
    const path = packageRelative(workspace, rel);
    return (
      isProductionFile(target) &&
      (isVendorDriverPath(workspace, path) || adapterOf(path) === "http")
    );
  });
}

function reachesDriverIo(
  options: DriverIoOptions,
  workspace: Workspace,
  file: string,
  scan: IoScan,
): boolean {
  const sets = { ...options, dir: workspace.dir };
  const files = new Set([file]);
  for (const path of files) {
    const found = path === file ? scan : scanOf(path);
    if (found === undefined) {
      continue;
    }
    const values = Array.filter(found.modules, ({ typeOnly }) => !typeOnly);
    const targets = Array.flatMap(values, ({ specifier }) =>
      repositoryTargets(options, path, specifier),
    );
    const reached =
      hasAdapterIo(found, sets, "http") ||
      Array.some(found.modules, ({ specifier }) => isBrowserDriverModule(specifier)) ||
      Array.some(values, ({ specifier }) => PAGE_SCRIPT.test(specifier)) ||
      Array.some(targets, (target) => PAGE_SCRIPT.test(target));
    if (reached) {
      return true;
    }
    for (const target of driverTargets(options, workspace, targets)) {
      files.add(target);
    }
  }
  return false;
}

export const driverIo: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require every production file under src/drivers/** of a vendor workspace that declares vendor: { drivers: true } to reach driver I/O, itself or through files under src/drivers/** and src/http/** of the same workspace that it value-imports: the HTTP set, fetch, XMLHttpRequest, or WebSocket, another vendor workspace, a *.page-script.{ts,mts,cts} file, or playwright, patchright, puppeteer, or a -core package of theirs, whose type-only imports count too. A file that declares only types passes, and so does a page script, which runs in the browser.",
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
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = isLintedFile(context.filename) ? optionsOf(context.options) : undefined;
    const file = resolve(context.filename);
    const rel =
      options === undefined || !isProductionFile(file) || PAGE_SCRIPT.test(file)
        ? undefined
        : repoRelative(options.root, file);
    const workspace =
      options === undefined || rel === undefined
        ? undefined
        : owningWorkspace(options.workspaces, rel);
    if (
      options === undefined ||
      rel === undefined ||
      workspace === undefined ||
      !isVendorDriverPath(workspace, packageRelative(workspace, rel))
    ) {
      return {};
    }
    return {
      Program(node) {
        if (
          Array.every(programBody(node), isTypeStatement) ||
          reachesDriverIo(options, workspace, file, scanIo(node))
        ) {
          return;
        }
        context.report({
          loc: FILE_START,
          message: formatOxlintMessage(
            `${rel} sits in src/drivers/ but reaches no browser or HTTP I/O, itself or through src/drivers/** and src/http/**; ${describeWorkspace(workspace)} declares vendor: { drivers: true }, so no oracle owns src/drivers/** and pure code must not hide there.`,
            LINT_RULE_META["starship/driver-io"],
          ),
        });
      },
    };
  },
};
