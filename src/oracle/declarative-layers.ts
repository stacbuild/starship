import { Array, Function } from "effect";
import type { AstNode } from "./ast.ts";
import { memberName, unwrap } from "./ast.ts";

const LAYER_COMBINATORS: ReadonlySet<string> = new Set([
  "mergeAll",
  "merge",
  "provide",
  "provideMerge",
]);

function isLayerPath(node: AstNode | null | undefined): boolean {
  const inner = unwrap(node);
  return (
    inner?.type === "Identifier" ||
    (inner?.type === "MemberExpression" &&
      inner.optional !== true &&
      memberName(inner) !== undefined &&
      isLayerPath(inner.object))
  );
}

function hasOnly(call: AstNode, holds: (argument: AstNode | null) => boolean): boolean {
  const args = call.arguments ?? [];
  return args.length > 0 && Array.every(args, holds);
}

function isLayerCombinator(
  node: AstNode | null | undefined,
  layerNames: ReadonlySet<string>,
): boolean {
  const call = unwrap(node);
  const callee = call?.type === "CallExpression" ? unwrap(call.callee) : undefined;
  const namespace = callee?.type === "MemberExpression" ? unwrap(callee.object) : undefined;
  return (
    call !== undefined &&
    call.optional !== true &&
    callee?.optional !== true &&
    namespace?.type === "Identifier" &&
    layerNames.has(namespace.name ?? "") &&
    LAYER_COMBINATORS.has(memberName(callee) ?? "") &&
    hasOnly(call, (argument) => isLayerPath(argument) || isStaticLayer(argument, layerNames))
  );
}

export const isStaticLayer: {
  (layerNames: ReadonlySet<string>): (node: AstNode | null | undefined) => boolean;
  (node: AstNode | null | undefined, layerNames: ReadonlySet<string>): boolean;
} = Function.dual(
  2,
  (node: AstNode | null | undefined, layerNames: ReadonlySet<string>): boolean => {
    if (isLayerCombinator(node, layerNames)) {
      return true;
    }
    const call = unwrap(node);
    const callee = call?.type === "CallExpression" ? unwrap(call.callee) : undefined;
    return (
      call !== undefined &&
      call.optional !== true &&
      callee?.type === "MemberExpression" &&
      callee.optional !== true &&
      memberName(callee) === "pipe" &&
      (isLayerPath(callee.object) || isStaticLayer(callee.object, layerNames)) &&
      hasOnly(call, (argument) => isLayerCombinator(argument, layerNames))
    );
  },
);
