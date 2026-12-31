import { resolve } from "node:path";
import type { RuleMeta, StarshipKind } from "../../core/index.ts";
import { formatOxlintMessage, packageNameOf } from "../../core/index.ts";
import { Array, Function, Option, Schema } from "effect";
import { parseSync } from "oxc-parser";
import { GUARDS_SCHEMA_PROPERTY, GuardsField, withGuardNote } from "../guards.ts";
import { LINT_RULE_META, MOVE_TO_UI } from "../meta.ts";
import { isOracleFile, isProductionFile } from "../test-files.ts";
import { adapterOf, isWiringFile } from "./adapter-paths.ts";
import type { AstNode, RuleContext, RuleDefinition, RuleListener } from "./ast.ts";
import { fileBranchCounts, formatBranchSites, isAstNode } from "./branches.ts";
import { globalReferences } from "./global-references.ts";
import type { IoClass, IoScan, IoSets, ModuleUse } from "./io-modules.ts";
import { globalIoOf, moduleIoOf, scanIo } from "./io-modules.ts";
import { scanOf } from "./known-scans.ts";
import { isPageScriptFile } from "./page-scripts.ts";
import { repositoryTargets, ResolvablePackage } from "./resolve.ts";
import { BROWSER_STATE } from "./runtime-apis.ts";
import {
  cachedOptions,
  describeWorkspace,
  isDomainReadPath,
  isLintedFile,
  isVendorDriverPath,
  isVendorParserPath,
  owningWorkspace,
  packageRelative,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
} from "./scope.ts";

export const DEFAULT_ADAPTER_MAX_BRANCHES = 6;

export const DEFAULT_ADAPTER_MAX_FILE_BRANCHES = 12;

type KindedWorkspace = {
  readonly name: string;
  readonly dir: string;
  readonly kind: StarshipKind;
};

type AdapterSets = IoSets & {
  readonly workspaces?: ReadonlyArray<KindedWorkspace> | undefined;
  readonly dir?: string | undefined;
};

export type AdapterLockOptions = AdapterSets & {
  readonly maxBranches?: number | undefined;
  readonly maxFileBranches?: number | undefined;
};

export type AdapterLocks = {
  readonly adapter: "repo" | "http" | undefined;
  readonly passesB1: boolean;
  readonly passesB2: boolean;
  readonly passes: boolean;
};

const IoWallsOptions = Schema.Struct({
  ...ScopeFields,
  databasePackage: Schema.optionalKey(Schema.String),
  ormPackages: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  httpPackages: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  maxBranches: Schema.optionalKey(Schema.Int),
  maxFileBranches: Schema.optionalKey(Schema.Int),
  packages: ResolvablePackage.pipe(Schema.Array, Schema.optionalKey),
  ...GuardsField,
});

type IoWallsOptions = typeof IoWallsOptions.Type;

const optionsOf = cachedOptions(Schema.decodeUnknownOption(IoWallsOptions));

const IO_WALLS_SCHEMA = [
  {
    type: "object",
    properties: {
      ...SCOPE_SCHEMA_PROPERTIES,
      databasePackage: { type: "string" },
      ormPackages: { type: "array", items: { type: "string" } },
      httpPackages: { type: "array", items: { type: "string" } },
      maxBranches: { type: "integer" },
      maxFileBranches: { type: "integer" },
      packages: { type: "array", items: { type: "object" } },
      ...GUARDS_SCHEMA_PROPERTY,
    },
    additionalProperties: false,
  },
];

const FILE_START = { start: { line: 1, column: 0 }, end: { line: 1, column: 0 } };

const WALLED_KINDS: ReadonlySet<StarshipKind> = new Set(["domain", "vendor", "shared"]);

const ADAPTER_KINDS: ReadonlySet<StarshipKind> = new Set(["domain", "vendor"]);

const ADAPTER_IO: Readonly<Record<"repo" | "http", IoClass>> = { repo: "database", http: "HTTP" };

type Walled = {
  readonly options: IoWallsOptions;
  readonly workspace: IoWallsOptions["workspaces"][number];
  readonly rel: string;
  readonly fileRelative: string;
};

const isWalledFile = (file: string): boolean => isProductionFile(file) && !isPageScriptFile(file);

function walledFile(
  context: RuleContext,
  kinds: ReadonlySet<StarshipKind>,
  holds: (file: string) => boolean = isWalledFile,
): Walled | undefined {
  const options = isLintedFile(context.filename) ? optionsOf(context.options) : undefined;
  const file = resolve(context.filename);
  const rel = options === undefined || !holds(file) ? undefined : repoRelative(options.root, file);
  const workspace =
    options === undefined || rel === undefined
      ? undefined
      : owningWorkspace(options.workspaces, rel);
  return options === undefined ||
    rel === undefined ||
    workspace === undefined ||
    !kinds.has(workspace.kind)
    ? undefined
    : { options, workspace, rel, fileRelative: packageRelative(workspace, rel) };
}

function scanIoClasses(scan: IoScan, sets: IoSets): ReadonlySet<IoClass> {
  return new Set([
    ...Array.flatMap(scan.modules, (use) => {
      const io = moduleIoOf(sets, use);
      return io === undefined ? [] : [io];
    }),
    ...Array.map(scan.globals, globalIoOf),
  ]);
}

const isVendorUse = (workspaces: ReadonlyArray<KindedWorkspace>, use: ModuleUse): boolean =>
  !use.typeOnly &&
  Array.some(
    workspaces,
    ({ name, kind }) => kind === "vendor" && name === packageNameOf(use.specifier),
  );

export const hasAdapterIo: {
  (sets: AdapterSets, adapter: "repo" | "http"): (scan: IoScan) => boolean;
  (scan: IoScan, sets: AdapterSets, adapter: "repo" | "http"): boolean;
} = Function.dual(3, (scan: IoScan, sets: AdapterSets, adapter: "repo" | "http"): boolean => {
  if (scanIoClasses(scan, sets).has(ADAPTER_IO[adapter])) {
    return true;
  }
  const vendors = Array.filter(sets.workspaces ?? [], ({ dir }) => dir !== sets.dir);
  return adapter === "http" && Array.some(scan.modules, (use) => isVendorUse(vendors, use));
});

function withinCaps(program: AstNode, options: AdapterLockOptions): boolean {
  const counts = fileBranchCounts(program);
  const maxBranches = options.maxBranches ?? DEFAULT_ADAPTER_MAX_BRANCHES;
  return (
    counts.total <= (options.maxFileBranches ?? DEFAULT_ADAPTER_MAX_FILE_BRANCHES) &&
    Array.every(counts.functions, (fn) => fn.count <= maxBranches)
  );
}

export const evaluateAdapterLocks: {
  (filePath: string, options: AdapterLockOptions): (source: string) => AdapterLocks;
  (source: string, filePath: string, options: AdapterLockOptions): AdapterLocks;
} = Function.dual(
  3,
  (source: string, filePath: string, options: AdapterLockOptions): AdapterLocks => {
    const adapter = isProductionFile(filePath) ? adapterOf(filePath) : undefined;
    if (adapter === undefined) {
      return { adapter, passesB1: false, passesB2: false, passes: false };
    }
    const parsed = parseSync(filePath, source, { preserveParens: false });
    const program: unknown = parsed.program;
    if (parsed.errors.length > 0 || !isAstNode(program)) {
      return { adapter, passesB1: false, passesB2: false, passes: false };
    }
    const isPageScript = adapter === "http" && isPageScriptFile(filePath);
    const passesB1 = isPageScript || hasAdapterIo(scanIo(program), options, adapter);
    const passesB2 = isPageScript || withinCaps(program, options);
    return { adapter, passesB1, passesB2, passes: passesB1 && passesB2 };
  },
);

function ioImportProblem(
  walled: Walled,
  io: IoClass | "browser state",
  what: string,
): string | undefined {
  const { workspace, rel, fileRelative } = walled;
  if (workspace.kind === "shared") {
    return `${describeWorkspace(workspace)} must not reach ${io} (${what} in ${rel}): a shared package stays free of I/O.`;
  }
  const adapter = adapterOf(fileRelative);
  if (io === "database" && adapter !== "repo") {
    return `${rel} reaches the database (${what}); in ${describeWorkspace(workspace)} only src/repo/** opens it.`;
  }
  if (io === "HTTP" && adapter !== "http" && !isVendorDriverPath(workspace, fileRelative)) {
    const callers =
      workspace.vendorDrivers === true
        ? "src/http/** and src/drivers/** call"
        : "src/http/** calls";
    return `${rel} reaches HTTP (${what}); in ${describeWorkspace(workspace)} only ${callers} it.`;
  }
  if (io !== "browser state" && isVendorParserPath(workspace, fileRelative)) {
    return `${rel} reaches ${io} (${what}); in ${describeWorkspace(workspace)} src/parsers/** stays free of I/O, so take the loaded text or bytes as an argument.`;
  }
  return undefined;
}

function ioImportMeta(io: IoClass | "browser state"): RuleMeta {
  const meta = LINT_RULE_META["starship/io-imports"];
  return io === "browser state" || io === "a native module"
    ? { ...meta, ways: [MOVE_TO_UI] }
    : meta;
}

export const ioImports: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep I/O inside adapters: in domain and vendor workspaces only src/repo/** may value-import the database set and only src/http/** may value-import the HTTP set or use fetch, XMLHttpRequest, or WebSocket; shared workspaces reach no database, HTTP, file system, network, process, Bun, Cloudflare, React Native, or Expo module at all, and no browser state such as document, window, navigator, or localStorage. Under src/drivers/** of a vendor workspace that declares vendor: { drivers: true }, HTTP passes and the database still fails. Under src/parsers/** of a vendor workspace that declares vendor: { parsers: true }, the file system, network, process, Bun, Cloudflare, React Native, and Expo modules fail too. Type-only imports and typeof checks pass, and so do *.page-script.{ts,mts,cts} files, which page-script-isolation places.",
    },
    schema: IO_WALLS_SCHEMA,
  },
  create(context) {
    const walled = walledFile(context, WALLED_KINDS);
    if (walled === undefined) {
      return {};
    }
    const report = (node: AstNode, io: IoClass | "browser state", what: string): void => {
      const detail = ioImportProblem(walled, io, what);
      if (detail !== undefined) {
        context.report({
          node,
          message: formatOxlintMessage(detail, ioImportMeta(io)),
        });
      }
    };
    return {
      Program(node) {
        const scan = scanIo(node);
        for (const use of scan.modules) {
          const io = moduleIoOf(walled.options, use);
          if (io !== undefined) {
            report(use.node, io, `"${use.specifier}"`);
          }
        }
        for (const use of scan.globals) {
          report(use.node, globalIoOf(use), `\`${use.name}\``);
        }
        const browserState = walled.workspace.kind === "shared" ? BROWSER_STATE : new Set<string>();
        for (const { node: use, name } of globalReferences(node, browserState)) {
          report(use, "browser state", `\`${name}\``);
        }
      },
    };
  },
};

const isCoreOrOracle = (file: string): boolean => isProductionFile(file) || isOracleFile(file);

type AdapterLayer = "repo" | "http" | "drivers" | "reads";

const ADAPTER_LAYERS: ReadonlySet<AdapterLayer> = new Set(["repo", "http", "drivers", "reads"]);

const BANNED_LAYERS: Readonly<Record<AdapterLayer, ReadonlySet<AdapterLayer>>> = {
  repo: new Set(["drivers"]),
  http: new Set(),
  drivers: new Set(["repo"]),
  reads: new Set(["repo", "http"]),
};

function layerOf(workspace: Walled["workspace"], path: string): AdapterLayer | undefined {
  if (isDomainReadPath(workspace, path)) {
    return "reads";
  }
  return adapterOf(path) ?? (isVendorDriverPath(workspace, path) ? "drivers" : undefined);
}

type Layered = Walled & {
  readonly layer: AdapterLayer | undefined;
  readonly banned: ReadonlySet<AdapterLayer>;
};

type ReachedAdapter = { readonly adapter: string; readonly barrel?: string };

function ownTargets(
  { options, workspace }: Walled,
  file: string,
  specifier: string,
): ReadonlyArray<string> {
  return Array.filter(
    Array.flatMap(repositoryTargets(options, file, specifier), (target) => {
      const rel = repoRelative(options.root, target);
      return rel === undefined ? [] : [rel];
    }),
    (target) => owningWorkspace(options.workspaces, target) === workspace,
  );
}

const adapterIn = (
  { workspace, banned }: Layered,
  targets: ReadonlyArray<string>,
): string | undefined =>
  Option.getOrUndefined(
    Array.findFirst(targets, (target) => {
      const layer = layerOf(workspace, packageRelative(workspace, target));
      return layer !== undefined && banned.has(layer);
    }),
  );

const wiringIn = ({ workspace }: Walled, targets: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.filter(targets, (target) => isWiringFile(packageRelative(workspace, target)));

function adapterBehind(
  walled: Layered,
  barrel: string,
  seen: ReadonlyArray<string> = [],
): string | undefined {
  const file = resolve(walled.options.root, barrel);
  const targets = Array.flatMap(scanOf(file)?.modules ?? [], ({ specifier }) =>
    ownTargets(walled, file, specifier),
  );
  const visited = [...seen, barrel];
  const unseen = Array.filter(wiringIn(walled, targets), (target) => !visited.includes(target));
  return (
    adapterIn(walled, targets) ??
    Option.getOrUndefined(
      Array.findFirst(unseen, (target) =>
        Option.fromUndefinedOr(adapterBehind(walled, target, visited)),
      ),
    )
  );
}

function adapterReached(
  walled: Layered,
  file: string,
  specifier: string,
): ReachedAdapter | undefined {
  const targets = ownTargets(walled, file, specifier);
  const adapter = adapterIn(walled, targets);
  if (adapter !== undefined) {
    return { adapter };
  }
  const [barrel] = wiringIn(walled, targets);
  const behind = barrel === undefined ? undefined : adapterBehind(walled, barrel);
  return barrel === undefined || behind === undefined ? undefined : { adapter: behind, barrel };
}

function reachedDetail(
  { rel, workspace, layer }: Layered,
  { adapter, barrel }: ReachedAdapter,
): string {
  const through = barrel === undefined ? "" : ` through ${barrel}`;
  if (layer === "reads") {
    return `${rel} imports the adapter ${adapter}${through}; in ${describeWorkspace(workspace)} src/reads/** imports the core, other files under src/reads/**, and lower packages, never src/repo/** or src/http/**, not even for types.`;
  }
  if (layer !== undefined) {
    return `${rel} imports the adapter ${adapter}${through}; in ${describeWorkspace(workspace)} src/repo/** and src/drivers/** never import each other, not even for types.`;
  }
  if (isDomainReadPath(workspace, packageRelative(workspace, adapter))) {
    return `${rel} imports the read model ${adapter}${through}; in ${describeWorkspace(workspace)} src/reads/** imports the core and never the reverse, and a type counts too.`;
  }
  return barrel === undefined
    ? `${rel} imports the adapter ${adapter}; in ${describeWorkspace(workspace)} only src/index.ts, src/live.ts, and the adapters do, and a type counts too.`
    : `${rel} imports its own package's entry ${barrel}, which reaches the adapter ${adapter}; in ${describeWorkspace(workspace)} core and oracle files import the core module that declares the value or type instead.`;
}

export const adapterImports: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        'Keep adapters out of the core: in domain and vendor workspaces only src/repo/**, src/http/**, and the wiring files src/index.ts and src/live.ts may import src/repo/** or src/http/**, and no other file may reach them through its own src/index.ts or src/live.ts. Types count: import type, export type, import("./repo/orders.ts").Row, and typeof import("./repo/orders.ts") fail as a value import does. src/drivers/** of a vendor workspace that declares vendor: { drivers: true } is an adapter directory too: it may import src/http/** and be imported by it, but src/repo/** and src/drivers/** never import each other. src/reads/** of a domain workspace that declares domain: { reads: true } sits above the core: it may import the core and other files under src/reads/**, never src/repo/** or src/http/**, and of the production and oracle files only src/reads/**, the adapters, and the wiring files may import it. Every other production file and every *.oracle.test.* file requires an abstract port and takes shared types from the core; contract tests and testkits pass.',
    },
    schema: IO_WALLS_SCHEMA,
  },
  create(context) {
    const walled = walledFile(context, ADAPTER_KINDS, isCoreOrOracle);
    if (walled === undefined) {
      return {};
    }
    const { fileRelative, workspace } = walled;
    const layer = isProductionFile(fileRelative) ? layerOf(workspace, fileRelative) : undefined;
    const banned = layer === undefined ? ADAPTER_LAYERS : BANNED_LAYERS[layer];
    const isRepoWithoutDrivers = layer === "repo" && workspace.vendorDrivers !== true;
    if (isRepoWithoutDrivers || banned.size === 0 || isWiringFile(fileRelative)) {
      return {};
    }
    const layered: Layered = { ...walled, layer, banned };
    const file = resolve(context.filename);
    return {
      Program(node) {
        for (const use of scanIo(node).modules) {
          const reached = adapterReached(layered, file, use.specifier);
          if (reached !== undefined) {
            context.report({
              node: use.node,
              message: formatOxlintMessage(
                reachedDetail(layered, reached),
                LINT_RULE_META["starship/adapter-imports"],
              ),
            });
          }
        }
      },
    };
  },
};

function adapterRule(
  check: (walled: Walled, adapter: "repo" | "http", program: AstNode) => void,
): (context: RuleContext) => Record<string, RuleListener> {
  return (context) => {
    const walled = walledFile(context, ADAPTER_KINDS);
    const adapter = walled === undefined ? undefined : adapterOf(walled.fileRelative);
    if (walled === undefined || adapter === undefined) {
      return {};
    }
    return {
      Program(node) {
        check(walled, adapter, node);
      },
    };
  };
}

export const adapterIo: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require every production file under src/repo/** of a domain or vendor workspace to value-import the database set, and every one under src/http/** to value-import the HTTP set or another vendor workspace, or use fetch, XMLHttpRequest, or WebSocket, so pure code cannot hide from strict oracle ownership in an adapter directory. A *.page-script.{ts,mts,cts} file passes, since it runs in a remote browser page.",
    },
    schema: IO_WALLS_SCHEMA,
  },
  create(context) {
    return adapterRule((walled, adapter, program) => {
      const { options, workspace } = walled;
      if (hasAdapterIo(scanIo(program), { ...options, dir: workspace.dir }, adapter)) {
        return;
      }
      context.report({
        loc: FILE_START,
        message: formatOxlintMessage(
          `${walled.rel} sits in src/${adapter}/ but reaches no ${ADAPTER_IO[adapter]} module, so it is pure code hiding in an adapter directory.`,
          LINT_RULE_META["starship/adapter-io"],
        ),
      });
    })(context);
  },
};

export const adapterBranches: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Cap the branch points of production files under src/repo/** and src/http/** of domain and vendor workspaces, per function (maxBranches, default 6) and per file (maxFileBranches, default 12), counting as thin-shell does. A *.page-script.{ts,mts,cts} file has no cap.",
    },
    schema: IO_WALLS_SCHEMA,
  },
  create(context) {
    return adapterRule((walled, _adapter, program) => {
      const meta = LINT_RULE_META["starship/adapter-branches"];
      const message = (detail: string): string =>
        withGuardNote(
          formatOxlintMessage(detail, meta),
          "starship/adapter-branches",
          walled.options.guards,
          walled.rel,
        );
      const maxBranches = walled.options.maxBranches ?? DEFAULT_ADAPTER_MAX_BRANCHES;
      const maxFileBranches = walled.options.maxFileBranches ?? DEFAULT_ADAPTER_MAX_FILE_BRANCHES;
      const counts = fileBranchCounts(program);
      for (const fn of counts.functions) {
        if (fn.count > maxBranches) {
          context.report({
            node: fn.node,
            message: message(
              `\`${fn.name}\` in adapter ${walled.rel} has ${fn.count} branch points, over the ${maxBranches}-branch adapter budget. ${formatBranchSites(fn.sites)}`,
            ),
          });
        }
      }
      if (counts.total > maxFileBranches) {
        context.report({
          loc: FILE_START,
          message: message(
            `Adapter ${walled.rel} has ${counts.total} branch points, over the ${maxFileBranches}-branch file budget.`,
          ),
        });
      }
    })(context);
  },
};
