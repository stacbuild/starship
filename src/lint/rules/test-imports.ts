import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { RuleMeta, StarshipKind } from "../../core/index.ts";
import { formatOxlintMessage, matchModulePattern, matchPackagePattern } from "../../core/index.ts";
import { Array, Option, Schema } from "effect";
import { parseSync } from "oxc-parser";
import { PARSER_TEST_WAYS, READ_TEST_WAYS, SCHEMA_TEST_WAYS } from "../contract-meta.ts";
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
import type { IoClass, IoScan, IoSets, ModuleUse } from "./io-modules.ts";
import {
  BUN_IO_MEMBERS,
  globalIoOf,
  isBrowserDriverModule,
  isDatabaseModule,
  isHttpModule,
  moduleIoOf,
  scanIo,
} from "./io-modules.ts";
import { repositoryTargets, ResolvablePackage, resolveModuleFiles } from "./resolve.ts";
import {
  cachedOptions,
  describeWorkspace,
  isDomainReadPath,
  isLintedFile,
  isRelativeSpecifier,
  isSharedSchemaPath,
  isVendorDriverPath,
  isVendorParserPath,
  owningWorkspace,
  packageRelative,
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

type Workspace = ContractOptions["workspaces"][number];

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

export const POSTGRES_HARNESS = "@stacbuild/starship/testing/postgres";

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

type TestScan = { readonly path: string; readonly scan: IoScan };

const testScansOf = (
  file: string,
  scan: IoScan,
  options: ContractOptions,
): ReadonlyArray<TestScan> => [
  { path: file, scan },
  ...Array.flatMap(testkitsOf(file, scan, options), (path) => {
    const hop = scanFile(path);
    return hop === undefined ? [] : [{ path, scan: hop }];
  }),
];

const DATABASE: ReadonlySet<IoClass> = new Set(["database"]);

const HTTP: ReadonlySet<IoClass> = new Set(["HTTP"]);

type ReachedIo = { readonly io: IoClass; readonly name: string };

function testIoOf(options: ContractOptions, use: ModuleUse): IoClass | undefined {
  return !use.typeOnly && use.specifier === POSTGRES_HARNESS
    ? "database"
    : moduleIoOf(options, use);
}

const LIVE_IO: ReadonlySet<IoClass> = new Set(["database", "HTTP"]);

function liveIoOf(
  scans: ReadonlyArray<TestScan>,
  options: ContractOptions,
  classes: ReadonlySet<IoClass>,
): ReachedIo | undefined {
  const reached = Array.flatMap(scans, ({ scan }) => [
    ...Array.flatMap(scan.modules, (use): ReadonlyArray<ReachedIo> => {
      const io = testIoOf(options, use);
      return io === undefined ? [] : [{ io, name: `"${use.specifier}"` }];
    }),
    ...Array.map(scan.globals, (use) => ({ io: globalIoOf(use), name: `\`${use.name}\`` })),
  ]);
  return Option.getOrUndefined(Array.findFirst(reached, ({ io }) => classes.has(io)));
}

type FixtureDir = {
  readonly dir: string;
  readonly subject: string;
  readonly tests: string;
  readonly holds: (workspace: Workspace, fileRelative: string) => boolean;
  readonly takesDatabase: boolean;
  readonly ways: RuleMeta["ways"];
};

const FIXTURE_DIRS: ReadonlyArray<FixtureDir> = [
  {
    dir: "src/parsers/**",
    subject: "parser",
    tests: "replays saved fixtures",
    holds: isVendorParserPath,
    takesDatabase: false,
    ways: PARSER_TEST_WAYS,
  },
  {
    dir: "src/schemas/**",
    subject: "schema",
    tests: "decodes and encodes fixtures",
    holds: isSharedSchemaPath,
    takesDatabase: false,
    ways: SCHEMA_TEST_WAYS,
  },
  {
    dir: "src/reads/**",
    subject: "read",
    tests: "runs a projection on fixtures or a query on the db slice that the workspace declares",
    holds: isDomainReadPath,
    takesDatabase: true,
    ways: READ_TEST_WAYS,
  },
];

const fixtureDirOf = (workspace: Workspace, fileRelative: string): FixtureDir | undefined =>
  Option.getOrUndefined(
    Array.findFirst(FIXTURE_DIRS, ({ holds }) => holds(workspace, fileRelative)),
  );

function importsFrom(
  { holds }: FixtureDir,
  file: string,
  scan: IoScan,
  options: ContractOptions,
  workspace: Workspace,
): boolean {
  return Array.some(
    Array.filter(scan.modules, ({ typeOnly }) => !typeOnly),
    ({ specifier }) =>
      Array.some(repositoryTargets(options, file, specifier), (target) => {
        const rel = repoRelative(options.root, target);
        return (
          rel !== undefined &&
          isProductionFile(target) &&
          owningWorkspace(options.workspaces, rel) === workspace &&
          holds(workspace, packageRelative(workspace, rel))
        );
      }),
  );
}

const isDeclaredHarness = (options: ContractOptions, { typeOnly, specifier }: ModuleUse): boolean =>
  !typeOnly &&
  Array.some(options.contractBoundaries ?? [], (pattern) => matchModulePattern(pattern, specifier));

const opensDatabase = (scans: ReadonlyArray<TestScan>, options: ContractOptions): boolean =>
  liveIoOf(scans, options, DATABASE) !== undefined ||
  Array.some(scans, ({ scan }) =>
    Array.some(scan.modules, (use) => isDeclaredHarness(options, use)),
  );

function fixtureTestProblem(
  fixtures: FixtureDir,
  file: string,
  scan: IoScan,
  options: ContractOptions,
  workspace: Workspace,
): string | undefined {
  const { dir, tests, takesDatabase } = fixtures;
  const scans = testScansOf(file, scan, options);
  const hasSlice = takesDatabase && workspace.db !== undefined;
  const live = liveIoOf(scans, options, hasSlice ? HTTP : LIVE_IO);
  if (live !== undefined) {
    return `reaches ${live.io === "HTTP" ? "HTTP" : "the database"} (${live.name}); a test under ${dir} ${tests}`;
  }
  return (hasSlice && opensDatabase(scans, options)) ||
    Array.some(scans, (item) => importsFrom(fixtures, item.path, item.scan, options, workspace))
    ? undefined
    : `neither it nor a testkit it imports loads a production file under ${dir}`;
}

const NO_BOUNDARY = "neither it nor a testkit it imports reaches a real boundary";

const reachesBrowser = ({ scan }: TestScan): boolean =>
  Array.some(
    scan.modules,
    ({ typeOnly, specifier }) => !typeOnly && isBrowserDriverModule(specifier),
  );

function driverTestProblem(
  scans: ReadonlyArray<TestScan>,
  options: ContractOptions,
  { db }: Workspace,
): string | undefined {
  const database = db === undefined ? liveIoOf(scans, options, DATABASE) : undefined;
  if (database !== undefined) {
    return `reaches the database (${database.name}); a test under src/drivers/** drives a browser or HTTP, and the workspace declares no db slice`;
  }
  return Array.some(scans, (item) => reachesBrowser(item) || reachesBoundary(item.scan, options))
    ? undefined
    : NO_BOUNDARY;
}

function boundaryProblem(
  file: string,
  rel: string,
  scan: IoScan,
  options: ContractOptions,
  workspace: Workspace,
): string | undefined {
  const scans = testScansOf(file, scan, options);
  if (isVendorDriverPath(workspace, packageRelative(workspace, rel))) {
    return driverTestProblem(scans, options, workspace);
  }
  return Array.some(scans, (item) => reachesBoundary(item.scan, options)) ? undefined : NO_BOUNDARY;
}

export const contractBoundary: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require each *.contract.test.* file in a service, ui, domain, vendor, or shared workspace to reach a real boundary (the database and HTTP sets, file system, process, network, Bun I/O, Cloudflare test runtimes, or a contractBoundaries module), directly or through one testkit it imports by a relative path, a tsconfig paths alias, a # subpath import, or a workspace package's exports. Under src/parsers/** of a vendor workspace that declares vendor: { parsers: true }, the file replays fixtures instead: it value-imports a production file under src/parsers/**, directly or through one testkit, and reaches no database or HTTP. src/schemas/** of a shared workspace that declares shared: { schemas: true } follows the same rule. Under src/reads/** of a domain workspace that declares domain: { reads: true }, the file reaches no HTTP and either value-imports a production file under src/reads/** the same way or opens the database, which fails unless the workspace declares a db slice. Under src/drivers/** of a vendor workspace that declares vendor: { drivers: true }, a value import of playwright, patchright, puppeteer, or a -core package of theirs is a boundary too, and the database fails unless the workspace declares a db slice. Platform and tooling workspaces are exempt: their boundary is an SDK, a host runtime, or the toolchain.",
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
    if (
      options === undefined ||
      rel === undefined ||
      workspace === undefined ||
      !CONTRACT_KINDS.has(workspace.kind)
    ) {
      return {};
    }
    return {
      Program(node) {
        const scan = scanIo(node);
        const fixtures = fixtureDirOf(workspace, packageRelative(workspace, rel));
        if (fixtures !== undefined) {
          const problem = fixtureTestProblem(fixtures, file, scan, options, workspace);
          if (problem !== undefined) {
            context.report({
              loc: FILE_START,
              message: formatOxlintMessage(
                `${rel} is a ${fixtures.subject} contract test in ${describeWorkspace(workspace)}, but ${problem}.`,
                {
                  ...LINT_RULE_META["starship/contract-boundary"],
                  ways: fixtures.ways,
                },
              ),
            });
          }
          return;
        }
        const problem = boundaryProblem(file, rel, scan, options, workspace);
        if (problem !== undefined) {
          context.report({
            loc: FILE_START,
            message: formatOxlintMessage(
              `${rel} is a contract test in ${describeWorkspace(workspace)}, but ${problem}.`,
              LINT_RULE_META["starship/contract-boundary"],
            ),
          });
        }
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
