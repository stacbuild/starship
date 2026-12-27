import { matchModulePattern, matchPackagePattern, packageNameOf } from "../../core/index.ts";
import type { AstNode } from "./ast.ts";
import { memberName, propertyName, stringLiteralValue, unwrapTypeWrappers } from "./ast.ts";
import { declaringScope } from "./bindings.ts";
import { FUNCTION_TYPES, walkAst } from "./branches.ts";

export type IoSets = {
  readonly databasePackage?: string | undefined;
  readonly ormPackages?: ReadonlyArray<string> | undefined;
  readonly httpPackages?: ReadonlyArray<string> | undefined;
};

export type ModuleUse = {
  readonly node: AstNode;
  readonly specifier: string;
  readonly names: ReadonlyArray<string> | undefined;
  readonly typeOnly: boolean;
};

export type GlobalUse = {
  readonly node: AstNode;
  readonly name: string;
};

export type IoScan = {
  readonly modules: ReadonlyArray<ModuleUse>;
  readonly globals: ReadonlyArray<GlobalUse>;
};

export type IoClass = "database" | "HTTP" | "other I/O";

const ORM_PACKAGES: ReadonlyArray<string> = ["drizzle-orm", "kysely"];

const DATABASE_PACKAGES: ReadonlyArray<string> = ["@effect/sql", ...ORM_PACKAGES];

const DATABASE_MODULES: ReadonlyArray<string> = ["effect/sql", "effect/unstable/sql"];

const EMBEDDED_SQLITE_MODULES: ReadonlyArray<string> = [
  "bun:sqlite",
  "node:sqlite",
  "sqlite",
  "sqlite3",
  "better-sqlite3",
  "sql.js",
  "wa-sqlite",
  "@sqlite.org/sqlite-wasm",
  "@effect/sql-sqlite-*",
  "drizzle-orm/better-sqlite3",
  "drizzle-orm/bun-sqlite",
  "drizzle-orm/node-sqlite",
  "drizzle-orm/sql-js",
];

const DATABASE_ENGINE_MODULES: ReadonlyArray<string> = [
  "@electric-sql/pglite",
  "@electric-sql/pglite-*",
  "embedded-postgres",
  "pg",
  "pg-mem",
  "pg-native",
  "postgres",
  "@effect/sql-*",
  "@neondatabase/serverless",
  "@planetscale/database",
  "@prisma/client",
  "@vercel/postgres",
  "@libsql/client",
  "libsql",
  "@duckdb/*",
  "duckdb",
  "mysql",
  "mysql2",
  "mariadb",
  "mssql",
  "tedious",
  "mongodb",
  "mongoose",
  "ioredis",
  "redis",
  "@redis/client",
  "@upstash/redis",
  "drizzle-orm/bun-sql",
  "drizzle-orm/effect-pglite",
  "drizzle-orm/effect-postgres",
  "drizzle-orm/libsql",
  "drizzle-orm/mysql2",
  "drizzle-orm/neon-http",
  "drizzle-orm/neon-serverless",
  "drizzle-orm/node-postgres",
  "drizzle-orm/pglite",
  "drizzle-orm/planetscale-serverless",
  "drizzle-orm/postgres-js",
  "drizzle-orm/vercel-postgres",
];

const HTTP_PACKAGES: ReadonlyArray<string> = [
  "undici",
  "node-fetch",
  "axios",
  "ky",
  "got",
  "ofetch",
];

const HTTP_MODULES: ReadonlyArray<string> = [
  "effect/http",
  "effect/unstable/http",
  "node:http",
  "node:https",
  "node:http2",
  "http",
  "https",
  "http2",
];

const OTHER_IO_MODULES: ReadonlyArray<string> = [
  "node:fs",
  "node:net",
  "node:child_process",
  "fs",
  "net",
  "child_process",
  "bun",
  "bun:*",
  "cloudflare:*",
];

const PLATFORM_PACKAGE = /^@effect\/platform(?:-[a-z0-9-]+)?$/;

const PLATFORM_HTTP_MODULE = /^(?!HttpApi)[A-Za-z]*Http[A-Za-z]*$/;

const HTTP_API_MODULES: ReadonlyArray<string> = ["effect/http-api", "effect/unstable/httpapi"];

const HTTP_API_CLIENT = "HttpApiClient";

const HTTP_GLOBALS: ReadonlySet<string> = new Set(["fetch", "XMLHttpRequest", "WebSocket"]);

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["globalThis", "window", "self", "global"]);

const BUN = "Bun";

export const BUN_IO_MEMBERS: ReadonlySet<string> = new Set([
  "spawn",
  "spawnSync",
  "$",
  "file",
  "write",
  "serve",
]);

const BUN_SQL = "SQL";

const BUN_DATABASE_MEMBERS: ReadonlySet<string> = new Set([
  BUN_SQL,
  "sql",
  "postgres",
  "redis",
  "RedisClient",
]);

const TYPE_CONTEXTS: ReadonlySet<string> = new Set([
  "TSTypeAnnotation",
  "TSTypeReference",
  "TSTypeQuery",
  "TSTypeAliasDeclaration",
  "TSInterfaceDeclaration",
  "TSTypeParameterInstantiation",
  "TSTypeParameterDeclaration",
  "TSClassImplements",
  "TSInterfaceHeritage",
  "TSQualifiedName",
  "TSDeclareFunction",
  "TSTypeLiteral",
  "TSImportType",
]);

const NON_REFERENCE_PARENTS: ReadonlySet<string> = new Set([
  "ImportSpecifier",
  "ImportDefaultSpecifier",
  "ImportNamespaceSpecifier",
  "ExportSpecifier",
  "LabeledStatement",
  "BreakStatement",
  "ContinueStatement",
  "MetaProperty",
]);

const ADAPTER_DIRS: ReadonlyArray<readonly ["repo" | "http", string]> = [
  ["repo", "src/repo/"],
  ["http", "src/http/"],
];

export function adapterOf(fileRelative: string): "repo" | "http" | undefined {
  const path = fileRelative.replaceAll("\\", "/").replace(/^\.\//, "");
  return ADAPTER_DIRS.find(([, dir]) => path.startsWith(dir))?.[0];
}

const anyPackage = (patterns: ReadonlyArray<string>, specifier: string): boolean =>
  patterns.some((pattern) => matchPackagePattern(pattern, specifier));

const anyModule = (patterns: ReadonlyArray<string>, specifier: string): boolean =>
  patterns.some((pattern) => matchModulePattern(pattern, specifier));

export type DatabaseEngine = "embedded SQLite" | "a database engine";

function moduleEngineOf(specifier: string): DatabaseEngine | undefined {
  if (anyModule(EMBEDDED_SQLITE_MODULES, specifier)) {
    return "embedded SQLite";
  }
  return anyModule(DATABASE_ENGINE_MODULES, specifier) ? "a database engine" : undefined;
}

function bunEngineOf(member: string): DatabaseEngine | undefined {
  if (member === BUN_SQL) {
    return "embedded SQLite";
  }
  return BUN_DATABASE_MEMBERS.has(member) ? "a database engine" : undefined;
}

const bunDatabaseNames = (use: Pick<ModuleUse, "specifier" | "names">): ReadonlyArray<string> =>
  use.specifier === "bun" ? (use.names ?? []).filter((name) => BUN_DATABASE_MEMBERS.has(name)) : [];

export function databaseEngineOf(
  use: Pick<ModuleUse, "specifier" | "names">,
): DatabaseEngine | undefined {
  const engines = bunDatabaseNames(use).map(bunEngineOf);
  return (
    moduleEngineOf(use.specifier) ??
    engines.find((engine) => engine === "a database engine") ??
    engines[0]
  );
}

export const isOrm = (specifier: string): boolean => anyPackage(ORM_PACKAGES, specifier);

export function globalEngineOf({ name }: Pick<GlobalUse, "name">): DatabaseEngine | undefined {
  return name.startsWith(`${BUN}.`) ? bunEngineOf(name.slice(BUN.length + 1)) : undefined;
}

const WIRING_FILE = /^src\/index\.[cm]?tsx?$/;

export const isWiringFile = (fileRelative: string): boolean => WIRING_FILE.test(fileRelative);

export function isDatabaseModule(sets: IoSets, specifier: string): boolean {
  return (
    moduleEngineOf(specifier) !== undefined ||
    (sets.databasePackage !== undefined && matchPackagePattern(sets.databasePackage, specifier)) ||
    anyPackage([...DATABASE_PACKAGES, ...(sets.ormPackages ?? [])], specifier) ||
    anyModule(DATABASE_MODULES, specifier)
  );
}

const isPlatformHttpName = (name: string): boolean =>
  name === HTTP_API_CLIENT || PLATFORM_HTTP_MODULE.test(name);

function isPlatformHttp(use: Pick<ModuleUse, "specifier" | "names">): boolean {
  const name = packageNameOf(use.specifier);
  if (!PLATFORM_PACKAGE.test(name)) {
    return false;
  }
  const [module] = use.specifier.slice(name.length + 1).split("/");
  if (module !== undefined && module !== "") {
    return isPlatformHttpName(module);
  }
  return use.names === undefined || use.names.some(isPlatformHttpName);
}

function isHttpApiClient(use: Pick<ModuleUse, "specifier" | "names">): boolean {
  const base = HTTP_API_MODULES.find((module) => matchModulePattern(module, use.specifier));
  if (base === undefined) {
    return false;
  }
  const [module] = use.specifier.slice(base.length + 1).split("/");
  return module !== undefined && module !== ""
    ? module === HTTP_API_CLIENT
    : use.names?.includes(HTTP_API_CLIENT) === true;
}

export function isHttpModule(sets: IoSets, use: Pick<ModuleUse, "specifier" | "names">): boolean {
  return (
    anyModule(HTTP_MODULES, use.specifier) ||
    anyPackage([...HTTP_PACKAGES, ...(sets.httpPackages ?? [])], use.specifier) ||
    isPlatformHttp(use) ||
    isHttpApiClient(use)
  );
}

function isOtherIoModule(specifier: string): boolean {
  return anyModule(OTHER_IO_MODULES, specifier);
}

export function moduleIoOf(sets: IoSets, use: ModuleUse): IoClass | undefined {
  if (use.typeOnly) {
    return undefined;
  }
  if (isDatabaseModule(sets, use.specifier) || bunDatabaseNames(use).length > 0) {
    return "database";
  }
  if (isHttpModule(sets, use)) {
    return "HTTP";
  }
  return isOtherIoModule(use.specifier) ? "other I/O" : undefined;
}

export function globalIoOf(use: GlobalUse): IoClass {
  if (globalEngineOf(use) !== undefined) {
    return "database";
  }
  return use.name.startsWith(`${BUN}.`) ? "other I/O" : "HTTP";
}

function allTyped(specifiers: ReadonlyArray<AstNode | null>, field: "importKind" | "exportKind") {
  return specifiers.length > 0 && specifiers.every((specifier) => specifier?.[field] === "type");
}

function importUse(node: AstNode, specifier: string): ModuleUse {
  const specifiers = node.specifiers ?? [];
  const whole =
    specifiers.length === 0 || specifiers.some((item) => item?.type !== "ImportSpecifier");
  return {
    node,
    specifier,
    names: whole
      ? undefined
      : specifiers.flatMap((item) =>
          item === null || item.importKind === "type" ? [] : [propertyName(item.imported) ?? ""],
        ),
    typeOnly: node.importKind === "type" || allTyped(specifiers, "importKind"),
  };
}

function exportUse(node: AstNode, specifier: string): ModuleUse {
  const specifiers = node.specifiers ?? [];
  return {
    node,
    specifier,
    names:
      node.type === "ExportAllDeclaration"
        ? undefined
        : specifiers.flatMap((item) =>
            item === null || item.exportKind === "type" ? [] : [propertyName(item.local) ?? ""],
          ),
    typeOnly: node.exportKind === "type" || allTyped(specifiers, "exportKind"),
  };
}

function moduleUseOf(node: AstNode, parent: AstNode | undefined): ModuleUse | undefined {
  switch (node.type) {
    case "ImportDeclaration": {
      const specifier = stringLiteralValue(node.source);
      return specifier === undefined ? undefined : importUse(node, specifier);
    }
    case "ExportNamedDeclaration":
    case "ExportAllDeclaration": {
      const specifier = stringLiteralValue(node.source);
      return specifier === undefined ? undefined : exportUse(node, specifier);
    }
    case "ImportExpression": {
      const specifier = stringLiteralValue(node.source);
      return specifier === undefined
        ? undefined
        : { node, specifier, names: undefined, typeOnly: false };
    }
    case "TSExternalModuleReference": {
      const specifier = stringLiteralValue(node.expression);
      return specifier === undefined
        ? undefined
        : { node, specifier, names: undefined, typeOnly: parent?.importKind === "type" };
    }
    case "CallExpression": {
      const specifier =
        node.callee?.type === "Identifier" && node.callee.name === "require"
          ? stringLiteralValue(node.arguments?.[0])
          : undefined;
      return specifier === undefined
        ? undefined
        : { node, specifier, names: undefined, typeOnly: false };
    }
    default:
      return undefined;
  }
}

function inPattern(node: AstNode, parent: AstNode, grandparent: AstNode | undefined): boolean {
  switch (parent.type) {
    case "ArrayPattern":
    case "RestElement":
      return true;
    case "AssignmentPattern":
      return parent.left === node;
    case "Property":
      return grandparent?.type === "ObjectPattern" && parent.value === node;
    default:
      return false;
  }
}

export function isBinding(node: AstNode, ancestors: ReadonlyArray<AstNode>): boolean {
  const parent = ancestors.at(-1);
  if (parent === undefined) {
    return false;
  }
  if (FUNCTION_TYPES.has(parent.type)) {
    return parent.id === node || (parent.params ?? []).includes(node);
  }
  switch (parent.type) {
    case "VariableDeclarator":
      return parent.id === node;
    case "ClassDeclaration":
    case "ClassExpression":
      return parent.id === node;
    case "ImportSpecifier":
    case "ImportDefaultSpecifier":
    case "ImportNamespaceSpecifier":
      return parent.local === node;
    case "CatchClause":
      return parent.param === node;
    case "TSParameterProperty":
      return parent.parameter === node;
    default:
      return inPattern(node, parent, ancestors.at(-2));
  }
}

export function isReference(node: AstNode, ancestors: ReadonlyArray<AstNode>): boolean {
  const parent = ancestors.at(-1);
  if (parent === undefined) {
    return true;
  }
  if (NON_REFERENCE_PARENTS.has(parent.type)) {
    return false;
  }
  switch (parent.type) {
    case "MemberExpression":
      return parent.object === node || parent.computed === true;
    case "Property":
      return parent.value === node || (parent.computed === true && parent.key === node);
    case "MethodDefinition":
    case "PropertyDefinition":
      return parent.key !== node || parent.computed === true;
    default:
      return true;
  }
}

export const inTypeContext = (ancestors: ReadonlyArray<AstNode>): boolean =>
  ancestors.some((ancestor) => TYPE_CONTEXTS.has(ancestor.type));

function holderUse(node: AstNode, holder: string, member: string): GlobalUse | undefined {
  if (GLOBAL_OBJECTS.has(holder) && HTTP_GLOBALS.has(member)) {
    return { node, name: `${holder}.${member}` };
  }
  return holder === BUN && (BUN_IO_MEMBERS.has(member) || BUN_DATABASE_MEMBERS.has(member))
    ? { node, name: `${BUN}.${member}` }
    : undefined;
}

function destructured(
  pattern: AstNode | null | undefined,
  source: AstNode | null | undefined,
): ReadonlyArray<GlobalUse> {
  const holder = unwrapTypeWrappers(source);
  if (pattern?.type !== "ObjectPattern" || holder?.type !== "Identifier") {
    return [];
  }
  return (pattern.properties ?? []).flatMap((property) => {
    const key =
      property?.type !== "Property"
        ? undefined
        : property.computed === true
          ? stringLiteralValue(property.key)
          : propertyName(property.key);
    const use =
      property === null || key === undefined
        ? undefined
        : holderUse(property, holder.name ?? "", key);
    return use === undefined ? [] : [use];
  });
}

function globalUsesOf(node: AstNode, ancestors: ReadonlyArray<AstNode>): ReadonlyArray<GlobalUse> {
  switch (node.type) {
    case "Identifier":
      return node.name !== undefined &&
        HTTP_GLOBALS.has(node.name) &&
        !isBinding(node, ancestors) &&
        isReference(node, ancestors)
        ? [{ node, name: node.name }]
        : [];
    case "MemberExpression": {
      const use =
        node.object?.type === "Identifier"
          ? holderUse(node, node.object.name ?? "", memberName(node) ?? "")
          : undefined;
      return use === undefined ? [] : [use];
    }
    case "VariableDeclarator":
      return destructured(node.id, node.init);
    case "AssignmentExpression":
      return destructured(node.left, node.right);
    default:
      return [];
  }
}

function rootName(use: GlobalUse): string {
  return use.name.split(".")[0] ?? use.name;
}

type GlobalCandidate = {
  readonly use: GlobalUse;
  readonly chain: ReadonlyArray<AstNode>;
};

type ScopeNames = {
  readonly declare: (node: AstNode, ancestors: ReadonlyArray<AstNode>) => void;
  readonly shadows: (name: string, chain: ReadonlyArray<AstNode>) => boolean;
};

export function scopeNames(): ScopeNames {
  const declared = new Map<AstNode, Set<string>>();
  return {
    declare: (node, ancestors) => {
      const scope =
        node.type === "Identifier" && node.name !== undefined && isBinding(node, ancestors)
          ? declaringScope(node, ancestors)
          : undefined;
      if (scope !== undefined && node.name !== undefined) {
        declared.set(scope, (declared.get(scope) ?? new Set()).add(node.name));
      }
    },
    shadows: (name, chain) => chain.some((scope) => declared.get(scope)?.has(name) === true),
  };
}

export function scanIo(program: AstNode): IoScan {
  const modules: Array<ModuleUse> = [];
  const candidates: Array<GlobalCandidate> = [];
  const names = scopeNames();
  walkAst(program, (node, ancestors) => {
    const module = moduleUseOf(node, ancestors.at(-1));
    if (module !== undefined) {
      modules.push(module);
    }
    names.declare(node, ancestors);
    if (!inTypeContext(ancestors)) {
      for (const use of globalUsesOf(node, ancestors)) {
        candidates.push({ use, chain: [...ancestors] });
      }
    }
  });
  return {
    modules,
    globals: candidates.flatMap(({ use, chain }) =>
      names.shadows(rootName(use), chain) ? [] : [use],
    ),
  };
}
