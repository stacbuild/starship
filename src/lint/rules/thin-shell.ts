import { resolve } from "node:path";
import { formatOxlintMessage, matchGlob, matchGlobWithin } from "../../core/index.ts";
import { Schema } from "effect";
import { LINT_RULE_META } from "../meta.ts";
import { isTestSupportFile } from "../test-files.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import { branchPoints, functionName } from "./branches.ts";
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

const budgetOf = (
  budgets: ReadonlyArray<ThinShellBudgetOption>,
  rel: string,
): ThinShellBudgetOption | undefined =>
  budgets.findLast((budget) =>
    budget.paths.some((path) => matchGlob(path, rel) || matchGlobWithin(path, rel)),
  );

export const thinShell: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Keep each function in a production file (not a test or testkit) under a thinShell budget path within its branch-point budget: if, ?:, a switch case with a test, loops, && and || each count, ?? does not, and nested functions count on their own.",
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
      options === undefined || isTestSupportFile(file)
        ? undefined
        : repoRelative(options.root, file);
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
