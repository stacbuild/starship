import { formatOxlintMessage } from "../../core/index.ts";
import { LINT_RULE_META } from "../meta.ts";
import type { AstComment, RuleDefinition } from "./ast.ts";
import { locationForOffset } from "./ast.ts";

const EM_DASH = "\u2014";

const DIRECTIVE_COMMENT_PATTERN =
  /^\s*(?:@ts-(?:expect-error|ignore|nocheck|check)\b|\/\s*<reference\b|(?:eslint|oxlint|bun-lint)-(?:disable|enable)(?:-(?:next-line|line))?\b|biome-ignore\b|prettier-ignore\b|bun-fmt-ignore\b|(?:v8|c8|istanbul)\s+ignore\b|@jsx\w*\b|[#@]__(?:PURE|NO_SIDE_EFFECTS)__\b)/;

function isShebang(comment: AstComment): boolean {
  return (
    comment.type === "Shebang" && comment.loc.start.line === 1 && comment.loc.start.column === 0
  );
}

export const noEmDash: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description: "Disallow U+2014 em-dash characters in source files.",
    },
    schema: [],
  },
  create(context) {
    const message = formatOxlintMessage(
      "Remove the em-dash (U+2014).",
      LINT_RULE_META["starship/no-em-dash"],
    );
    return {
      Program() {
        const text = context.sourceCode.getText();
        for (let index = text.indexOf(EM_DASH); index !== -1;) {
          context.report({ loc: locationForOffset(text, index), message });
          index = text.indexOf(EM_DASH, index + 1);
        }
      },
    };
  },
};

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
