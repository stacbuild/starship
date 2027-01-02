import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { Array, Schema, String } from "effect";
import { formatOxlintMessage } from "../../core/index.ts";
import { LINT_RULE_META } from "../meta.ts";
import { isContractFile, isProductionFile } from "../test-files.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import { programBody } from "./exported-functions.ts";
import { scanOf } from "./known-scans.ts";
import { repositoryTargets, ResolvablePackage } from "./resolve.ts";
import {
  cachedOptions,
  describeWorkspace,
  isLintedFile,
  isVendorParserPath,
  owningWorkspace,
  packageRelative,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
} from "./scope.ts";

const ParserTestOptions = Schema.Struct({
  ...ScopeFields,
  packages: ResolvablePackage.pipe(Schema.Array, Schema.optionalKey),
});

type ParserTestOptions = typeof ParserTestOptions.Type;

type Workspace = ParserTestOptions["workspaces"][number];

const optionsOf = cachedOptions(Schema.decodeUnknownOption(ParserTestOptions));

const FILE_START = { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } };

const TYPE_STATEMENTS: ReadonlySet<string> = new Set([
  "TSInterfaceDeclaration",
  "TSTypeAliasDeclaration",
]);

export function isTypeStatement(node: AstNode): boolean {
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
          ? TYPE_STATEMENTS.has(declaration.type)
          : Array.every(node.specifiers ?? [], (specifier) => specifier?.exportKind === "type"))
      );
    }
    default:
      return TYPE_STATEMENTS.has(node.type);
  }
}

function parserContractTests(
  { root }: ParserTestOptions,
  { dir }: Workspace,
): ReadonlyArray<string> {
  const parsers = resolve(root, dir, "src/parsers");
  return Array.flatMap(readdirSync(parsers, { recursive: true, encoding: "utf8" }), (file) =>
    isContractFile(file) && !String.includes("node_modules")(file) ? [join(parsers, file)] : [],
  );
}

function reachedByTests(options: ParserTestOptions, workspace: Workspace): ReadonlySet<string> {
  const isOwn = (path: string): boolean => {
    const rel = repoRelative(options.root, path);
    return rel !== undefined && owningWorkspace(options.workspaces, rel) === workspace;
  };
  const files = new Set(parserContractTests(options, workspace));
  for (const file of files) {
    for (const { typeOnly, specifier } of scanOf(file)?.modules ?? []) {
      for (const target of typeOnly ? [] : repositoryTargets(options, file, specifier)) {
        if (isOwn(target)) {
          files.add(target);
        }
      }
    }
  }
  return new Set(
    Array.flatMap([...files], (file) => {
      const rel = repoRelative(options.root, file);
      return rel === undefined ? [] : [rel];
    }),
  );
}

const knownReach = new WeakMap<Workspace, ReadonlySet<string>>();

function isReachedByTests(options: ParserTestOptions, workspace: Workspace, rel: string): boolean {
  if (knownReach.get(workspace)?.has(rel) === true) {
    return true;
  }
  const reached = reachedByTests(options, workspace);
  knownReach.set(workspace, reached);
  return reached.has(rel);
}

export const requireParserTests: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require a *.contract.test.* file under src/parsers/** to import every production file under src/parsers/** of a vendor workspace that declares vendor: { parsers: true }, directly or through testkits and other modules of the package. A file that declares only types passes, and so does every file of any other workspace.",
    },
    schema: [
      {
        type: "object",
        properties: {
          ...SCOPE_SCHEMA_PROPERTIES,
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
      options === undefined || !isProductionFile(file)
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
      !isVendorParserPath(workspace, packageRelative(workspace, rel))
    ) {
      return {};
    }
    return {
      Program(node) {
        if (
          Array.every(programBody(node), isTypeStatement) ||
          isReachedByTests(options, workspace, rel)
        ) {
          return;
        }
        context.report({
          loc: FILE_START,
          message: formatOxlintMessage(
            `No *.contract.test.* file under src/parsers/ imports ${rel}; ${describeWorkspace(workspace)} declares vendor: { parsers: true }, so no oracle owns src/parsers/** and a fixture contract test there has to cover each parser.`,
            LINT_RULE_META["starship/require-parser-tests"],
          ),
        });
      },
    };
  },
};
