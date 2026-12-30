import { Array, Function, Option } from "effect";
import type { Binding, BindingScope } from "./bindings.ts";
import { constInitializer, lookup, memberName, objectMember, reference } from "./bindings.ts";
import { nodesAt } from "./module-scope.ts";
import type { AstNode } from "./rule.ts";
import { propertyName } from "./rule.ts";
import { unwrapExpression } from "./scope.ts";

type Verdict = "collection" | "other" | "unknown";

const COLLECTION_CLASSES: ReadonlySet<string> = new Set(["Map", "Set", "WeakMap", "WeakSet"]);

const COLLECTION_TYPES: ReadonlySet<string> = new Set([
  ...COLLECTION_CLASSES,
  "Array",
  "ReadonlyArray",
  "ReadonlyMap",
  "ReadonlySet",
]);

const ARRAY_BUILDERS: ReadonlySet<string> = new Set([
  "from",
  "of",
  "fromIterable",
  "make",
  "empty",
  "allocate",
  "copy",
  "range",
  "replicate",
]);

const ARRAY_RESULTS: ReadonlySet<string> = new Set([
  "map",
  "filter",
  "flatMap",
  "slice",
  "concat",
  "flat",
  "toSorted",
  "toReversed",
  "toSpliced",
  "with",
  "append",
  "appendAll",
  "prepend",
  "prependAll",
]);

const OBJECT_LISTS: ReadonlySet<string> = new Set(["keys", "values", "entries"]);

const PLAIN_VALUES: ReadonlySet<string> = new Set([
  "ObjectExpression",
  "Literal",
  "TemplateLiteral",
  "ArrowFunctionExpression",
  "FunctionExpression",
  "ClassExpression",
  "YieldExpression",
  "AwaitExpression",
]);

export const isGlobalCollection: {
  (scope: BindingScope): (node: AstNode | null | undefined) => boolean;
  (node: AstNode | null | undefined, scope: BindingScope): boolean;
} = Function.dual(2, (node: AstNode | null | undefined, scope: BindingScope): boolean => {
  const name =
    node?.type === "NewExpression" && node.callee?.type === "Identifier"
      ? (node.callee.name ?? "")
      : "";
  return COLLECTION_CLASSES.has(name) && lookup(scope, name) === undefined;
});

function typeVerdict(
  type: AstNode | null | undefined,
  path: ReadonlyArray<string | undefined>,
): Verdict {
  if (type === undefined || type === null) {
    return "unknown";
  }
  const [member, ...rest] = path;
  if (path.length > 0) {
    const property = Option.getOrUndefined(
      Array.findFirst(
        type.type === "TSTypeLiteral" ? nodesAt(type, "members") : [],
        ({ key }) => member !== undefined && propertyName(key) === member,
      ),
    );
    return typeVerdict(property?.typeAnnotation?.typeAnnotation, rest);
  }
  switch (type.type) {
    case "TSArrayType":
    case "TSTupleType":
      return "collection";
    case "TSTypeOperator":
      return typeVerdict(type.typeAnnotation, path);
    default:
      return COLLECTION_TYPES.has(propertyName(type.typeName) ?? "") ? "collection" : "other";
  }
}

function eitherVerdict(verdicts: ReadonlyArray<Verdict>): Verdict {
  return verdicts.includes("collection")
    ? "collection"
    : verdicts.includes("unknown")
      ? "unknown"
      : "other";
}

function callVerdict(node: AstNode, scope: BindingScope): Verdict {
  const callee = unwrapExpression(node.callee);
  const method = callee?.type === "MemberExpression" ? (memberName(callee) ?? "") : "";
  const owner = propertyName(callee?.object);
  if (
    (owner === "Array" && (ARRAY_BUILDERS.has(method) || ARRAY_RESULTS.has(method))) ||
    (owner === "Object" && OBJECT_LISTS.has(method))
  ) {
    return "collection";
  }
  return ARRAY_RESULTS.has(method) && expressionVerdict(callee?.object, [], scope) === "collection"
    ? "collection"
    : "unknown";
}

function expressionVerdict(
  node: AstNode | null | undefined,
  path: ReadonlyArray<string | undefined>,
  scope: BindingScope,
): Verdict {
  const inner = unwrapExpression(node);
  const [member, ...rest] = path;
  if (inner === undefined) {
    return "unknown";
  }
  if (inner.type === "ConditionalExpression" || inner.type === "LogicalExpression") {
    return eitherVerdict(
      Array.map(
        [
          ...nodesAt(inner, "consequent"),
          ...nodesAt(inner, "alternate"),
          ...nodesAt(inner, "left"),
          ...nodesAt(inner, "right"),
        ],
        (branch) => expressionVerdict(branch, path, scope),
      ),
    );
  }
  if (path.length > 0) {
    return inner.type === "ObjectExpression"
      ? expressionVerdict(objectMember(inner, member), rest, scope)
      : "unknown";
  }
  if (inner.type === "ArrayExpression" || isGlobalCollection(inner, scope)) {
    return "collection";
  }
  if (inner.type === "NewExpression" && propertyName(inner.callee) === "Array") {
    return "collection";
  }
  if (inner.type === "CallExpression") {
    return callVerdict(inner, scope);
  }
  if (inner.type === "Identifier" || inner.type === "MemberExpression") {
    const source = reference(inner, scope);
    return source?.binding === undefined || constInitializer(source.binding) === inner
      ? "unknown"
      : bindingVerdict(source.binding, source.path);
  }
  return PLAIN_VALUES.has(inner.type) ? "other" : "unknown";
}

export const bindingVerdict: {
  (path: ReadonlyArray<string | undefined>): (binding: Binding) => Verdict;
  (binding: Binding, path: ReadonlyArray<string | undefined>): Verdict;
} = Function.dual(
  2,
  ({ node, pattern, scope }: Binding, path: ReadonlyArray<string | undefined>): Verdict => {
    const annotated = typeVerdict(pattern.typeAnnotation?.typeAnnotation, path);
    return annotated !== "unknown" || node.type !== "VariableDeclarator" || node.id !== pattern
      ? annotated
      : expressionVerdict(node.init, path, scope);
  },
);

export const fieldVerdict: {
  (path: ReadonlyArray<string | undefined>, scope: BindingScope): (field: AstNode) => Verdict;
  (field: AstNode, path: ReadonlyArray<string | undefined>, scope: BindingScope): Verdict;
} = Function.dual(
  3,
  (field: AstNode, path: ReadonlyArray<string | undefined>, scope: BindingScope): Verdict => {
    const annotated = typeVerdict(field.typeAnnotation?.typeAnnotation, path);
    return annotated === "unknown" && typeof field.value === "object"
      ? expressionVerdict(field.value, path, scope)
      : annotated;
  },
);
