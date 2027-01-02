import { Array, Function, Option } from "effect";
import type { AstNode } from "../src/oracle/ast.ts";
import { childNodes, memberName, nodeEntries, single, unwrap } from "../src/oracle/ast.ts";
import { patternNames } from "../src/oracle/module-links.ts";
import { isFunction } from "./source.ts";

export type Located = { readonly node: AstNode; readonly around: ReadonlyArray<AstNode> };

export type Binding = {
  readonly name: string;
  readonly scope: AstNode;
  readonly isParameter: boolean;
  readonly init: AstNode | undefined;
  readonly declaration: AstNode;
};

function locate(program: AstNode): ReadonlyArray<Located> {
  const found: Array<Located> = [];
  const visit = (node: AstNode, around: ReadonlyArray<AstNode>): void => {
    found.push({ node, around });
    const inner = [...around, node];
    for (const child of childNodes(node)) {
      visit(child, inner);
    }
  };
  visit(program, []);
  return found;
}

export const field: {
  (name: string): (node: AstNode | null | undefined) => AstNode | undefined;
  (node: AstNode | null | undefined, name: string): AstNode | undefined;
} = Function.dual(2, (node: AstNode | null | undefined, name: string): AstNode | undefined => {
  const entries = node === undefined || node === null ? [] : nodeEntries(node);
  const entry = Array.findFirst(entries, ([key]) => key === name);
  return single(Option.getOrUndefined(entry)?.[1]);
});

function scopesOf({ around }: Located): ReadonlyArray<AstNode> {
  return Array.reverse(Array.filter(around, (node) => isFunction(node) || node.type === "Program"));
}

function bindingsOf(program: AstNode): ReadonlyArray<Binding> {
  return Array.flatMap(locate(program), (located): ReadonlyArray<Binding> => {
    const { node } = located;
    const [scope] = scopesOf(located);
    const parameters = isFunction(node)
      ? Array.map(Array.flatMap(node.params ?? [], patternNames), (name) => ({
          name,
          scope: node,
          isParameter: true,
          init: undefined,
          declaration: node,
        }))
      : [];
    const isDeclaration = node.type === "VariableDeclarator" || node.type === "FunctionDeclaration";
    const declared =
      isDeclaration && scope !== undefined
        ? Array.map(patternNames(node.id), (name) => ({
            name,
            scope,
            isParameter: false,
            init: node.type === "FunctionDeclaration" ? node : unwrap(node.init),
            declaration: node,
          }))
        : [];
    return [...parameters, ...declared];
  });
}

function resolve(
  bindings: ReadonlyArray<Binding>,
  located: Located,
  name: string,
): Binding | undefined {
  return Option.getOrUndefined(
    Array.findFirst(
      Array.flatMap(scopesOf(located), (scope) =>
        Array.filter(bindings, (binding) => binding.scope === scope && binding.name === name),
      ),
      () => true,
    ),
  );
}

export function rootOf(node: AstNode | null | undefined): AstNode | undefined {
  const inner = unwrap(node);
  return inner?.type === "MemberExpression" ? rootOf(inner.object) : inner;
}

const KEEPING_CALLS: ReadonlySet<string> = new Set(["assign", "freeze", "of", "succeed", "sync"]);

const isEffectFn = (callee: AstNode | undefined): boolean => {
  const inner = callee?.type === "CallExpression" ? unwrap(callee.callee) : callee;
  return ["fn", "fnUntraced"].includes(memberName(inner) ?? "");
};

function isUsedLater(
  bindings: ReadonlyArray<Binding>,
  nodes: ReadonlyArray<Located>,
  binding: Binding,
  seen: ReadonlyArray<Binding>,
): boolean {
  return (
    !seen.includes(binding) &&
    Array.some(
      nodes,
      (located) =>
        located.node.type === "Identifier" &&
        located.node.name === binding.name &&
        !isPropertyKey(located) &&
        located.node !== binding.declaration.id &&
        resolve(bindings, located, binding.name) === binding &&
        outlives(bindings, nodes, located, binding.scope, [...seen, binding]),
    )
  );
}

export function isPropertyKey({ node, around }: Located): boolean {
  const parent = around.at(-1);
  return (
    (parent?.type === "Property" &&
      parent.key === node &&
      parent.shorthand !== true &&
      parent.computed !== true) ||
    (parent?.type === "MemberExpression" && parent.property === node && parent.computed !== true)
  );
}

function outlives(
  bindings: ReadonlyArray<Binding>,
  nodes: ReadonlyArray<Located>,
  { node, around }: Located,
  scope: AstNode,
  seen: ReadonlyArray<Binding> = [],
): boolean {
  const path = [...around.slice(around.indexOf(scope) + 1), node];
  const isLater = (declaration: AstNode): boolean =>
    Array.some(
      bindings,
      (binding) =>
        binding.declaration === declaration && isUsedLater(bindings, nodes, binding, seen),
    );
  const start = Array.findFirstIndex(path, isFunction).pipe(
    Option.getOrElse(() => path.length - 1),
  );
  const first = path[start];
  if (first?.type === "FunctionDeclaration") {
    return isLater(first);
  }
  let isKept = true;
  for (let at = start - 1; at >= 0; at -= 1) {
    const parent = path[at];
    switch (parent?.type) {
      case "CallExpression":
        isKept =
          parent.callee !== path[at + 1] &&
          (isEffectFn(unwrap(parent.callee)) ||
            (isKept && KEEPING_CALLS.has(memberName(unwrap(parent.callee)) ?? "")));
        break;
      case "Property":
        isKept = true;
        break;
      case "AssignmentExpression":
      case "ReturnStatement":
        return isKept;
      case "VariableDeclarator":
        return isLater(parent);
      case "AwaitExpression":
      case "YieldExpression":
        if (!isKept) {
          return false;
        }
        break;
      default:
        break;
    }
  }
  return isKept && path[0]?.type !== "BlockStatement";
}

export type Scopes = {
  readonly nodes: ReadonlyArray<Located>;
  readonly binding: (located: Located, name: string) => Binding | undefined;
  readonly outlives: (located: Located, scope: AstNode) => boolean;
};

export function scopesIn(program: AstNode): Scopes {
  const nodes = locate(program);
  const bindings = bindingsOf(program);
  return {
    nodes,
    binding: (located, name) => resolve(bindings, located, name),
    outlives: (located, scope) => outlives(bindings, nodes, located, scope),
  };
}
