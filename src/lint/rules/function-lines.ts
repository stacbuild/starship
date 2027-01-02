import { Array, Schema } from "effect";
import type { RuleMeta } from "../../core/index.ts";
import { formatOxlintMessage } from "../../core/index.ts";
import { LINT_RULE_META } from "../meta.ts";
import { SPLIT_COMPONENT } from "../shell-meta.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import { functionName } from "./branches.ts";
import { codeLineNumbers } from "./code-lines.ts";
import { returnsJsx } from "./jsx-functions.ts";
import { cachedOptions } from "./scope.ts";

export const DEFAULT_MAX_FUNCTION_LINES = 60;

export const DEFAULT_MAX_JSX_FUNCTION_LINES = 100;

const FunctionLinesOptions = Schema.Struct({
  max: Schema.optionalKey(Schema.Int),
  maxJsx: Schema.optionalKey(Schema.Int),
});

const optionsOf = cachedOptions(Schema.decodeUnknownOption(FunctionLinesOptions));

const isCalledInPlace = (fn: AstNode): boolean =>
  fn.parent?.type === "CallExpression" && fn.parent.callee === fn;

const RULE = LINT_RULE_META["starship/max-lines-per-function"];

const JSX_RULE: RuleMeta = { ...RULE, ways: [SPLIT_COMPONENT] };

export const maxLinesPerFunction: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Cap the lines of code of each function, without blank and comment-only lines: max (default 60), or maxJsx (default 100) for a function that returns JSX. A function called where it is written is not checked.",
    },
    schema: [
      {
        type: "object",
        properties: { max: { type: "integer" }, maxJsx: { type: "integer" } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = optionsOf(context.options);
    const max = options?.max ?? DEFAULT_MAX_FUNCTION_LINES;
    const maxJsx = options?.maxJsx ?? DEFAULT_MAX_JSX_FUNCTION_LINES;
    let code: ReadonlyArray<number> | undefined;
    const codeLines = (start: number, end: number): number => {
      code ??= codeLineNumbers(context.sourceCode.getText(), context.sourceCode.getAllComments());
      return Array.filter(code, (line) => line >= start && line <= end).length;
    };
    const check = (fn: AstNode): void => {
      const { start, end } = fn.loc ?? {};
      if (start === undefined || end === undefined || isCalledInPlace(fn)) {
        return;
      }
      const smallest = Math.min(max, maxJsx);
      const count = end.line - start.line < smallest ? 0 : codeLines(start.line, end.line);
      if (count <= smallest) {
        return;
      }
      const jsx = returnsJsx(fn);
      const cap = jsx ? maxJsx : max;
      if (count > cap) {
        context.report({
          node: fn,
          message: formatOxlintMessage(
            `\`${functionName(fn)}\` has ${count} lines of code, over the ${cap}-line cap for a function that returns ${jsx ? "JSX" : "no JSX"}.`,
            jsx ? JSX_RULE : RULE,
          ),
        });
      }
    };
    return {
      FunctionDeclaration: check,
      FunctionExpression: check,
      ArrowFunctionExpression: check,
    };
  },
};
