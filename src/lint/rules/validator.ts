import { formatOxlintMessage } from "../../core/index.ts";
import { LINT_RULE_META } from "../meta.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import { memberName, propertyName, stringLiteralValue, unwrapTypeWrappers } from "./ast.ts";

const SERVER_FN = "createServerFn";

const START_MODULE = /^@tanstack\/[a-z-]*start(?:\/|$)/;

const VALIDATOR_METHODS: ReadonlySet<string> = new Set(["inputValidator", "validator"]);

const RAW_FUNCTIONS: ReadonlySet<string> = new Set([
  "ArrowFunctionExpression",
  "FunctionExpression",
]);

function chainRoot(node: AstNode | null | undefined): string | undefined {
  let current = unwrapTypeWrappers(node);
  while (current?.type === "CallExpression") {
    const callee = unwrapTypeWrappers(current.callee);
    if (callee?.type === "Identifier") {
      return callee.name;
    }
    current = callee?.type === "MemberExpression" ? unwrapTypeWrappers(callee.object) : undefined;
  }
  return undefined;
}

export const validatorNotFunction: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow a raw function as the inputValidator or validator of a createServerFn chain; pass a Standard Schema so the server decodes untrusted input.",
    },
    schema: [],
  },
  create(context) {
    const serverFns = new Set([SERVER_FN]);
    return {
      ImportDeclaration(node) {
        const source = stringLiteralValue(node.source);
        if (source === undefined || !START_MODULE.test(source)) {
          return;
        }
        for (const specifier of node.specifiers ?? []) {
          const local = specifier?.local?.name;
          if (
            specifier?.type === "ImportSpecifier" &&
            propertyName(specifier.imported) === SERVER_FN &&
            local !== undefined
          ) {
            serverFns.add(local);
          }
        }
      },
      CallExpression(node) {
        const callee = unwrapTypeWrappers(node.callee);
        const method = callee?.type === "MemberExpression" ? memberName(callee) : undefined;
        if (method === undefined || !VALIDATOR_METHODS.has(method)) {
          return;
        }
        const root = chainRoot(callee?.object);
        const validator = unwrapTypeWrappers(node.arguments?.[0]);
        if (
          root === undefined ||
          !serverFns.has(root) ||
          validator === undefined ||
          !RAW_FUNCTIONS.has(validator.type)
        ) {
          return;
        }
        context.report({
          node: validator,
          message: formatOxlintMessage(
            `Pass a Standard Schema to \`.${method}\`, not a raw function.`,
            LINT_RULE_META["starship/validator-not-function"],
          ),
        });
      },
    };
  },
};
