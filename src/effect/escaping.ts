import { Array } from "effect";
import type { BindingScope } from "./bindings.ts";
import { lookup, memberName, objectMember, reference } from "./bindings.ts";
import { valueNode } from "./lexical.ts";
import { nodesAt } from "./module-scope.ts";
import type { AstNode } from "./rule.ts";
import { classMembers, propertyName } from "./rule.ts";
import { FUNCTION_NODES, unwrapExpression } from "./scope.ts";

const FUNCTION_BUILDERS: ReadonlySet<string> = new Set([
  "fn",
  "fnUntraced",
  "fnUntracedEager",
  "dual",
]);

const CONTAINERS: ReadonlySet<string> = new Set([
  "of",
  "succeed",
  "effect",
  "make",
  "some",
  "freeze",
]);

const DEFERRED: ReadonlySet<string> = new Set([
  "sync",
  "suspend",
  "gen",
  "try",
  "promise",
  "tryPromise",
  "callback",
]);

function calledName(node: AstNode | undefined): string {
  const callee = unwrapExpression(node?.callee);
  if (callee?.type === "CallExpression") {
    return calledName(callee);
  }
  return (callee?.type === "MemberExpression" ? memberName(callee) : propertyName(callee)) ?? "";
}

function isGenerator(node: AstNode & { readonly generator?: boolean }): boolean {
  return node.generator === true;
}

type EscapeTracker = {
  readonly closures: ReadonlySet<AstNode>;
  readonly visit: (node: AstNode, scope: BindingScope) => void;
};

export function trackEscapes(): EscapeTracker {
  const closures = new Set<AstNode>();

  const escapeCall = (node: AstNode, scope: BindingScope, held: boolean): void => {
    const name = calledName(node);
    const callee = unwrapExpression(node.callee);
    if (name === "pipe") {
      escape(
        callee?.type === "MemberExpression" ? callee.object : node.arguments?.[0],
        scope,
        held,
      );
    } else if (
      FUNCTION_BUILDERS.has(name) ||
      CONTAINERS.has(name) ||
      (held && DEFERRED.has(name))
    ) {
      for (const argument of node.arguments ?? []) {
        escape(argument, scope, true);
      }
    }
  };

  const escapeObject = (node: AstNode, scope: BindingScope): void => {
    for (const property of node.properties ?? []) {
      const value =
        property?.type === "SpreadElement"
          ? nodesAt(property, "argument")[0]
          : property === null
            ? undefined
            : valueNode(property);
      escape(value, scope, true);
    }
  };

  const escapeName = (node: AstNode, scope: BindingScope, held: boolean): void => {
    const source = reference(node, scope);
    const binding = source?.binding;
    if (source === undefined || binding === undefined || binding.module) {
      return;
    }
    if (binding.kind === "definition") {
      escape(binding.node, binding.scope, held);
      return;
    }
    let value =
      binding.node.type === "VariableDeclarator" && binding.node.id === binding.pattern
        ? unwrapExpression(binding.node.init)
        : undefined;
    for (const member of source.path) {
      value =
        value?.type === "ObjectExpression"
          ? unwrapExpression(objectMember(value, member))
          : undefined;
    }
    escape(value, binding.scope, held);
  };

  const visited = { held: new Set<AstNode>(), returned: new Set<AstNode>() };

  const escape = (node: AstNode | null | undefined, scope: BindingScope, held: boolean): void => {
    const inner = unwrapExpression(node);
    const seen = held ? visited.held : visited.returned;
    if (inner === undefined || seen.has(inner)) {
      return;
    }
    seen.add(inner);
    if (FUNCTION_NODES.has(inner.type)) {
      closures.add(inner);
      return;
    }
    switch (inner.type) {
      case "ObjectExpression":
        escapeObject(inner, scope);
        break;
      case "ClassDeclaration":
      case "ClassExpression":
        break;
      case "ArrayExpression":
        for (const element of nodesAt(inner, "elements")) {
          escape(element, scope, true);
        }
        break;
      case "ConditionalExpression":
      case "LogicalExpression":
        for (const branch of Array.flatMap(["consequent", "alternate", "left", "right"], (key) =>
          nodesAt(inner, key),
        )) {
          escape(branch, scope, held);
        }
        break;
      case "YieldExpression":
      case "AwaitExpression":
        escape(nodesAt(inner, "argument")[0], scope, false);
        break;
      case "CallExpression":
        escapeCall(inner, scope, held);
        break;
      case "Identifier":
        if (lookup(scope, inner.name ?? "") !== undefined) {
          escapeName(inner, scope, held);
        }
        break;
      case "MemberExpression":
        escapeName(inner, scope, held);
        break;
      default:
        break;
    }
  };

  const visit = (node: AstNode, scope: BindingScope): void => {
    if (node.type === "ReturnStatement") {
      escape(nodesAt(node, "argument")[0], scope, isGenerator(scope.frame.node));
    } else if (
      node.type === "ArrowFunctionExpression" &&
      nodesAt(node, "body")[0]?.type !== "BlockStatement"
    ) {
      escape(nodesAt(node, "body")[0], scope, false);
    } else if (node.type === "ClassDeclaration" || node.type === "ClassExpression") {
      for (const member of classMembers(node)) {
        escape(valueNode(member), scope, true);
      }
    }
  };
  return { closures, visit };
}
