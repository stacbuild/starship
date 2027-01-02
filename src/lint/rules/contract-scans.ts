import { readFileSync } from "node:fs";
import { Array, Option, Schema } from "effect";
import { parseSync } from "oxc-parser";
import { isProductionFile, isTestkitFile } from "../test-files.ts";
import { isAstNode } from "./branches.ts";
import type { IoClass, IoScan, ModuleUse } from "./io-modules.ts";
import { globalIoOf, moduleIoOf, scanIo } from "./io-modules.ts";
import { repositoryTargets, ResolvablePackage } from "./resolve.ts";
import { owningWorkspace, packageRelative, repoRelative, ScopeFields } from "./scope.ts";

export const ContractOptions = Schema.Struct({
  ...ScopeFields,
  databasePackage: Schema.optionalKey(Schema.String),
  ormPackages: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  httpPackages: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  contractBoundaries: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  checkUiBrowserPureModules: Schema.optionalKey(Schema.Boolean),
  packages: ResolvablePackage.pipe(Schema.Array, Schema.optionalKey),
});

export type ContractOptions = typeof ContractOptions.Type;

export type ContractWorkspace = ContractOptions["workspaces"][number];

export const POSTGRES_HARNESS = "@stacbuild/starship/testing/postgres";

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

export type TestScan = { readonly path: string; readonly scan: IoScan };

type ContractFile = {
  readonly file: string;
  readonly scan: IoScan;
  readonly options: ContractOptions;
};

export type ContractTest = {
  readonly scans: ReadonlyArray<TestScan>;
  readonly options: ContractOptions;
  readonly workspace: ContractWorkspace;
  readonly fileRelative: string;
};

export const testScansOf = ({ file, scan, options }: ContractFile): ReadonlyArray<TestScan> => [
  { path: file, scan },
  ...Array.flatMap(testkitsOf(file, scan, options), (path) => {
    const hop = scanFile(path);
    return hop === undefined ? [] : [{ path, scan: hop }];
  }),
];

export const DATABASE: ReadonlySet<IoClass> = new Set(["database"]);

export const HTTP: ReadonlySet<IoClass> = new Set(["HTTP"]);

type ReachedIo = { readonly io: IoClass; readonly name: string };

function testIoOf(options: ContractOptions, use: ModuleUse): IoClass | undefined {
  return !use.typeOnly && use.specifier === POSTGRES_HARNESS
    ? "database"
    : moduleIoOf(options, use);
}

export const LIVE_IO: ReadonlySet<IoClass> = new Set(["database", "HTTP"]);

type IoSearch = Pick<ContractTest, "scans" | "options"> & {
  readonly classes: ReadonlySet<IoClass>;
};

export function liveIoOf({ scans, options, classes }: IoSearch): ReachedIo | undefined {
  const reached = Array.flatMap(scans, ({ scan }) => [
    ...Array.flatMap(scan.modules, (use): ReadonlyArray<ReachedIo> => {
      const io = testIoOf(options, use);
      return io === undefined ? [] : [{ io, name: `"${use.specifier}"` }];
    }),
    ...Array.map(scan.globals, (use) => ({ io: globalIoOf(use), name: `\`${use.name}\`` })),
  ]);
  return Option.getOrUndefined(Array.findFirst(reached, ({ io }) => classes.has(io)));
}

export const loadedProductionFiles = ({
  scans,
  options,
  workspace,
}: ContractTest): ReadonlyArray<string> =>
  Array.flatMap(scans, ({ path, scan }) =>
    Array.flatMap(scan.modules, (use: ModuleUse) =>
      Array.flatMap(
        use.typeOnly ? [] : repositoryTargets(options, path, use.specifier),
        (target) => {
          const rel = repoRelative(options.root, target);
          return rel !== undefined &&
            isProductionFile(target) &&
            owningWorkspace(options.workspaces, rel) === workspace
            ? [packageRelative(workspace, rel)]
            : [];
        },
      ),
    ),
  );
