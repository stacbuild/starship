import { resolve } from "node:path";
import { formatOxlintMessage, matchGlob, matchGlobWithin } from "../../core/index.ts";
import { Schema } from "effect";
import { LINT_RULE_META } from "../meta.ts";
import { isTestFile } from "../test-files.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import { memberName, propertyName, stringLiteralValue } from "./ast.ts";
import { cachedOptions, isLintedFile, repoRelative } from "./scope.ts";

const ThinShellBudgetOption = Schema.Struct({
  maxBranches: Schema.Int,
  paths: Schema.Array(Schema.String),
});

const ThinShellOptions = Schema.Struct({
  root: Schema.String,
  budgets: Schema.Array(ThinShellBudgetOption),
});

type ThinShellBudgetOption = typeof ThinShellBudgetOption.Type;

const optionsOf = cachedOptions(Schema.decodeUnknownOption(ThinShellOptions));

const FUNCTIONS: ReadonlySet<string> = new Set([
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

const budgetOf = (
  budgets: ReadonlyArray<ThinShellBudgetOption>,
  rel: string,
): ThinShellBudgetOption | undefined =>
  budgets.findLast((budget) =>
    budget.paths.some((path) => matchGlob(path, rel) || matchGlobWithin(path, rel)),
  );

function isAstNode(value: unknown): value is AstNode {
  return (
    typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"
  );
}

function children(node: AstNode): ReadonlyArray<AstNode> {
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

function branchPoints(fn: AstNode): number {
  let count = 0;
  const visit = (node: AstNode): void => {
    if (isBranch(node)) {
      count++;
    }
    for (const child of children(node)) {
      if (!FUNCTIONS.has(child.type)) {
        visit(child);
      }
    }
  };
  for (const child of children(fn)) {
    if (!FUNCTIONS.has(child.type)) {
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
  const first = callee.arguments?.[0];
  return stringLiteralValue(first);
}

function functionName(fn: AstNode): string {
  if (fn.id?.type === "Identifier" && fn.id.name !== undefined) {
    return fn.id.name;
  }
  const parent = fn.parent ?? undefined;
  switch (parent?.type) {
    case "VariableDeclarator":
      return parent.id?.type === "Identifier" ? (parent.id.name ?? "function") : "function";
    case "Property":
    case "MethodDefinition":
    case "PropertyDefinition":
      return propertyName(parent.key) ?? "method";
    case "AssignmentExpression":
      return parent.left?.type === "MemberExpression"
        ? (memberName(parent.left) ?? "function")
        : parent.left?.type === "Identifier"
          ? (parent.left.name ?? "function")
          : "function";
    case "CallExpression":
      return calledName(parent) ?? "callback";
    default:
      return "function";
  }
}

export const thinShell: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Keep each function in a non-test file under a thinShell budget path within its branch-point budget: if, ?:, a switch case with a test, loops, && and || each count, ?? does not, and nested functions count on their own.",
    },
    schema: [
      {
        type: "object",
        properties: {
          root: { type: "string" },
          budgets: { type: "array", items: { type: "object" } },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = isLintedFile(context.filename) ? optionsOf(context.options) : undefined;
    const file = resolve(context.filename);
    const rel =
      options === undefined || isTestFile(file) ? undefined : repoRelative(options.root, file);
    const budget =
      options === undefined || rel === undefined ? undefined : budgetOf(options.budgets, rel);
    if (rel === undefined || budget === undefined) {
      return {};
    }
    const check = (fn: AstNode): void => {
      const count = branchPoints(fn);
      if (count <= budget.maxBranches) {
        return;
      }
      context.report({
        node: fn,
        message: formatOxlintMessage(
          `\`${functionName(fn)}\` in ${rel} has ${count} branch points, over its ${budget.maxBranches}-branch thin-shell budget. Extract the decision into a pure core function that an oracle owns, and call it from the shell.`,
          LINT_RULE_META["starship/thin-shell"],
        ),
      });
    };
    return {
      FunctionDeclaration: check,
      FunctionExpression: check,
      ArrowFunctionExpression: check,
    };
  },
};
