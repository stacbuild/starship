import { Array, Function } from "effect";
import type { AstNode } from "./ast.ts";
import { FUNCTION_TYPES } from "./branches.ts";

const BLOCK_SCOPES: ReadonlySet<string> = new Set([
  "Program",
  "BlockStatement",
  "StaticBlock",
  "SwitchStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "TSModuleBlock",
]);

const VAR_SCOPES: ReadonlySet<string> = new Set([
  ...FUNCTION_TYPES,
  "Program",
  "StaticBlock",
  "TSModuleBlock",
]);

const IMPORT_SPECIFIERS: ReadonlySet<string> = new Set([
  "ImportSpecifier",
  "ImportDefaultSpecifier",
  "ImportNamespaceSpecifier",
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
  "TSEnumMember",
]);

function wraps(ancestors: ReadonlyArray<AstNode>, index: number, child: AstNode): boolean {
  const wrapper = ancestors[index];
  switch (wrapper?.type) {
    case "ObjectPattern":
    case "ArrayPattern":
      return true;
    case "RestElement":
      return wrapper.argument === child;
    case "AssignmentPattern":
      return wrapper.left === child;
    case "TSParameterProperty":
      return wrapper.parameter === child;
    case "Property":
      return wrapper.value === child && ancestors[index - 1]?.type === "ObjectPattern";
    default:
      return false;
  }
}

function nearest(
  ancestors: ReadonlyArray<AstNode>,
  from: number,
  types: ReadonlySet<string>,
): AstNode | undefined {
  for (let index = from; index >= 0; index--) {
    const ancestor = ancestors[index];
    if (ancestor !== undefined && types.has(ancestor.type)) {
      return ancestor;
    }
  }
  return undefined;
}

function scopeOfDeclarator(ancestors: ReadonlyArray<AstNode>, index: number): AstNode | undefined {
  const declaration = ancestors[index - 1];
  return nearest(ancestors, index - 2, declaration?.kind === "var" ? VAR_SCOPES : BLOCK_SCOPES);
}

function scopeOfFunctionPart(
  ancestors: ReadonlyArray<AstNode>,
  index: number,
  child: AstNode,
): AstNode | undefined {
  const fn = ancestors[index];
  if (fn === undefined) {
    return undefined;
  }
  if ((fn.params ?? []).includes(child)) {
    return fn;
  }
  if (fn.id !== child) {
    return undefined;
  }
  return fn.type === "FunctionDeclaration" ? nearest(ancestors, index - 1, BLOCK_SCOPES) : fn;
}

function declaringScope(node: AstNode, ancestors: ReadonlyArray<AstNode>): AstNode | undefined {
  let index = ancestors.length - 1;
  let child = node;
  while (wraps(ancestors, index, child)) {
    child = ancestors[index] ?? child;
    index--;
  }
  const parent = ancestors[index];
  if (parent === undefined) {
    return undefined;
  }
  if (FUNCTION_TYPES.has(parent.type)) {
    return scopeOfFunctionPart(ancestors, index, child);
  }
  if (IMPORT_SPECIFIERS.has(parent.type)) {
    return parent.local === child ? ancestors[0] : undefined;
  }
  switch (parent.type) {
    case "VariableDeclarator":
      return parent.id === child ? scopeOfDeclarator(ancestors, index) : undefined;
    case "ClassDeclaration":
    case "TSEnumDeclaration":
    case "TSModuleDeclaration":
    case "TSImportEqualsDeclaration":
      return parent.id === child ? nearest(ancestors, index - 1, BLOCK_SCOPES) : undefined;
    case "ClassExpression":
      return parent.id === child ? parent : undefined;
    case "CatchClause":
      return parent.param === child ? parent : undefined;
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

export const isBinding: {
  (ancestors: ReadonlyArray<AstNode>): (node: AstNode) => boolean;
  (node: AstNode, ancestors: ReadonlyArray<AstNode>): boolean;
} = Function.dual(2, (node: AstNode, ancestors: ReadonlyArray<AstNode>): boolean => {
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
    case "TSEnumDeclaration":
    case "TSModuleDeclaration":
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
});

export const isReference: {
  (ancestors: ReadonlyArray<AstNode>): (node: AstNode) => boolean;
  (node: AstNode, ancestors: ReadonlyArray<AstNode>): boolean;
} = Function.dual(2, (node: AstNode, ancestors: ReadonlyArray<AstNode>): boolean => {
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
    case "TSAbstractMethodDefinition":
    case "TSAbstractPropertyDefinition":
      return parent.key !== node || parent.computed === true;
    default:
      return true;
  }
});

export const inTypeContext = (ancestors: ReadonlyArray<AstNode>): boolean =>
  Array.some(ancestors, (ancestor) => TYPE_CONTEXTS.has(ancestor.type));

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
    shadows: (name, chain) => Array.some(chain, (scope) => declared.get(scope)?.has(name) === true),
  };
}
