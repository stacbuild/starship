import type { AstNode } from "./ast.ts";
import { memberName, propertyName, stringLiteralValue } from "./ast.ts";

export const FUNCTION_TYPES: ReadonlySet<string> = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

const LOOPS: ReadonlySet<string> = new Set([
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
]);

type FunctionBranches = {
  readonly name: string;
  readonly count: number;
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
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent") {
      continue;
    }
    if (isAstNode(value)) {
      found.push(value);
    } else if (Array.isArray(value)) {
      const items: ReadonlyArray<unknown> = value;
      found.push(...items.filter(isAstNode));
    }
  }
  return found;
}

export function walkAst(
  root: AstNode,
  enter: (node: AstNode, ancestors: ReadonlyArray<AstNode>) => void,
): void {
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
}

function isBranch(node: AstNode): boolean {
  switch (node.type) {
    case "IfStatement":
    case "ConditionalExpression":
      return true;
    case "SwitchCase":
      return node.test !== null && node.test !== undefined;
    case "LogicalExpression":
      return node.operator === "&&" || node.operator === "||";
    default:
      return LOOPS.has(node.type);
  }
}

export function branchPoints(fn: AstNode): number {
  let count = 0;
  const visit = (node: AstNode): void => {
    if (isBranch(node)) {
      count++;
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
  return count;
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

export function functionName(
  fn: AstNode,
  parent: AstNode | undefined = fn.parent ?? undefined,
): string {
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
}

export function fileBranchCounts(program: AstNode): FileBranches {
  const functions: Array<FunctionBranches> = [];
  walkAst(program, (node, ancestors) => {
    if (FUNCTION_TYPES.has(node.type)) {
      functions.push({
        name: functionName(node, ancestors.at(-1)),
        count: branchPoints(node),
        node,
      });
    }
  });
  return {
    total: functions.reduce((sum, fn) => sum + fn.count, branchPoints(program)),
    functions,
  };
}
