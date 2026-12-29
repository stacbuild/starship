import { Array } from "effect";
import type { AstNode } from "./ast.ts";
import { memberName, propertyName, unwrapTypeWrappers } from "./ast.ts";
import { FUNCTION_TYPES, isAstNode } from "./branches.ts";

type ExportedFunction = {
  readonly name: string;
  readonly node: AstNode;
};

export type TopLevelValues = ReadonlyMap<string, AstNode>;

const FUNCTION_WRAPPERS: ReadonlySet<string> = new Set([
  "bind",
  "compose",
  "curry",
  "debounce",
  "dual",
  "flow",
  "memo",
  "memoize",
  "once",
  "partial",
  "throttle",
]);

const OBJECT_WRAPPERS: ReadonlySet<string> = new Set(["freeze", "seal"]);

export function programBody(program: AstNode): ReadonlyArray<AstNode> {
  const items: unknown = program.body;
  if (!Array.isArray(items)) {
    return [];
  }
  const nodes: ReadonlyArray<unknown> = items;
  return Array.filter(nodes, isAstNode);
}

function declaredValues(
  declaration: AstNode | null | undefined,
): ReadonlyArray<readonly [string, AstNode]> {
  if (declaration?.type === "FunctionDeclaration") {
    return declaration.id?.name === undefined ? [] : [[declaration.id.name, declaration]];
  }
  return declaration?.type === "VariableDeclaration"
    ? Array.flatMap(declaration.declarations ?? [], (item): ReadonlyArray<[string, AstNode]> => {
        const init = unwrapTypeWrappers(item?.init);
        return init === undefined || item?.id?.name === undefined ? [] : [[item.id.name, init]];
      })
    : [];
}

export function topLevelValues(body: ReadonlyArray<AstNode>): TopLevelValues {
  return new Map(
    Array.flatMap(body, (statement) =>
      declaredValues(
        statement.type === "ExportNamedDeclaration" ? statement.declaration : statement,
      ),
    ),
  );
}

type Search = {
  readonly top: TopLevelValues;
  readonly seen: ReadonlySet<string>;
};

function objectFunctions(name: string, object: AstNode, search: Search): ReadonlyArray<string> {
  return Array.flatMap(object.properties ?? [], (property) => {
    const key = property?.computed === true ? undefined : propertyName(property?.key);
    return property?.type !== "Property" || property.kind !== "init" || key === undefined
      ? []
      : functionsIn(`${name}.${key}`, isAstNode(property.value) ? property.value : null, search);
  });
}

function calledFunctions(name: string, call: AstNode, search: Search): ReadonlyArray<string> {
  const callee = call.callee ?? undefined;
  const member = callee?.type === "MemberExpression" ? memberName(callee) : undefined;
  const [first] = call.arguments ?? [];
  if (member !== undefined && OBJECT_WRAPPERS.has(member)) {
    return functionsIn(name, first, search);
  }
  const wraps =
    member !== undefined
      ? FUNCTION_WRAPPERS.has(member)
      : callee?.type === "Identifier" && FUNCTION_WRAPPERS.has(callee.name ?? "");
  return wraps &&
    Array.some(call.arguments ?? [], (argument) => {
      const value = resolved(argument, search);
      return value !== undefined && FUNCTION_TYPES.has(value.type);
    })
    ? [name]
    : [];
}

function resolved(node: AstNode | null | undefined, search: Search): AstNode | undefined {
  const value = unwrapTypeWrappers(node);
  return value?.type === "Identifier" ? search.top.get(value.name ?? "") : value;
}

function functionsIn(
  name: string,
  node: AstNode | null | undefined,
  search: Search,
): ReadonlyArray<string> {
  const value = unwrapTypeWrappers(node);
  if (value === undefined) {
    return [];
  }
  if (FUNCTION_TYPES.has(value.type)) {
    return [name];
  }
  switch (value.type) {
    case "Identifier": {
      const local = value.name ?? "";
      return search.seen.has(local)
        ? []
        : functionsIn(name, search.top.get(local), {
            top: search.top,
            seen: new Set([...search.seen, local]),
          });
    }
    case "ObjectExpression":
      return objectFunctions(name, value, search);
    case "CallExpression":
      return calledFunctions(name, value, search);
    default:
      return [];
  }
}

function defaultName(value: AstNode | undefined): string {
  return (value?.type === "Identifier" ? value.name : value?.id?.name) ?? "default";
}

function functionsExportedBy(statement: AstNode, top: TopLevelValues): ReadonlyArray<string> {
  const search: Search = { top, seen: new Set() };
  if (statement.type === "ExportDefaultDeclaration") {
    const value = unwrapTypeWrappers(statement.declaration);
    return functionsIn(defaultName(value), value, search);
  }
  if (statement.type !== "ExportNamedDeclaration" || statement.exportKind === "type") {
    return [];
  }
  const reExport = statement.source !== null && statement.source !== undefined;
  return [
    ...Array.flatMap(declaredValues(statement.declaration), ([name, value]) =>
      functionsIn(name, value, search),
    ),
    ...Array.flatMap(statement.specifiers ?? [], (specifier) => {
      const local = propertyName(specifier?.local);
      return reExport || specifier?.exportKind === "type" || local === undefined
        ? []
        : functionsIn(propertyName(specifier?.exported) ?? local, top.get(local), search);
    }),
  ];
}

export function exportedFunctions(program: AstNode): ReadonlyArray<ExportedFunction> {
  const body = programBody(program);
  const top = topLevelValues(body);
  return Array.flatMap(body, (statement) =>
    Array.map(functionsExportedBy(statement, top), (name) => ({ name, node: statement })),
  );
}
