import { Array, Option } from "effect";
import type { Sited } from "./module-scope.ts";
import { lookup, namePath, nodeAt, nodesAt } from "./module-scope.ts";
import type { AstNode } from "./rule.ts";
import { propertyName } from "./rule.ts";
import { FUNCTION_NODES, unwrapExpression } from "./scope.ts";

type DeferredFunction = AstNode & {
  readonly generator?: boolean;
  readonly async?: boolean;
};

type ListPattern = AstNode & {
  readonly elements?: ReadonlyArray<AstNode | null>;
};

function isGenerator({ type, generator }: DeferredFunction): boolean {
  return type === "FunctionExpression" && generator === true;
}

export function isDeferred({ generator, async }: DeferredFunction): boolean {
  return generator === true || async === true;
}

export function memberName(node: AstNode): string | undefined {
  const property = nodeAt(node, node.type === "Property" ? "key" : "property");
  return node.computed === true && property?.type === "Identifier"
    ? undefined
    : propertyName(property);
}

export const elementSlots = (pattern: ListPattern): ReadonlyArray<AstNode | undefined> =>
  Array.map(pattern.elements ?? [], (element) => element ?? undefined);

function functionIn(node: AstNode | undefined): AstNode | undefined {
  let current = node;
  while (current?.type === "CallExpression") {
    const generator = Option.getOrUndefined(
      Array.findFirst(nodesAt(current, "arguments"), (argument) => isGenerator(argument)),
    );
    if (generator !== undefined) {
      return generator;
    }
    current = unwrapExpression(current.callee);
  }
  return current !== undefined && FUNCTION_NODES.has(current.type) ? current : undefined;
}

export const functionOf = (sited: Sited | undefined): AstNode | undefined => {
  const node = unwrapExpression(sited?.node);
  const path = namePath(node);
  return path?.length === 1 && sited !== undefined
    ? functionIn(lookup({ path, scope: sited.scope, meaning: "values" })?.node)
    : functionIn(node);
};

export const handlersIn = (
  argument: Sited,
): ReadonlyArray<readonly [string | undefined, Sited]> => {
  const node = unwrapExpression(argument.node);
  return node?.type === "ObjectExpression"
    ? Array.flatMap(nodesAt(node, "properties"), (property) => {
        const value = nodeAt(property, "value");
        return value === undefined
          ? []
          : [[memberName(property), { node: value, scope: argument.scope }] as const];
      })
    : [[undefined, argument]];
};
