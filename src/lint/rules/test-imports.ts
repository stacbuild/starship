import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { StarshipKind } from "../../core/index.ts";
import { formatOxlintMessage, matchModulePattern, matchPackagePattern } from "../../core/index.ts";
import { Array, Option, Schema } from "effect";
import { parseSync } from "oxc-parser";
import { LINT_RULE_META } from "../meta.ts";
import {
  isContractFile,
  isProductionFile,
  isTestkitFile,
  isTestSupportFile,
} from "../test-files.ts";
import type { RuleDefinition } from "./ast.ts";
import { moduleSourceListeners } from "./ast.ts";
import { isAstNode } from "./branches.ts";
import type { IoScan, IoSets, ModuleUse } from "./io-modules.ts";
import { BUN_IO_MEMBERS, isDatabaseModule, isHttpModule, scanIo } from "./io-modules.ts";
import { repositoryTargets, ResolvablePackage, resolveModuleFiles } from "./resolve.ts";
import {
  cachedOptions,
  describeWorkspace,
  isLintedFile,
  isRelativeSpecifier,
  owningWorkspace,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
} from "./scope.ts";

const ContractOptions = Schema.Struct({
  ...ScopeFields,
  databasePackage: Schema.optionalKey(Schema.String),
  ormPackages: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  httpPackages: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  contractBoundaries: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  packages: ResolvablePackage.pipe(Schema.Array, Schema.optionalKey),
});

type ContractOptions = typeof ContractOptions.Type;

const contractOptionsOf = cachedOptions(Schema.decodeUnknownOption(ContractOptions));

const TestImportOptions = Schema.Struct({
  ...ScopeFields,
  packages: ResolvablePackage.pipe(Schema.Array, Schema.optionalKey),
});

const testImportOptionsOf = cachedOptions(Schema.decodeUnknownOption(TestImportOptions));

const FILE_START = { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } };

const CONTRACT_KINDS: ReadonlySet<StarshipKind> = new Set([
  "service",
  "ui",
  "domain",
  "vendor",
  "shared",
]);

const BOUNDARY_MODULES: ReadonlyArray<string> = [
  "node:child_process",
  "node:fs",
  "node:net",
  "node:http",
  "node:https",
  "child_process",
  "fs",
  "net",
  "http",
  "https",
  "cloudflare:test",
  "miniflare",
  "wrangler",
];

const BOUNDARY_PACKAGES: ReadonlyArray<string> = ["@alchemy.run/*"];

function isBoundaryModule(options: ContractOptions & IoSets, use: ModuleUse): boolean {
  return (
    !use.typeOnly &&
    (isDatabaseModule(options, use.specifier) ||
      isHttpModule(options, use) ||
      Array.some(BOUNDARY_MODULES, (pattern) => matchModulePattern(pattern, use.specifier)) ||
      Array.some(BOUNDARY_PACKAGES, (pattern) => matchPackagePattern(pattern, use.specifier)) ||
      Array.some(options.contractBoundaries ?? [], (pattern) =>
        matchModulePattern(pattern, use.specifier),
      ) ||
      (use.specifier === "bun" &&
        (use.names === undefined || Array.some(use.names, (name) => BUN_IO_MEMBERS.has(name)))))
  );
}

function reachesBoundary(scan: IoScan, options: ContractOptions): boolean {
  return (
    scan.globals.length > 0 || Array.some(scan.modules, (use) => isBoundaryModule(options, use))
  );
}

function scanFile(path: string): IoScan | undefined {
  try {
    const parsed = parseSync(path, readFileSync(path, "utf8"), { preserveParens: false });
    const program: unknown = parsed.program;
    return isAstNode(program) ? scanIo(program) : undefined;
  } catch {
    return undefined;
  }
}

function testkitsOf(file: string, scan: IoScan, options: ContractOptions): ReadonlyArray<string> {
  return Array.flatMap(scan.modules, (use) =>
    use.typeOnly
      ? []
      : Array.filter(repositoryTargets(options, file, use.specifier), isTestkitFile),
  );
}

export const contractBoundary: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require each *.contract.test.* file in a service, ui, domain, vendor, or shared workspace to reach a real boundary (the database and HTTP sets, file system, process, network, Bun I/O, Cloudflare test runtimes, or a contractBoundaries module), directly or through one testkit it imports by a relative path, a tsconfig paths alias, a # subpath import, or a workspace package's exports. Platform and tooling workspaces are exempt: their boundary is an SDK, a host runtime, or the toolchain.",
    },
    schema: [
      {
        type: "object",
        properties: {
          ...SCOPE_SCHEMA_PROPERTIES,
          databasePackage: { type: "string" },
          ormPackages: { type: "array", items: { type: "string" } },
          httpPackages: { type: "array", items: { type: "string" } },
          contractBoundaries: { type: "array", items: { type: "string" } },
          packages: { type: "array", items: { type: "object" } },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = isLintedFile(context.filename) ? contractOptionsOf(context.options) : undefined;
    const file = resolve(context.filename);
    const rel =
      options === undefined || !isContractFile(file) ? undefined : repoRelative(options.root, file);
    const workspace =
      options === undefined || rel === undefined
        ? undefined
        : owningWorkspace(options.workspaces, rel);
    if (options === undefined || workspace === undefined || !CONTRACT_KINDS.has(workspace.kind)) {
      return {};
    }
    return {
      Program(node) {
        const scan = scanIo(node);
        if (
          reachesBoundary(scan, options) ||
          Array.some(testkitsOf(file, scan, options), (testkit) => {
            const hop = scanFile(testkit);
            return hop !== undefined && reachesBoundary(hop, options);
          })
        ) {
          return;
        }
        context.report({
          loc: FILE_START,
          message: formatOxlintMessage(
            `${rel} is a contract test in ${describeWorkspace(workspace)}, but neither it nor a testkit it imports reaches a real boundary.`,
            LINT_RULE_META["starship/contract-boundary"],
          ),
        });
      },
    };
  },
};

export const noTestImports: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow production files of service, ui, domain, vendor, platform, and shared workspaces from importing a test file or a *.testkit.* module, by static import, re-export, dynamic import, or require, including through a tsconfig paths alias, a # subpath import, or a workspace package's exports.",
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
    const options = isLintedFile(context.filename)
      ? testImportOptionsOf(context.options)
      : undefined;
    const file = resolve(context.filename);
    const rel =
      options === undefined || !isProductionFile(file)
        ? undefined
        : repoRelative(options.root, file);
    const workspace =
      options === undefined || rel === undefined
        ? undefined
        : owningWorkspace(options.workspaces, rel);
    if (options === undefined || workspace === undefined || workspace.kind === "tooling") {
      return {};
    }
    const packages = options.packages ?? [];
    return moduleSourceListeners((node, specifier) => {
      const target = isTestSupportFile(specifier)
        ? undefined
        : Option.getOrUndefined(
            Array.findFirst(
              resolveModuleFiles(file, specifier, packages, options.root),
              isTestSupportFile,
            ),
          );
      const through =
        target === undefined || isRelativeSpecifier(specifier)
          ? ""
          : ` (it resolves to ${repoRelative(options.root, target) ?? target})`;
      if (isTestSupportFile(specifier) || target !== undefined) {
        context.report({
          node,
          message: formatOxlintMessage(
            `${rel} is production code in ${describeWorkspace(workspace)} and must not import the test support module "${specifier}"${through}.`,
            LINT_RULE_META["starship/no-test-imports"],
          ),
        });
      }
    });
  },
};
