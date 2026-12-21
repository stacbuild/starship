import { matchModulePattern, matchPackagePattern, packageNameOf } from "../../core/index.ts";
import type { AstNode } from "./ast.ts";
import { memberName, propertyName, stringLiteralValue } from "./ast.ts";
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

type GlobalUse = {
  readonly node: AstNode;
  readonly name: string;
};

export type IoScan = {
  readonly modules: ReadonlyArray<ModuleUse>;
  readonly globals: ReadonlyArray<GlobalUse>;
};

export type IoClass = "database" | "HTTP" | "other I/O";

const DATABASE_PACKAGES: ReadonlyArray<string> = [
  "drizzle-orm",
  "@effect/sql",
  "@effect/sql-*",
  "pg",
  "postgres",
  "kysely",
  "@prisma/client",
  "@neondatabase/serverless",
  "@planetscale/database",
];

const DATABASE_MODULES: ReadonlyArray<string> = ["effect/sql", "effect/unstable/sql"];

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

const HTTP_GLOBALS: ReadonlySet<string> = new Set(["fetch", "XMLHttpRequest", "WebSocket"]);

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["globalThis", "window", "self", "global"]);

export const BUN_IO_MEMBERS: ReadonlySet<string> = new Set([
  "spawn",
  "spawnSync",
  "$",
  "file",
  "write",
  "serve",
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

export function isDatabaseModule(sets: IoSets, specifier: string): boolean {
  return (
    (sets.databasePackage !== undefined && matchPackagePattern(sets.databasePackage, specifier)) ||
    anyPackage([...DATABASE_PACKAGES, ...(sets.ormPackages ?? [])], specifier) ||
    anyModule(DATABASE_MODULES, specifier)
  );
}

function isPlatformHttp(use: Pick<ModuleUse, "specifier" | "names">): boolean {
  const name = packageNameOf(use.specifier);
  if (!PLATFORM_PACKAGE.test(name)) {
    return false;
  }
  const [module] = use.specifier.slice(name.length + 1).split("/");
  if (module !== undefined && module !== "") {
    return PLATFORM_HTTP_MODULE.test(module);
  }
  return (
    use.names === undefined || use.names.some((imported) => PLATFORM_HTTP_MODULE.test(imported))
  );
}

export function isHttpModule(sets: IoSets, use: Pick<ModuleUse, "specifier" | "names">): boolean {
  return (
    anyModule(HTTP_MODULES, use.specifier) ||
    anyPackage([...HTTP_PACKAGES, ...(sets.httpPackages ?? [])], use.specifier) ||
    isPlatformHttp(use)
  );
}

function isOtherIoModule(specifier: string): boolean {
  return anyModule(OTHER_IO_MODULES, specifier);
}

export function moduleIoOf(sets: IoSets, use: ModuleUse): IoClass | undefined {
  if (use.typeOnly) {
    return undefined;
  }
  if (isDatabaseModule(sets, use.specifier)) {
    return "database";
  }
  if (isHttpModule(sets, use)) {
    return "HTTP";
  }
  return isOtherIoModule(use.specifier) ? "other I/O" : undefined;
}

export function globalIoOf(use: GlobalUse): IoClass {
  return use.name.startsWith("Bun.") ? "other I/O" : "HTTP";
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

function isBinding(node: AstNode, ancestors: ReadonlyArray<AstNode>): boolean {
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
    default:
      return inPattern(node, parent, ancestors.at(-2));
  }
}

function isReference(node: AstNode, ancestors: ReadonlyArray<AstNode>): boolean {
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

const inTypeContext = (ancestors: ReadonlyArray<AstNode>): boolean =>
  ancestors.some((ancestor) => TYPE_CONTEXTS.has(ancestor.type));

function globalUseOf(node: AstNode, ancestors: ReadonlyArray<AstNode>): GlobalUse | undefined {
  if (node.type === "Identifier") {
    return node.name !== undefined &&
      HTTP_GLOBALS.has(node.name) &&
      !isBinding(node, ancestors) &&
      isReference(node, ancestors)
      ? { node, name: node.name }
      : undefined;
  }
  if (node.type !== "MemberExpression" || node.object?.type !== "Identifier") {
    return undefined;
  }
  const holder = node.object.name ?? "";
  const member = memberName(node) ?? "";
  if (GLOBAL_OBJECTS.has(holder) && HTTP_GLOBALS.has(member)) {
    return { node, name: `${holder}.${member}` };
  }
  return holder === "Bun" && BUN_IO_MEMBERS.has(member)
    ? { node, name: `Bun.${member}` }
    : undefined;
}

function rootName(use: GlobalUse): string {
  return use.name.split(".")[0] ?? use.name;
}

export function scanIo(program: AstNode): IoScan {
  const modules: Array<ModuleUse> = [];
  const globals: Array<GlobalUse> = [];
  const bound = new Set<string>();
  walkAst(program, (node, ancestors) => {
    const module = moduleUseOf(node, ancestors.at(-1));
    if (module !== undefined) {
      modules.push(module);
    }
    if (node.type === "Identifier" && node.name !== undefined && isBinding(node, ancestors)) {
      bound.add(node.name);
    }
    const global = inTypeContext(ancestors) ? undefined : globalUseOf(node, ancestors);
    if (global !== undefined) {
      globals.push(global);
    }
  });
  return { modules, globals: globals.filter((use) => !bound.has(rootName(use))) };
}
