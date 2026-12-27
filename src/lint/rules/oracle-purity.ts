import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { Schema } from "effect";
import { parseSync } from "oxc-parser";
import type { StarshipKind } from "../../core/index.ts";
import { formatOxlintMessage, matchModulePattern } from "../../core/index.ts";
import { LINT_RULE_META } from "../meta.ts";
import { isOracleFile, isTestSupportFile } from "../test-files.ts";
import type { AstNode, RuleContext, RuleDefinition } from "./ast.ts";
import { propertyName, stringLiteralValue } from "./ast.ts";
import { isAstNode } from "./branches.ts";
import type { DatabaseEngine, GlobalUse, IoScan, ModuleUse } from "./io-modules.ts";
import { adapterOf, databaseEngineOf, globalEngineOf, isOrm, scanIo } from "./io-modules.ts";
import { repositoryTargets, ResolvablePackage } from "./resolve.ts";
import {
  cachedOptions,
  describeWorkspace,
  isLintedFile,
  owningWorkspace,
  repoRelative,
  SCOPE_SCHEMA_PROPERTIES,
  ScopeFields,
} from "./scope.ts";

const PurityOptions = Schema.Struct({
  ...ScopeFields,
  packages: Schema.optionalKey(Schema.Array(ResolvablePackage)),
  contractBoundaries: Schema.optionalKey(Schema.Array(Schema.String)),
  allowEmbeddedSqlite: Schema.optionalKey(Schema.Array(Schema.String)),
});

type PurityOptions = typeof PurityOptions.Type;

type Workspace = PurityOptions["workspaces"][number];

type Oracle = {
  readonly options: PurityOptions;
  readonly file: string;
  readonly rel: string;
  readonly workspace: Workspace;
};

type Reached = { readonly what: string; readonly through: ReadonlyArray<string> };

type KnownScan = { readonly stamp: string; readonly scan: IoScan | undefined };

const optionsOf = cachedOptions(Schema.decodeUnknownOption(PurityOptions));

const SCRIPT = /(?<!\.d)\.[cm]?[jt]sx?$/;

const ADAPTER_KINDS: ReadonlySet<StarshipKind> = new Set(["domain", "vendor"]);

const knownScans = new Map<string, KnownScan>();

function parseScan(path: string): IoScan | undefined {
  const parsed = parseSync(path, readFileSync(path, "utf8"), { preserveParens: false });
  const program: unknown = parsed.program;
  return isAstNode(program) ? scanIo(program) : undefined;
}

function scanOf(path: string): IoScan | undefined {
  const stats = SCRIPT.test(path) ? statSync(path, { throwIfNoEntry: false }) : undefined;
  if (stats?.isFile() !== true) {
    return undefined;
  }
  const stamp = `${stats.mtimeMs}:${stats.size}`;
  const known = knownScans.get(path);
  if (known?.stamp === stamp) {
    return known.scan;
  }
  const scan = parseScan(path);
  knownScans.set(path, { stamp, scan });
  return scan;
}

function engineImpurity(
  { options, workspace }: Oracle,
  engine: DatabaseEngine | undefined,
  name: string,
): string | undefined {
  const isAllowed =
    engine === "embedded SQLite" && options.allowEmbeddedSqlite?.includes(workspace.name) === true;
  return engine === undefined || isAllowed ? undefined : `${engine} (${name})`;
}

function moduleImpurity(oracle: Oracle, from: string, use: ModuleUse): string | undefined {
  const isBoundary = (oracle.options.contractBoundaries ?? []).some((pattern) =>
    matchModulePattern(pattern, use.specifier),
  );
  if (isBoundary) {
    return `a contract boundary ("${use.specifier}")`;
  }
  return (
    engineImpurity(oracle, databaseEngineOf(use), `"${use.specifier}"`) ??
    (isTestSupportFile(from) && isOrm(use.specifier) ? `an ORM ("${use.specifier}")` : undefined)
  );
}

const globalImpurity = (oracle: Oracle, use: GlobalUse): string | undefined =>
  engineImpurity(oracle, globalEngineOf(use), `\`${use.name}\``);

const firstDefined = <Item, Found>(
  items: ReadonlyArray<Item>,
  find: (item: Item) => Found | undefined,
): Found | undefined => {
  for (const item of items) {
    const found = find(item);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
};

function impurityIn(oracle: Oracle, file: string, scan: IoScan): string | undefined {
  return (
    firstDefined(scan.modules, (use) =>
      use.typeOnly ? undefined : moduleImpurity(oracle, file, use),
    ) ?? firstDefined(scan.globals, (use) => globalImpurity(oracle, use))
  );
}

function reachedFrom(oracle: Oracle, use: ModuleUse): Reached | undefined {
  const direct = moduleImpurity(oracle, oracle.file, use);
  if (direct !== undefined) {
    return { what: direct, through: [] };
  }
  const { root } = oracle.options;
  const cameFrom = new Map<string, string | undefined>(
    repositoryTargets(oracle.options, oracle.file, use.specifier).map((target) => [
      target,
      undefined,
    ]),
  );
  for (const file of cameFrom.keys()) {
    const scan = scanOf(file);
    if (scan === undefined) {
      continue;
    }
    const what = impurityIn(oracle, file, scan);
    if (what !== undefined) {
      return {
        what,
        through: pathTo(cameFrom, file).map((step) => repoRelative(root, step) ?? step),
      };
    }
    for (const next of scan.modules.filter(({ typeOnly }) => !typeOnly)) {
      for (const target of repositoryTargets(oracle.options, file, next.specifier)) {
        if (!cameFrom.has(target)) {
          cameFrom.set(target, file);
        }
      }
    }
  }
  return undefined;
}

function pathTo(
  cameFrom: ReadonlyMap<string, string | undefined>,
  file: string,
): ReadonlyArray<string> {
  const steps = [file];
  for (let at = cameFrom.get(file); at !== undefined; at = cameFrom.get(at)) {
    steps.unshift(at);
  }
  return steps;
}

function ownedAdapters(property: AstNode): ReadonlyArray<string> {
  const { value } = property;
  const isOwns = property.computed !== true && propertyName(property.key) === "owns";
  if (!isOwns || !isAstNode(value) || value.type !== "ArrayExpression") {
    return [];
  }
  return (value.elements ?? []).flatMap((element) => {
    const entry = stringLiteralValue(element);
    return entry === undefined || adapterOf(entry) === undefined ? [] : [entry];
  });
}

function oracleOf(context: RuleContext): Oracle | undefined {
  const options = isLintedFile(context.filename) ? optionsOf(context.options) : undefined;
  const file = resolve(context.filename);
  const rel =
    options === undefined || !isOracleFile(file) ? undefined : repoRelative(options.root, file);
  const workspace =
    options === undefined || rel === undefined
      ? undefined
      : owningWorkspace(options.workspaces, rel);
  return options === undefined || rel === undefined || workspace === undefined
    ? undefined
    : { options, file, rel, workspace };
}

export const oraclePurity: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep databases out of *.oracle.test.* files: no module that the file imports, directly or through testkits, production modules, and workspace packages, may value-import a database engine, client, or driver, use Bun.SQL, Bun.sql, or Bun.redis, or import a contractBoundaries module; the oracle and its testkits import no ORM; and in domain and vendor workspaces `owns` never names src/repo/** or src/http/**. allowEmbeddedSqlite lets the packages it lists use SQLite.",
    },
    schema: [
      {
        type: "object",
        properties: {
          ...SCOPE_SCHEMA_PROPERTIES,
          packages: { type: "array", items: { type: "object" } },
          contractBoundaries: { type: "array", items: { type: "string" } },
          allowEmbeddedSqlite: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const oracle = oracleOf(context);
    if (oracle === undefined) {
      return {};
    }
    const { rel, workspace } = oracle;
    const report = (node: AstNode, detail: string): void => {
      context.report({
        node,
        message: formatOxlintMessage(detail, LINT_RULE_META["starship/oracle-purity"]),
      });
    };
    const reported = new Set<string>();
    const reportReached = (node: AstNode, { what, through }: Reached): void => {
      if (reported.has(what)) {
        return;
      }
      reported.add(what);
      const path = through.length === 0 ? "" : ` through ${through.join(" -> ")}`;
      report(node, `${rel} reaches ${what}${path}.`);
    };
    return {
      Program(node) {
        const scan = scanIo(node);
        for (const use of scan.modules) {
          const reached = use.typeOnly ? undefined : reachedFrom(oracle, use);
          if (reached !== undefined) {
            reportReached(use.node, reached);
          }
        }
        for (const use of scan.globals) {
          const what = globalImpurity(oracle, use);
          if (what !== undefined) {
            reportReached(use.node, { what, through: [] });
          }
        }
      },
      Property(node) {
        for (const entry of ADAPTER_KINDS.has(workspace.kind) ? ownedAdapters(node) : []) {
          report(
            node,
            `${rel} owns the adapter "${entry}"; in ${describeWorkspace(workspace)} src/repo/** and src/http/** are I/O, which a contract test checks.`,
          );
        }
      },
    };
  },
};
