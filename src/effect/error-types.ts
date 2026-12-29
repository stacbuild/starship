import { Array } from "effect";
import type { Binding, Resolve, Resolved, Sited } from "./module-scope.ts";
import { namePath, nodeAt, nodesAt } from "./module-scope.ts";
import type { AstNode } from "./rule.ts";
import { unwrapExpression } from "./scope.ts";

const NATIVE_ERRORS: ReadonlySet<string> = new Set([
  "Error",
  "AggregateError",
  "DOMException",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
]);

const EFFECT_ERRORS: ReadonlySet<string> = new Set([
  "Cause.ExceededCapacityError",
  "Cause.IllegalArgumentError",
  "Cause.NoSuchElementError",
  "Cause.TimeoutError",
  "Cause.UnknownError",
  "Schema.SchemaError",
]);

const ERROR_BASES: ReadonlySet<string> = new Set([
  "Data.Error",
  "Data.TaggedError",
  "Schema.Error",
  "Schema.ErrorClass",
  "Schema.TaggedError",
  "Schema.TaggedErrorClass",
]);

const FAILURE_TYPES: ReadonlySet<string> = new Set(["Exit.Failure", "Result.Failure"]);

const REIFIED_TYPES: ReadonlySet<string> = new Set([
  "Cause.Cause",
  "Cause.Die",
  "Cause.Fail",
  "Cause.Reason",
  "Exit.Exit",
  "Result.Result",
]);

const SUCCESS_TYPES: ReadonlySet<string> = new Set(["Exit.Success", "Result.Success"]);

const OUTCOME_TYPES: ReadonlySet<string> = new Set(["Exit.Exit", "Result.Result"]);

const SAME_VALUE: ReadonlySet<string> = new Set(["NonNullable", "Partial", "Readonly", "Required"]);

const GLOBAL_CONTAINERS: ReadonlySet<string> = new Set([
  "Array",
  "Map",
  "Promise",
  "ReadonlyArray",
  "ReadonlyMap",
  "ReadonlySet",
  "Record",
  "Set",
]);

const EFFECT_CONTAINERS: ReadonlySet<string> = new Set([
  "Array.NonEmptyArray",
  "Array.NonEmptyReadonlyArray",
  "Chunk.Chunk",
  "Chunk.NonEmptyChunk",
  "HashMap.HashMap",
  "HashSet.HashSet",
  "Option.Option",
  "Option.Some",
]);

const EFFECT_TYPES: ReadonlySet<string> = new Set(["Effect.Effect", "Effect.fn.Return"]);

const STRUCTURAL_CHILDREN: ReadonlyMap<string, ReadonlyArray<string>> = new Map([
  ["TSArrayType", ["elementType"]],
  ["TSIndexSignature", ["typeAnnotation"]],
  ["TSInterfaceBody", ["body"]],
  ["TSInterfaceDeclaration", ["body", "extends"]],
  ["TSIntersectionType", ["types"]],
  ["TSMappedType", ["typeAnnotation"]],
  ["TSNamedTupleMember", ["elementType"]],
  ["TSOptionalType", ["typeAnnotation"]],
  ["TSParenthesizedType", ["typeAnnotation"]],
  ["TSPropertySignature", ["typeAnnotation"]],
  ["TSRestType", ["typeAnnotation"]],
  ["TSTupleType", ["elementTypes"]],
  ["TSTypeAliasDeclaration", ["typeAnnotation"]],
  ["TSTypeAnnotation", ["typeAnnotation"]],
  ["TSTypeLiteral", ["members"]],
  ["TSUnionType", ["types"]],
]);

const SAME_PLACE: ReadonlySet<string> = new Set([
  "TSInterfaceDeclaration",
  "TSIntersectionType",
  "TSParenthesizedType",
  "TSTypeAliasDeclaration",
  "TSTypeAnnotation",
  "TSUnionType",
]);

export type ErrorTypes = {
  readonly errorClass: (expression: Sited) => string | undefined;
  readonly successError: (reference: Sited) => string | undefined;
};

type ErrorAt = (isNested: boolean) => string | undefined;

type TypeContext = {
  readonly parameters: ReadonlyMap<string, ErrorAt>;
  readonly seen: ReadonlySet<AstNode>;
};

type SitedType = Sited & TypeContext & { readonly isNested: boolean };

const typeArguments = (node: AstNode): ReadonlyArray<AstNode> =>
  nodesAt(nodeAt(node, "typeArguments"), "params");

function firstError(names: Iterable<string | undefined>): string | undefined {
  for (const name of names) {
    if (name !== undefined) {
      return name;
    }
  }
  return undefined;
}

function effectError(
  name: string,
  supplied: ReadonlyArray<ErrorAt>,
  isNested: boolean,
): string | undefined {
  if (FAILURE_TYPES.has(name)) {
    return `the error \`${name}\``;
  }
  if (SUCCESS_TYPES.has(name)) {
    return supplied[0]?.(true);
  }
  if (REIFIED_TYPES.has(name)) {
    return isNested
      ? `a nested \`${name}\``
      : OUTCOME_TYPES.has(name)
        ? supplied[0]?.(isNested)
        : undefined;
  }
  return EFFECT_CONTAINERS.has(name) || GLOBAL_CONTAINERS.has(name)
    ? firstError(Array.map(supplied, (errorAt) => errorAt(true)))
    : undefined;
}

export function errorTypes(resolve: Resolve): ErrorTypes {
  const isErrorClass = (binding: Binding, seen: ReadonlySet<AstNode>): boolean => {
    const { node, scope } = binding;
    if (
      node === undefined ||
      seen.has(node) ||
      (node.type !== "ClassDeclaration" && node.type !== "ClassExpression")
    ) {
      return false;
    }
    let base = unwrapExpression(node.superClass);
    while (base !== undefined) {
      const path = namePath(base);
      const resolved = path === undefined ? undefined : resolve({ path, scope, meaning: "values" });
      if (resolved !== undefined) {
        return (
          (resolved.kind === "effect" && ERROR_BASES.has(resolved.name)) ||
          isError(resolved, new Set([...seen, node]))
        );
      }
      base = base.type === "CallExpression" ? unwrapExpression(base.callee) : undefined;
    }
    return false;
  };

  const isError = (resolved: Resolved, seen: ReadonlySet<AstNode>): boolean => {
    switch (resolved.kind) {
      case "global":
        return NATIVE_ERRORS.has(resolved.name);
      case "effect":
        return EFFECT_ERRORS.has(resolved.name);
      case "declared":
        return resolved.members.length === 0 && isErrorClass(resolved.binding, seen);
    }
  };

  const typeError = ({
    node,
    scope,
    parameters,
    seen,
    isNested,
  }: SitedType): string | undefined => {
    if (node.type === "TSTypeReference" || node.type === "TSInterfaceHeritage") {
      return referenceError({ node, scope, parameters, seen, isNested });
    }
    if (node.type === "TSTypeOperator") {
      const operand = nodeAt(node, "typeAnnotation");
      return node.operator !== "readonly" || operand === undefined
        ? undefined
        : typeError({ node: operand, scope, parameters, seen, isNested });
    }
    const children = Array.flatMap(STRUCTURAL_CHILDREN.get(node.type) ?? [], (key) =>
      nodesAt(node, key),
    );
    return firstError(
      Array.map(children, (child) =>
        typeError({
          node: child,
          scope,
          parameters,
          seen,
          isNested: isNested || !SAME_PLACE.has(node.type),
        }),
      ),
    );
  };

  const declaredError = (
    { node, scope }: Binding,
    supplied: ReadonlyArray<ErrorAt>,
    { seen, isNested }: Pick<SitedType, "seen" | "isNested">,
  ): string | undefined => {
    if (
      node === undefined ||
      seen.has(node) ||
      (node.type !== "TSTypeAliasDeclaration" && node.type !== "TSInterfaceDeclaration")
    ) {
      return undefined;
    }
    const declared = nodesAt(nodeAt(node, "typeParameters"), "params");
    const parameters = new Map(
      Array.flatMap(declared, (parameter, index) => {
        const name = nodeAt(parameter, "name")?.name;
        const errorAt = supplied[index];
        return name === undefined ? [] : [[name, errorAt ?? (() => undefined)] as const];
      }),
    );
    return typeError({ node, scope, parameters, seen: new Set([...seen, node]), isNested });
  };

  const referenceError = ({
    node,
    scope,
    parameters,
    seen,
    isNested,
  }: SitedType): string | undefined => {
    const path = namePath(nodeAt(node, "typeName") ?? nodeAt(node, "expression"));
    if (path === undefined) {
      return undefined;
    }
    const [name = ""] = path;
    const parameter = path.length === 1 ? parameters.get(name) : undefined;
    if (parameter !== undefined) {
      return parameter(isNested);
    }
    const resolved = resolve({ path, scope, meaning: "types" });
    if (resolved === undefined) {
      return undefined;
    }
    if (isError(resolved, seen)) {
      return `the error \`${Array.join(path, ".")}\``;
    }
    const supplied = Array.map(
      typeArguments(node),
      (argument): ErrorAt =>
        (isArgumentNested) =>
          typeError({ node: argument, scope, parameters, seen, isNested: isArgumentNested }),
    );
    switch (resolved.kind) {
      case "global":
        return SAME_VALUE.has(resolved.name)
          ? supplied[0]?.(isNested)
          : GLOBAL_CONTAINERS.has(resolved.name)
            ? firstError(Array.map(supplied, (errorAt) => errorAt(true)))
            : undefined;
      case "effect":
        return effectError(resolved.name, supplied, isNested);
      case "declared":
        return resolved.members.length === 0
          ? declaredError(resolved.binding, supplied, { seen, isNested })
          : undefined;
    }
  };

  return {
    errorClass: ({ node, scope }) => {
      const path = namePath(node);
      const resolved = path === undefined ? undefined : resolve({ path, scope, meaning: "values" });
      return path !== undefined && resolved !== undefined && isError(resolved, new Set())
        ? Array.join(path, ".")
        : undefined;
    },
    successError: ({ node, scope }) => {
      const path = namePath(nodeAt(node, "typeName"));
      const [success] = typeArguments(node);
      if (path === undefined || success === undefined) {
        return undefined;
      }
      const resolved = resolve({ path, scope, meaning: "types" });
      return resolved?.kind === "effect" &&
        (EFFECT_TYPES.has(resolved.name) || resolved.name === "Effect")
        ? typeError({
            node: success,
            scope,
            parameters: new Map(),
            seen: new Set(),
            isNested: false,
          })
        : undefined;
    },
  };
}
