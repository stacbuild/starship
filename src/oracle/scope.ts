import { Array, Function, String } from "effect";
import type { AstNode } from "./ast.ts";
import {
  keyName,
  list,
  memberName,
  propertyName,
  single,
  stringValue,
  unwrap,
  walk,
} from "./ast.ts";

type Declaration =
  | {
      readonly kind: "import";
      readonly node: AstNode;
      readonly source: string;
      readonly imported: string;
      readonly namespace: boolean;
      readonly typeOnly: boolean;
    }
  | {
      readonly kind: "variable";
      readonly node: AstNode;
      readonly declarationKind: string;
      readonly path: ReadonlyArray<string> | undefined;
    }
  | { readonly kind: "function"; readonly node: AstNode }
  | { readonly kind: "other"; readonly node: AstNode };

export type SymbolicValue = {
  readonly root: string;
  readonly path: ReadonlyArray<string>;
};

export const FUNCTION_TYPES: ReadonlySet<string> = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

const GLOBAL_ALIASES = new Set(["globalThis", "window", "self", "global"]);

const ORACLE_MODULES = new Set([
  "@stacbuild/starship/oracle",
  "@stacbuild/starship/oracle/route",
  "@tanstack/oracles",
  "@tanstack/oracles/route",
]);

export const ORACLE_MODULE = "module:@stacbuild/starship/oracle";

export const FAST_CHECK_MODULE = "module:fast-check";

const MODULE_ALIASES: ReadonlyMap<string, string> = new Map([
  ["crypto", "node:crypto"],
  ["timers", "node:timers"],
  ["perf_hooks", "node:perf_hooks"],
  ["process", "node:process"],
]);

const OBJECT_DEFAULTS = new Set([
  "fast-check",
  "node:crypto",
  "node:timers",
  "node:perf_hooks",
  "node:process",
]);

const MAX_DEPTH = 12;

const scopeCache = new WeakMap<AstNode, ReadonlyMap<string, Declaration>>();

type Bind = (name: string, path: ReadonlyArray<string> | undefined) => void;

export const bindPattern: {
  (
    path: ReadonlyArray<string> | undefined,
    bind: Bind,
  ): (pattern: AstNode | null | undefined) => void;
  (pattern: AstNode | null | undefined, path: ReadonlyArray<string> | undefined, bind: Bind): void;
} = Function.dual(
  3,
  (
    pattern: AstNode | null | undefined,
    path: ReadonlyArray<string> | undefined,
    bind: Bind,
  ): void => {
    if (pattern === null || pattern === undefined) {
      return;
    }
    switch (pattern.type) {
      case "Identifier":
        if (pattern.name !== undefined) {
          bind(pattern.name, path);
        }
        return;
      case "ObjectPattern":
        for (const property of pattern.properties ?? []) {
          if (property?.type === "Property") {
            const key = propertyName(property);
            const value = single(property.value);
            bindPattern(
              value,
              path === undefined || key === undefined ? undefined : [...path, key],
              bind,
            );
          } else if (property?.type === "RestElement") {
            bindPattern(property.argument, undefined, bind);
          }
        }
        return;
      case "ArrayPattern":
        for (const element of pattern.elements ?? []) {
          bindPattern(element, undefined, bind);
        }
        return;
      case "AssignmentPattern":
        bindPattern(pattern.left, path, bind);
        return;
      case "RestElement":
        bindPattern(pattern.argument, undefined, bind);
        return;
      case "TSParameterProperty":
        bindPattern(pattern.parameter, undefined, bind);
        return;
      default:
        return;
    }
  },
);

function importSource(statement: AstNode): string {
  const source = stringValue(statement.source) ?? "";
  return MODULE_ALIASES.get(source) ?? source;
}

function declareImport(
  statement: AstNode,
  add: (name: string, declaration: Declaration) => void,
): void {
  const source = importSource(statement);
  const typeOnly = statement.importKind === "type";
  for (const specifier of statement.specifiers ?? []) {
    const local = specifier?.local?.name;
    if (specifier === null || local === undefined) {
      continue;
    }
    const namespace = specifier.type === "ImportNamespaceSpecifier";
    const imported =
      specifier.type === "ImportSpecifier" ? (keyName(specifier.imported) ?? local) : "default";
    add(local, {
      kind: "import",
      node: specifier,
      source,
      imported,
      namespace,
      typeOnly: typeOnly || specifier.importKind === "type",
    });
  }
}

function declareStatement(
  raw: AstNode,
  add: (name: string, declaration: Declaration) => void,
): void {
  const statement =
    (raw.type === "ExportNamedDeclaration" || raw.type === "ExportDefaultDeclaration") &&
    single(raw.declaration) !== undefined
      ? (single(raw.declaration) ?? raw)
      : raw;
  switch (statement.type) {
    case "VariableDeclaration":
      for (const declarator of statement.declarations ?? []) {
        bindPattern(declarator.id, [], (name, path) => {
          add(name, {
            kind: "variable",
            node: declarator,
            declarationKind: statement.kind ?? "var",
            path,
          });
        });
      }
      return;
    case "FunctionDeclaration":
      if (statement.id?.name !== undefined) {
        add(statement.id.name, { kind: "function", node: statement });
      }
      return;
    case "ClassDeclaration":
    case "TSEnumDeclaration":
    case "TSDeclareFunction":
    case "TSModuleDeclaration":
      if (statement.id?.type === "Identifier" && statement.id.name !== undefined) {
        add(statement.id.name, { kind: "other", node: statement });
      }
      return;
    case "ImportDeclaration":
      declareImport(statement, add);
      return;
    default:
      return;
  }
}

function declareHoistedVars(
  statements: ReadonlyArray<AstNode>,
  add: (name: string, declaration: Declaration) => void,
): void {
  for (const statement of statements) {
    walk(statement, (node) => {
      if (FUNCTION_TYPES.has(node.type) || node.type === "ClassBody") {
        return false;
      }
      if (node.type === "VariableDeclaration" && node.kind === "var") {
        declareStatement(node, add);
      }
      return true;
    });
  }
}

function isFunctionBody(node: AstNode): boolean {
  const parent = node.parent ?? undefined;
  return parent !== undefined && FUNCTION_TYPES.has(parent.type) && single(parent.body) === node;
}

function collectScope(node: AstNode): ReadonlyMap<string, Declaration> | undefined {
  const map = new Map<string, Declaration>();
  const add = (name: string, declaration: Declaration): void => {
    if (!map.has(name)) {
      map.set(name, declaration);
    }
  };
  switch (node.type) {
    case "Program":
    case "BlockStatement":
    case "StaticBlock": {
      const statements = list(node.body);
      for (const statement of statements) {
        declareStatement(statement, add);
      }
      if (node.type !== "BlockStatement" || isFunctionBody(node)) {
        declareHoistedVars(statements, add);
      }
      return map;
    }
    case "SwitchStatement":
      for (const branch of node.cases ?? []) {
        for (const statement of list(branch.consequent)) {
          declareStatement(statement, add);
        }
      }
      return map;
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      for (const param of node.params ?? []) {
        bindPattern(param, undefined, (name) => {
          add(name, { kind: "other", node });
        });
      }
      if (node.type === "FunctionExpression" && node.id?.name !== undefined) {
        add(node.id.name, { kind: "function", node });
      }
      return map;
    case "CatchClause":
      bindPattern(node.param, undefined, (name) => {
        add(name, { kind: "other", node });
      });
      return map;
    case "ForStatement":
    case "ForInStatement":
    case "ForOfStatement": {
      const head = node.type === "ForStatement" ? node.init : node.left;
      if (head?.type === "VariableDeclaration") {
        declareStatement(head, add);
      }
      return map;
    }
    case "ClassExpression":
    case "ClassDeclaration":
      if (node.id?.name !== undefined) {
        add(node.id.name, { kind: "other", node });
      }
      return map;
    default:
      return undefined;
  }
}

function scopeOf(node: AstNode): ReadonlyMap<string, Declaration> | undefined {
  const cached = scopeCache.get(node);
  if (cached !== undefined) {
    return cached;
  }
  const collected = collectScope(node);
  if (collected !== undefined) {
    scopeCache.set(node, collected);
  }
  return collected;
}

export function declarationOf(identifier: AstNode): Declaration | undefined {
  const name = identifier.name;
  if (name === undefined) {
    return undefined;
  }
  let node = identifier.parent ?? undefined;
  while (node !== undefined) {
    const found = scopeOf(node)?.get(name);
    if (found !== undefined) {
      return found;
    }
    node = node.parent ?? undefined;
  }
  return undefined;
}

function normalize(root: string, path: ReadonlyArray<string>): SymbolicValue {
  let currentRoot = root;
  let currentPath = path;
  while (true) {
    const [head, ...rest] = currentPath;
    if (
      String.startsWith("global:")(currentRoot) &&
      GLOBAL_ALIASES.has(String.slice(7)(currentRoot)) &&
      head !== undefined
    ) {
      currentRoot = `global:${head}`;
      currentPath = rest;
    } else if (
      String.startsWith("module:")(currentRoot) &&
      ORACLE_MODULES.has(String.slice(7)(currentRoot)) &&
      currentRoot !== ORACLE_MODULE
    ) {
      currentRoot = ORACLE_MODULE;
    } else if (currentRoot === ORACLE_MODULE && head === "fc") {
      currentRoot = FAST_CHECK_MODULE;
      currentPath = rest;
    } else if (currentRoot === "module:node:process") {
      currentRoot = "global:process";
    } else if (currentRoot === "module:node:timers" && head !== undefined) {
      currentRoot = `global:${head}`;
      currentPath = rest;
    } else if (currentRoot === "module:node:perf_hooks" && head === "performance") {
      currentRoot = "global:performance";
      currentPath = rest;
    } else if (currentRoot === "module:node:crypto" && head === "webcrypto") {
      currentRoot = "global:crypto";
      currentPath = rest;
    } else {
      return { root: currentRoot, path: currentPath };
    }
  }
}

function importValue(
  declaration: Extract<Declaration, { kind: "import" }>,
): SymbolicValue | undefined {
  if (declaration.typeOnly) {
    return undefined;
  }
  const root = `module:${declaration.source}`;
  if (declaration.namespace) {
    return normalize(root, []);
  }
  if (declaration.imported === "default") {
    if (OBJECT_DEFAULTS.has(declaration.source)) {
      return normalize(root, []);
    }
    return normalize(root, [declaration.source === "node:test" ? "test" : "default"]);
  }
  return normalize(root, [declaration.imported]);
}

export const valueOf: {
  (depth?: number): (node: AstNode | null | undefined) => SymbolicValue | undefined;
  (node: AstNode | null | undefined, depth?: number): SymbolicValue | undefined;
} = Function.dual(
  (args) => args.length >= 2 || (args.length === 1 && typeof args[0] !== "number"),
  (node: AstNode | null | undefined, depth: number = 0): SymbolicValue | undefined => {
    if (depth > MAX_DEPTH) {
      return undefined;
    }
    const inner = unwrap(node);
    if (inner === undefined) {
      return undefined;
    }
    if (inner.type === "Identifier") {
      const declaration = declarationOf(inner);
      if (declaration === undefined) {
        return inner.name === undefined ? undefined : normalize(`global:${inner.name}`, []);
      }
      if (declaration.kind === "import") {
        return importValue(declaration);
      }
      if (declaration.kind === "variable" && declaration.path !== undefined) {
        const base = valueOf(declaration.node.init, depth + 1);
        return base === undefined
          ? undefined
          : normalize(base.root, [...base.path, ...declaration.path]);
      }
      return undefined;
    }
    if (inner.type === "MemberExpression") {
      const name = memberName(inner);
      const object = name === undefined ? undefined : valueOf(inner.object, depth + 1);
      return object === undefined || name === undefined
        ? undefined
        : normalize(object.root, [...object.path, name]);
    }
    return undefined;
  },
);

export function isValue(
  value: SymbolicValue | undefined,
  root: string,
  ...path: ReadonlyArray<string>
): boolean {
  return (
    value !== undefined &&
    value.root === root &&
    value.path.length === path.length &&
    Array.every(value.path, (part, index) => part === path[index])
  );
}

export function moduleOf(value: SymbolicValue | undefined): string | undefined {
  return value !== undefined && String.startsWith("module:")(value.root)
    ? String.slice(7)(value.root)
    : undefined;
}

export function globalOf(value: SymbolicValue | undefined): string | undefined {
  return value !== undefined && String.startsWith("global:")(value.root)
    ? String.slice(7)(value.root)
    : undefined;
}

export const initializerOf: {
  (depth?: number): (node: AstNode | null | undefined) => AstNode | undefined;
  (node: AstNode | null | undefined, depth?: number): AstNode | undefined;
} = Function.dual(
  (args) => args.length >= 2 || (args.length === 1 && typeof args[0] !== "number"),
  (node: AstNode | null | undefined, depth: number = 0): AstNode | undefined => {
    const inner = unwrap(node);
    if (inner?.type !== "Identifier" || depth > MAX_DEPTH) {
      return inner;
    }
    const declaration = declarationOf(inner);
    if (declaration?.kind === "function") {
      return declaration.node;
    }
    if (declaration?.kind === "variable" && declaration.path?.length === 0) {
      return initializerOf(declaration.node.init, depth + 1);
    }
    return inner;
  },
);
