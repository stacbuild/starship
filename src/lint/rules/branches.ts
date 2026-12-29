import { Array, Function, Order, Record } from "effect";
import type { AstNode } from "./ast.ts";
import { memberName, propertyName, stringLiteralValue } from "./ast.ts";

export const FUNCTION_TYPES: ReadonlySet<string> = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

export const LOOP_KINDS: ReadonlyMap<string, string> = new Map([
  ["ForStatement", "for"],
  ["ForInStatement", "for...in"],
  ["ForOfStatement", "for...of"],
  ["WhileStatement", "while"],
  ["DoWhileStatement", "do...while"],
]);

export type BranchSite = {
  readonly kind: string;
  readonly line: number;
};

type FunctionBranches = {
  readonly name: string;
  readonly count: number;
  readonly sites: ReadonlyArray<BranchSite>;
  readonly node: AstNode;
};

type FileBranches = {
  readonly total: number;
  readonly functions: ReadonlyArray<FunctionBranches>;
};

export function isAstNode(value: unknown): value is AstNode {
  return (
    typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"
  );
}

export function childNodes(node: AstNode): ReadonlyArray<AstNode> {
  const found: Array<AstNode> = [];
  const record: Readonly<Record<string, unknown>> = node;
  for (const [key, value] of Record.toEntries(record)) {
    if (key === "parent") {
      continue;
    }
    if (isAstNode(value)) {
      found.push(value);
    } else if (Array.isArray(value)) {
      const items: ReadonlyArray<unknown> = value;
      found.push(...Array.filter(items, isAstNode));
    }
  }
  return found;
}

export const walkAst: {
  (enter: (node: AstNode, ancestors: ReadonlyArray<AstNode>) => void): (root: AstNode) => void;
  (root: AstNode, enter: (node: AstNode, ancestors: ReadonlyArray<AstNode>) => void): void;
} = Function.dual(
  2,
  (root: AstNode, enter: (node: AstNode, ancestors: ReadonlyArray<AstNode>) => void): void => {
    const ancestors: Array<AstNode> = [];
    const visit = (node: AstNode): void => {
      enter(node, ancestors);
      ancestors.push(node);
      for (const child of childNodes(node)) {
        visit(child);
      }
      ancestors.pop();
    };
    visit(root);
  },
);

function branchKind(node: AstNode): string | undefined {
  switch (node.type) {
    case "IfStatement":
      return "if";
    case "ConditionalExpression":
      return "?:";
    case "SwitchCase":
      return node.test === null || node.test === undefined ? undefined : "case";
    case "LogicalExpression":
      return node.operator === "&&" || node.operator === "||" ? node.operator : undefined;
    default:
      return LOOP_KINDS.get(node.type);
  }
}

export function branchSites(fn: AstNode): ReadonlyArray<BranchSite> {
  const sites: Array<BranchSite> = [];
  const visit = (node: AstNode): void => {
    const kind = branchKind(node);
    if (kind !== undefined) {
      sites.push({ kind, line: node.loc?.start.line ?? 0 });
    }
    for (const child of childNodes(node)) {
      if (!FUNCTION_TYPES.has(child.type)) {
        visit(child);
      }
    }
  };
  for (const child of childNodes(fn)) {
    if (!FUNCTION_TYPES.has(child.type)) {
      visit(child);
    }
  }
  return Array.sort(
    sites,
    Order.make<BranchSite>((left, right) =>
      left.line < right.line ? -1 : left.line > right.line ? 1 : 0,
    ),
  );
}

const MAX_LISTED_SITES = 8;

export function formatBranchSites(sites: ReadonlyArray<BranchSite>): string {
  const listed = Array.map(
    sites.slice(0, MAX_LISTED_SITES),
    (site, index) => `${index === 0 ? "line " : ""}${site.line} (${site.kind})`,
  );
  const more = sites.length - MAX_LISTED_SITES;
  return `Branch points: ${Array.join([...listed, ...(more > 0 ? [`and ${more} more`] : [])], ", ")}.`;
}

function calledName(call: AstNode): string | undefined {
  const callee = call.callee ?? undefined;
  if (callee?.type !== "CallExpression") {
    return undefined;
  }
  return stringLiteralValue(callee.arguments?.[0]);
}

function assignedName(left: AstNode | null | undefined): string {
  if (left?.type === "MemberExpression") {
    return memberName(left) ?? "function";
  }
  return left?.type === "Identifier" ? (left.name ?? "function") : "function";
}

export const functionName: {
  (fn: AstNode, parent?: AstNode): string;
  (parent?: AstNode): (fn: AstNode) => string;
} = Function.dual(
  (args) => args.length >= 2 || (isAstNode(args[0]) && FUNCTION_TYPES.has(args[0].type)),
  (fn: AstNode, parent: AstNode | undefined = fn.parent ?? undefined): string => {
    if (fn.id?.type === "Identifier" && fn.id.name !== undefined) {
      return fn.id.name;
    }
    switch (parent?.type) {
      case "VariableDeclarator":
        return parent.id?.type === "Identifier" ? (parent.id.name ?? "function") : "function";
      case "Property":
      case "MethodDefinition":
      case "PropertyDefinition":
        return propertyName(parent.key) ?? "method";
      case "AssignmentExpression":
        return assignedName(parent.left);
      case "CallExpression":
        return calledName(parent) ?? "callback";
      default:
        return "function";
    }
  },
);

export function fileBranchCounts(program: AstNode): FileBranches {
  const functions: Array<FunctionBranches> = [];
  walkAst(program, (node, ancestors) => {
    if (FUNCTION_TYPES.has(node.type)) {
      const sites = branchSites(node);
      functions.push({
        name: functionName(node, ancestors.at(-1)),
        count: sites.length,
        sites,
        node,
      });
    }
  });
  return {
    total: Array.reduce(functions, branchSites(program).length, (sum, fn) => sum + fn.count),
    functions,
  };
}
