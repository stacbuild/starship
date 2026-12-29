import { Array } from "effect";
import { effectMessage } from "./meta.ts";
import type { AstNode, RuleDefinition } from "./rule.ts";
import { memberAccess, TEST_FILE_PATTERN } from "./rule.ts";

const NAME_ARGUMENT: ReadonlyMap<string, number> = new Map([
  ["HttpApiGroup.make", 0],
  ["HttpApiBuilder.group", 1],
]);

type GroupCall = {
  readonly node: AstNode;
  readonly name: string | undefined;
};

function groupName(node: AstNode, index: number): string | undefined {
  const argument = node.arguments?.[index];
  return argument?.type === "Literal" && typeof argument.value === "string"
    ? argument.value
    : undefined;
}

function describeCalls(constructor: string, calls: ReadonlyArray<GroupCall>): string {
  const names = Array.flatMap(calls, (call) => (call.name === undefined ? [] : [call.name]));
  const named = names.length === calls.length ? ` (${Array.join(names, ", ")})` : "";
  return `\`${constructor}\` ${calls.length} times${named}`;
}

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
    const seen = new Map<string, Array<GroupCall>>();
    return {
      CallExpression(node) {
        const member = memberAccess(node.callee);
        const constructor = member === undefined ? "" : `${member.obj}.${member.prop}`;
        const index = NAME_ARGUMENT.get(constructor);
        if (index === undefined) {
          return;
        }
        seen.set(constructor, [
          ...(seen.get(constructor) ?? []),
          { node, name: groupName(node, index) },
        ]);
      },
      "Program:exit"() {
        const repeated = Array.filter([...seen], ([, calls]) => calls.length > 1);
        const extra = repeated[0]?.[1][1];
        if (extra === undefined) {
          return;
        }
        context.report({
          node: extra.node,
          message: effectMessage(
            `This file calls ${Array.join(
              Array.map(repeated, ([constructor, calls]) => describeCalls(constructor, calls)),
              " and ",
            )}; keep one group per file.`,
            "starship-effect/one-http-api-group",
          ),
        });
      },
    };
  },
};
