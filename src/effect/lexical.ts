import { Array, String } from "effect";
import type { AstNode } from "./rule.ts";
import type { SyntaxNode } from "./scope.ts";
import { childNodes, FUNCTION_NODES } from "./scope.ts";

export const GLOBAL_OBJECTS: ReadonlySet<string> = new Set([
  "globalThis",
  "window",
  "self",
  "global",
]);

const RUNTIME_TS_NODES: ReadonlySet<string> = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
  "TSParameterProperty",
  "TSEnumDeclaration",
  "TSEnumBody",
  "TSEnumMember",
  "TSModuleDeclaration",
  "TSModuleBlock",
  "TSExportAssignment",
]);

const NAME_ONLY_CHILDREN: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["ExportNamedDeclaration", new Set(["specifiers", "source"])],
  ["LabeledStatement", new Set(["label"])],
  ["BreakStatement", new Set(["label"])],
  ["ContinueStatement", new Set(["label"])],
  ["MetaProperty", new Set(["meta", "property"])],
  ["TSEnumMember", new Set(["id"])],
  ["TSModuleDeclaration", new Set(["id"])],
]);

const STATIC_KEYS: ReadonlyMap<string, string> = new Map([
  ["MemberExpression", "property"],
  ["Property", "key"],
  ["MethodDefinition", "key"],
  ["PropertyDefinition", "key"],
  ["AccessorProperty", "key"],
]);

function isRuntimeNode(node: SyntaxNode): boolean {
  return (
    (!String.startsWith("TS")(node.type) || RUNTIME_TS_NODES.has(node.type)) &&
    node.type !== "ImportDeclaration" &&
    node.type !== "ExportAllDeclaration" &&
    node.declare !== true
  );
}

export function valueNode(property: AstNode): AstNode | null | undefined {
  return typeof property.value === "object" ? property.value : undefined;
}

export function runtimeChildren(node: AstNode): ReadonlyArray<AstNode> {
  const names = NAME_ONLY_CHILDREN.get(node.type);
  const staticKey = node.computed === true ? undefined : STATIC_KEYS.get(node.type);
  return Array.filter(
    childNodes(node, (key) => key === staticKey || names?.has(key) === true),
    isRuntimeNode,
  );
}

type DeclarationKind = "const" | "let" | "var" | "param" | "import" | "definition" | "local";

export type Declaration = {
  readonly name: string;
  readonly kind: DeclarationKind;
  readonly pattern: AstNode;
  readonly node: AstNode;
};

function patternIdentifiers(pattern: AstNode | null | undefined): ReadonlyArray<AstNode> {
  if (pattern === undefined || pattern === null) {
    return [];
  }
  switch (pattern.type) {
    case "Identifier":
      return [pattern];
    case "Property":
      return patternIdentifiers(valueNode(pattern));
    case "AssignmentPattern":
      return patternIdentifiers(pattern.left);
    default:
      return Array.flatMap(runtimeChildren(pattern), patternIdentifiers);
  }
}

function declarationsOf(
  node: AstNode,
  pattern: AstNode | null | undefined,
  kind: DeclarationKind,
): ReadonlyArray<Declaration> {
  return Array.flatMap(patternIdentifiers(pattern), (identifier) =>
    identifier.name === undefined
      ? []
      : [{ name: identifier.name, kind, pattern: identifier, node }],
  );
}

const VAR_SCOPE_NODES: ReadonlySet<string> = new Set([
  ...FUNCTION_NODES,
  "StaticBlock",
  "TSModuleBlock",
]);

export const SCOPE_NODES: ReadonlySet<string> = new Set([
  ...VAR_SCOPE_NODES,
  "Program",
  "BlockStatement",
  "SwitchStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "CatchClause",
  "ClassExpression",
]);

function variableKind(node: AstNode): DeclarationKind {
  return node.kind === "var" || node.kind === "let" ? node.kind : "const";
}

function variables(node: AstNode): ReadonlyArray<Declaration> {
  return Array.flatMap(node.declarations ?? [], (declarator) =>
    declarationsOf(declarator, declarator.id, variableKind(node)),
  );
}

function hoistedVariables(node: AstNode): ReadonlyArray<Declaration> {
  return Array.flatMap(runtimeChildren(node), (child) => {
    if (VAR_SCOPE_NODES.has(child.type)) {
      return [];
    }
    return [
      ...(child.type === "VariableDeclaration" && child.kind === "var" ? variables(child) : []),
      ...hoistedVariables(child),
    ];
  });
}

function statementDeclarations(statement: SyntaxNode): ReadonlyArray<Declaration> {
  switch (statement.type) {
    case "ExportNamedDeclaration":
    case "ExportDefaultDeclaration": {
      const { declaration } = statement;
      return declaration === undefined || declaration === null
        ? []
        : statementDeclarations(declaration);
    }
    case "ImportDeclaration":
      return Array.flatMap(statement.specifiers ?? [], (specifier) =>
        declarationsOf(statement, specifier?.local, "import"),
      );
    case "SwitchCase":
      return Array.flatMap(runtimeChildren(statement), statementDeclarations);
    case "VariableDeclaration":
      return statement.declare === true ? [] : variables(statement);
    case "FunctionDeclaration":
    case "ClassDeclaration":
    case "TSEnumDeclaration":
    case "TSModuleDeclaration":
      return statement.declare === true
        ? []
        : declarationsOf(statement, statement.id, "definition");
    case "TSImportEqualsDeclaration":
      return statement.declare === true ? [] : declarationsOf(statement, statement.id, "import");
    default:
      return [];
  }
}

export function scopeDeclarations(node: SyntaxNode): ReadonlyArray<Declaration> {
  if (FUNCTION_NODES.has(node.type)) {
    return [
      ...(node.type === "FunctionExpression" ? declarationsOf(node, node.id, "definition") : []),
      ...hoistedVariables(node),
      ...Array.flatMap(node.params ?? [], (param) => declarationsOf(node, param, "param")),
    ];
  }
  if (node.type === "CatchClause") {
    return declarationsOf(node, node.param, "local");
  }
  if (node.type === "ClassExpression") {
    return declarationsOf(node, node.id, "definition");
  }
  return [
    ...(node.type === "Program" || VAR_SCOPE_NODES.has(node.type) ? hoistedVariables(node) : []),
    ...Array.flatMap(
      childNodes(node, () => false),
      statementDeclarations,
    ),
  ];
}
