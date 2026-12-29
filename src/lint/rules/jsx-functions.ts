import { Array } from "effect";
import type { AstNode } from "./ast.ts";
import { memberName, unwrapTypeWrappers } from "./ast.ts";
import { childNodes, FUNCTION_TYPES, isAstNode } from "./branches.ts";

const PORTAL = "createPortal";

const LIST_METHODS: ReadonlySet<string> = new Set(["map", "flatMap"]);

type Locals = ReadonlyMap<string, ReadonlyArray<AstNode>>;

type Search = { readonly locals: Locals; readonly seen: ReadonlySet<AstNode> };

function ownNodes(fn: AstNode): ReadonlyArray<AstNode> {
  const found: Array<AstNode> = [];
  const visit = (node: AstNode): void => {
    found.push(node);
    if (!FUNCTION_TYPES.has(node.type)) {
      for (const child of childNodes(node)) {
        visit(child);
      }
    }
  };
  for (const child of childNodes(fn)) {
    visit(child);
  }
  return found;
}

function assignedValue(node: AstNode): readonly [string | undefined, AstNode | null | undefined] {
  switch (node.type) {
    case "VariableDeclarator":
      return [node.id?.name, node.init];
    case "AssignmentExpression":
      return [node.left?.name, node.right];
    case "FunctionDeclaration":
      return [node.id?.name, node];
    default:
      return [undefined, undefined];
  }
}

function localsOf(nodes: ReadonlyArray<AstNode>, outer: Locals): Locals {
  const own = new Map<string, Array<AstNode>>();
  for (const node of nodes) {
    const [name, value] = assignedValue(node);
    if (name !== undefined && value !== undefined && value !== null) {
      own.set(name, [...(own.get(name) ?? []), value]);
    }
  }
  return new Map([...outer, ...own]);
}

function callRendersJsx(call: AstNode, search: Search): boolean {
  const callee = unwrapTypeWrappers(call.callee);
  const first = unwrapTypeWrappers(call.arguments?.[0]);
  const member = callee?.type === "MemberExpression" ? memberName(callee) : undefined;
  if (member !== undefined && LIST_METHODS.has(member)) {
    return first !== undefined && FUNCTION_TYPES.has(first.type) && functionRenders(first, search);
  }
  const name = member ?? callee?.name;
  return name === PORTAL
    ? rendersJsx(first, search)
    : callee?.type === "Identifier" &&
        Array.some(search.locals.get(callee.name ?? "") ?? [], (value) => {
          const local = unwrapTypeWrappers(value);
          return (
            local !== undefined && FUNCTION_TYPES.has(local.type) && functionRenders(local, search)
          );
        });
}

function rendersJsx(value: AstNode | null | undefined, search: Search): boolean {
  const node = unwrapTypeWrappers(value);
  if (node === undefined || search.seen.has(node)) {
    return false;
  }
  const inner: Search = { locals: search.locals, seen: new Set([...search.seen, node]) };
  switch (node.type) {
    case "JSXElement":
    case "JSXFragment":
      return true;
    case "ConditionalExpression":
      return Array.some(
        childNodes(node),
        (child) => child !== node.test && rendersJsx(child, inner),
      );
    case "LogicalExpression":
      return rendersJsx(node.left, inner) || rendersJsx(node.right, inner);
    case "ArrayExpression":
      return Array.some(node.elements ?? [], (element) => rendersJsx(element, inner));
    case "Identifier":
      return Array.some(search.locals.get(node.name ?? "") ?? [], (local) =>
        rendersJsx(local, inner),
      );
    case "CallExpression":
      return callRendersJsx(node, inner);
    default:
      return false;
  }
}

function functionRenders(fn: AstNode, search: Search): boolean {
  if (search.seen.has(fn)) {
    return false;
  }
  const nodes = ownNodes(fn);
  const inner: Search = {
    locals: localsOf(nodes, search.locals),
    seen: new Set([...search.seen, fn]),
  };
  const body = isAstNode(fn.body) ? fn.body : undefined;
  return body !== undefined && body.type !== "BlockStatement"
    ? rendersJsx(body, inner)
    : Array.some(
        nodes,
        (node) => node.type === "ReturnStatement" && rendersJsx(node.argument, inner),
      );
}

export const returnsJsx = (fn: AstNode): boolean =>
  functionRenders(fn, { locals: new Map(), seen: new Set() });
