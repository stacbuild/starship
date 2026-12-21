import { formatOxlintMessage } from "../../core/index.ts";
import { LINT_RULE_META } from "../meta.ts";
import type { AstComment, RuleDefinition } from "./ast.ts";

const DIRECTIVE_COMMENT_PATTERN =
  /^\s*(?:@ts-(?:expect-error|ignore|nocheck|check)\b|\/\s*<reference\b|(?:eslint|oxlint|bun-lint)-(?:disable|enable)(?:-(?:next-line|line))?\b|biome-ignore\b|prettier-ignore\b|bun-fmt-ignore\b|(?:v8|c8|istanbul)\s+ignore\b|@jsx\w*\b|[#@]__(?:PURE|NO_SIDE_EFFECTS)__\b)/;

function isShebang(comment: AstComment): boolean {
  return (
    comment.type === "Shebang" && comment.loc.start.line === 1 && comment.loc.start.column === 0
  );
}

export const noProseComments: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow inline prose comments; allow only interpreter, compiler, linter, formatter, and coverage directives.",
    },
    schema: [],
  },
  create(context) {
    const message = formatOxlintMessage(
      "Remove this prose comment.",
      LINT_RULE_META["starship/no-prose-comments"],
    );
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          if (!isShebang(comment) && !DIRECTIVE_COMMENT_PATTERN.test(comment.value)) {
            context.report({ loc: comment.loc, message });
          }
        }
      },
    };
  },
};
