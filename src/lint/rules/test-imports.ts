import { resolve } from "node:path";
import type { RuleMeta, StarshipKind } from "../../core/index.ts";
import { formatOxlintMessage, matchModulePattern, matchPackagePattern } from "../../core/index.ts";
import { Array, Option, Schema } from "effect";
import {
  PARSER_TEST_WAYS,
  READ_TEST_WAYS,
  SCHEMA_TEST_WAYS,
  UI_BROWSER_TEST_WAYS,
} from "../contract-meta.ts";
import { LINT_RULE_META } from "../meta.ts";
import { isContractFile, isProductionFile, isTestSupportFile } from "../test-files.ts";
import type { RuleDefinition } from "./ast.ts";
import { moduleSourceListeners } from "./ast.ts";
import type { ContractTest, ContractWorkspace, TestScan } from "./contract-scans.ts";
import {
  ContractOptions,
  DATABASE,
  HTTP,
  LIVE_IO,
  liveIoOf,
  loadedProductionFiles,
  testScansOf,
} from "./contract-scans.ts";
import type { IoScan, IoSets, ModuleUse } from "./io-modules.ts";
import {
  BUN_IO_MEMBERS,
  isBrowserDriverModule,
  isDatabaseModule,
  isHttpModule,
  scanIo,
} from "./io-modules.ts";
import { ResolvablePackage, resolveModuleFiles } from "./resolve.ts";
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
import { isUiBrowserTest, uiBrowserTestProblem } from "./ui-browser-tests.ts";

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

type FixtureDir = {
  readonly dir: string;
  readonly subject: string;
  readonly tests: string;
  readonly holds: (workspace: ContractWorkspace, fileRelative: string) => boolean;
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

const fixtureDirOf = (workspace: ContractWorkspace, fileRelative: string): FixtureDir | undefined =>
  Option.getOrUndefined(
    Array.findFirst(FIXTURE_DIRS, ({ holds }) => holds(workspace, fileRelative)),
  );

const isDeclaredHarness = (options: ContractOptions, { typeOnly, specifier }: ModuleUse): boolean =>
  !typeOnly &&
  Array.some(options.contractBoundaries ?? [], (pattern) => matchModulePattern(pattern, specifier));

const opensDatabase = (scans: ReadonlyArray<TestScan>, options: ContractOptions): boolean =>
  liveIoOf({ scans, options, classes: DATABASE }) !== undefined ||
  Array.some(scans, ({ scan }) =>
    Array.some(scan.modules, (use) => isDeclaredHarness(options, use)),
  );

function fixtureTestProblem(fixtures: FixtureDir, contract: ContractTest): string | undefined {
  const { dir, tests, takesDatabase, holds } = fixtures;
  const { scans, options, workspace } = contract;
  const hasSlice = takesDatabase && workspace.db !== undefined;
  const live = liveIoOf({ scans, options, classes: hasSlice ? HTTP : LIVE_IO });
  if (live !== undefined) {
    return `reaches ${live.io === "HTTP" ? "HTTP" : "the database"} (${live.name}); a test under ${dir} ${tests}`;
  }
  return (hasSlice && opensDatabase(scans, options)) ||
    Array.some(loadedProductionFiles(contract), (path) => holds(workspace, path))
    ? undefined
    : `neither it nor a testkit it imports loads a production file under ${dir}`;
}

const NO_BOUNDARY = "neither it nor a testkit it imports reaches a real boundary";

const reachesBrowser = ({ scan }: TestScan): boolean =>
  Array.some(
    scan.modules,
    ({ typeOnly, specifier }) => !typeOnly && isBrowserDriverModule(specifier),
  );

function driverTestProblem({
  scans,
  options,
  workspace: { db },
}: ContractTest): string | undefined {
  const database = db === undefined ? liveIoOf({ scans, options, classes: DATABASE }) : undefined;
  if (database !== undefined) {
    return `reaches the database (${database.name}); a test under src/drivers/** drives a browser or HTTP, and the workspace declares no db slice`;
  }
  return Array.some(scans, (item) => reachesBrowser(item) || reachesBoundary(item.scan, options))
    ? undefined
    : NO_BOUNDARY;
}

function boundaryProblem(contract: ContractTest): string | undefined {
  const { scans, options, workspace, fileRelative } = contract;
  if (isVendorDriverPath(workspace, fileRelative)) {
    return driverTestProblem(contract);
  }
  return Array.some(scans, (item) => reachesBoundary(item.scan, options)) ? undefined : NO_BOUNDARY;
}

type ContractFinding = {
  readonly subject: string;
  readonly problem: string;
  readonly ways?: RuleMeta["ways"];
};

function contractFinding(contract: ContractTest): ContractFinding | undefined {
  const fixtures = fixtureDirOf(contract.workspace, contract.fileRelative);
  if (fixtures !== undefined) {
    const problem = fixtureTestProblem(fixtures, contract);
    return problem === undefined
      ? undefined
      : { subject: `${fixtures.subject} contract test`, problem, ways: fixtures.ways };
  }
  if (isUiBrowserTest(contract)) {
    const problem = uiBrowserTestProblem(contract);
    return problem === undefined
      ? undefined
      : { subject: "browser contract test", problem, ways: UI_BROWSER_TEST_WAYS };
  }
  const problem = boundaryProblem(contract);
  return problem === undefined ? undefined : { subject: "contract test", problem };
}

export const contractBoundary: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require each *.contract.test.* file in a service, ui, domain, vendor, or shared workspace to reach a real boundary (the database and HTTP sets, file system, process, network, Bun I/O, Cloudflare test runtimes, or a contractBoundaries module), directly or through one testkit it imports by a relative path, a tsconfig paths alias, a # subpath import, or a workspace package's exports. Under src/parsers/** of a vendor workspace that declares vendor: { parsers: true }, the file replays fixtures instead: it value-imports a production file under src/parsers/**, directly or through one testkit, and reaches no database or HTTP. src/schemas/** of a shared workspace that declares shared: { schemas: true } follows the same rule. Under src/reads/** of a domain workspace that declares domain: { reads: true }, the file reaches no HTTP and either value-imports a production file under src/reads/** the same way or opens the database, which fails unless the workspace declares a db slice. Under src/drivers/** of a vendor workspace that declares vendor: { drivers: true }, a value import of playwright, patchright, puppeteer, or a -core package of theirs is a boundary too, and the database fails unless the workspace declares a db slice. Outside ui.serverPaths of a ui workspace, the file follows another rule unless checkUiBrowserPureModules is true: directly or through one testkit, it value-imports a production file of its own workspace, none under ui.serverPaths, and reaches no database. Platform and tooling workspaces are exempt: their boundary is an SDK, a host runtime, or the toolchain.",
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
          checkUiBrowserPureModules: { type: "boolean" },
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
        const finding = contractFinding({
          scans: testScansOf({ file, scan: scanIo(node), options }),
          options,
          workspace,
          fileRelative: packageRelative(workspace, rel),
        });
        if (finding !== undefined) {
          const { subject, problem, ways } = finding;
          const meta = LINT_RULE_META["starship/contract-boundary"];
          context.report({
            loc: FILE_START,
            message: formatOxlintMessage(
              `${rel} is a ${subject} in ${describeWorkspace(workspace)}, but ${problem}.`,
              ways === undefined ? meta : { ...meta, ways },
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
