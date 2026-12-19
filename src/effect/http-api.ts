import { effectMessage } from "./meta.ts";
import type { RuleDefinition } from "./rule.ts";
import { memberAccess, TEST_FILE_PATTERN } from "./rule.ts";

const GROUP_CONSTRUCTORS: ReadonlySet<string> = new Set([
  "HttpApiGroup.make",
  "HttpApiBuilder.group",
]);

export const oneHttpApiGroup: RuleDefinition = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Allow at most one HttpApiGroup.make and at most one HttpApiBuilder.group per non-test file, so each file holds one cohesive group and its handlers.",
    },
    schema: [],
  },
  create(context) {
    if (TEST_FILE_PATTERN.test(context.filename)) {
      return {};
    }
    const seen = new Map<string, number>();
    return {
      CallExpression(node) {
        const member = memberAccess(node.callee);
        const constructor = member === undefined ? "" : `${member.obj}.${member.prop}`;
        if (!GROUP_CONSTRUCTORS.has(constructor)) {
          return;
        }
        const count = (seen.get(constructor) ?? 0) + 1;
        seen.set(constructor, count);
        if (count > 1) {
          context.report({
            node,
            message: effectMessage(
              `This file calls \`${constructor}\` ${count} times; keep one group per file.`,
              "starship-effect/one-http-api-group",
            ),
          });
        }
      },
    };
  },
};
