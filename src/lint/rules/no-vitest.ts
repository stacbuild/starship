import { Array } from "effect";
import { formatOxlintMessage, matchModulePattern } from "../../core/index.ts";
import { VITEST_LINT_RULE_META } from "../vitest-meta.ts";
import type { AstNode, RuleDefinition } from "./ast.ts";
import { moduleSourceListeners, stringLiteralValue } from "./ast.ts";

const VITEST_MODULES: ReadonlyArray<string> = [
  "vitest",
  "@vitest/*",
  "@effect/vitest",
  "@fast-check/vitest",
];

const detailOf = (specifier: string): string =>
  matchModulePattern("@fast-check/vitest", specifier)
    ? `Tests run on Bun, so no file imports "${specifier}"; state its properties with oracleProperty and fc from @stacbuild/starship/oracle.`
    : `Tests run on Bun, so no file imports "${specifier}".`;

export const noVitest: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow every import of vitest, @vitest/*, @effect/vitest, and @fast-check/vitest, and their subpaths, type imports included, in every linted file; tests run on bun:test, @stacbuild/starship/testing, and @stacbuild/starship/oracle.",
    },
    schema: [],
  },
  create(context) {
    const check = (node: AstNode, specifier: string): void => {
      if (Array.some(VITEST_MODULES, (pattern) => matchModulePattern(pattern, specifier))) {
        context.report({
          node,
          message: formatOxlintMessage(
            detailOf(specifier),
            VITEST_LINT_RULE_META["starship/no-vitest"],
          ),
        });
      }
    };
    return {
      ...moduleSourceListeners(check),
      TSImportType(node) {
        const specifier = stringLiteralValue(node.source);
        if (specifier !== undefined) {
          check(node, specifier);
        }
      },
    };
  },
};
