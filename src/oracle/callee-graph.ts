import type { AstNode } from "./ast.ts";
import { isValueWrapper, programStatements, single, unwrap } from "./ast.ts";

export type SameFileGraph = {
  readonly units: ReadonlySet<string>;
  readonly reachOf: (caller: string) => ReadonlySet<string>;
};

const FUNCTION_VALUES: ReadonlySet<string> = new Set([
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

const TYPE_KEYS: ReadonlySet<string> = new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
  "superTypeArguments",
  "superTypeParameters",
  "implements",
  "decorators",
]);

const KEYED: ReadonlySet<string> = new Set([
  "Property",
  "MethodDefinition",
  "PropertyDefinition",
  "AccessorProperty",
]);

function declarationOf(statement: AstNode): AstNode {
  return statement.type === "ExportNamedDeclaration" ||
    statement.type === "ExportDefaultDeclaration"
    ? (single(statement.declaration) ?? statement)
    : statement;
}

function functionUnits(program: AstNode): ReadonlyMap<string, ReadonlyArray<AstNode>> {
  const units = new Map<string, Array<AstNode>>();
  const add = (name: string | undefined, node: AstNode): void => {
    if (name !== undefined) {
      units.set(name, [...(units.get(name) ?? []), node]);
    }
  };
  for (const statement of programStatements(program).map(declarationOf)) {
    if (statement.type === "FunctionDeclaration" && single(statement.body) !== undefined) {
      add(statement.id?.name, statement);
    } else if (statement.type === "VariableDeclaration" && statement.kind === "const") {
      for (const declarator of statement.declarations ?? []) {
        const init = unwrap(declarator.init);
        if (declarator.id?.type === "Identifier" && FUNCTION_VALUES.has(init?.type ?? "")) {
          add(declarator.id.name, init ?? declarator);
        }
      }
    }
  }
  return units;
}

function bindPattern(pattern: AstNode | null | undefined, bound: Set<string>): void {
  const node = unwrap(pattern);
  switch (node?.type) {
    case "Identifier":
      bound.add(node.name ?? "");
      return;
    case "ObjectPattern":
      for (const property of node.properties ?? []) {
        bindPattern(
          property?.type === "RestElement" ? property.argument : single(property?.value),
          bound,
        );
      }
      return;
    case "ArrayPattern":
      for (const element of node.elements ?? []) {
        bindPattern(element, bound);
      }
      return;
    case "RestElement":
      bindPattern(node.argument, bound);
      return;
    case "AssignmentPattern":
      bindPattern(node.left, bound);
      return;
    case "TSParameterProperty":
      bindPattern(node.parameter, bound);
      return;
    default:
      return;
  }
}

function bindingsOf(node: AstNode, bound: Set<string>): void {
  switch (node.type) {
    case "VariableDeclarator":
      bindPattern(node.id, bound);
      return;
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      bindPattern(node.id, bound);
      for (const param of node.params ?? []) {
        bindPattern(param, bound);
      }
      return;
    case "ClassDeclaration":
    case "ClassExpression":
      bindPattern(node.id, bound);
      return;
    case "CatchClause":
      bindPattern(node.param, bound);
      return;
    default:
      return;
  }
}

function freeNames(unit: AstNode): ReadonlySet<string> {
  const referenced = new Set<string>();
  const bound = new Set<string>();
  const visit = (node: AstNode | null | undefined): void => {
    if (node === null || node === undefined) {
      return;
    }
    if (isValueWrapper(node)) {
      visit(node.expression);
      return;
    }
    if (node.type.startsWith("TS") && node.type !== "TSParameterProperty") {
      return;
    }
    bindingsOf(node, bound);
    switch (node.type) {
      case "Identifier":
        referenced.add(node.name ?? "");
        return;
      case "MemberExpression":
        visit(node.object);
        if (node.computed === true) {
          visit(node.property);
        }
        return;
      case "LabeledStatement":
        visit(single(node.body));
        return;
      case "BreakStatement":
      case "ContinueStatement":
      case "MetaProperty":
        return;
      default:
        break;
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "parent" || TYPE_KEYS.has(key) || (key === "key" && KEYED.has(node.type))) {
        continue;
      }
      for (const child of childrenOf(value)) {
        visit(child);
      }
    }
    if (KEYED.has(node.type) && node.computed === true) {
      visit(node.key);
    }
  };
  bindingsOf(unit, bound);
  visit(single(unit.body));
  return new Set([...referenced].filter((name) => !bound.has(name)));
}

function childrenOf(value: unknown): ReadonlyArray<AstNode> {
  const node = single(value);
  if (node !== undefined) {
    return [node];
  }
  return Array.isArray(value) ? value.flatMap((item: unknown) => childrenOf(item)) : [];
}

export function sameFileGraph(program: AstNode): SameFileGraph {
  const units = functionUnits(program);
  const names = new Set(units.keys());
  const edges = new Map(
    [...units].map(([name, nodes]) => [
      name,
      new Set(nodes.flatMap((node) => [...freeNames(node)].filter((free) => names.has(free)))),
    ]),
  );
  const reachable = new Map<string, ReadonlySet<string>>();
  const reachOf = (start: string): ReadonlySet<string> => {
    const cached = reachable.get(start);
    if (cached !== undefined) {
      return cached;
    }
    const seen = new Set<string>();
    const queue = [...(edges.get(start) ?? [])];
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(...(edges.get(next) ?? []));
      }
    }
    reachable.set(start, seen);
    return seen;
  };
  return { units: names, reachOf };
}
