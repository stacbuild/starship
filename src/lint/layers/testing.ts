import type { OxlintOverride, RuleEntry } from "../oxlint-types.ts";
import { TEST_FILES } from "../test-files.ts";
import type { LintLayer, RuleTable } from "./layer.ts";
import { pickAnywhere, pickJsPlugins, TESTING_RULES } from "./upstream.ts";

export const EFFECT_TEST_BLOCKS: ReadonlyArray<string> = ["it.effect", "it.scoped", "it.live"];

type TestingLayerOptions = {
  readonly testBlocks: ReadonlyArray<string>;
};

type TestFileRules = {
  readonly files: ReadonlyArray<string>;
  readonly rules: RuleTable;
};

function testFileRules(testBlocks: ReadonlyArray<string>): ReadonlyArray<TestFileRules> {
  const expectExpect: RuleEntry = [
    "error",
    { additionalTestBlockFunctions: [...new Set([...EFFECT_TEST_BLOCKS, ...testBlocks])] },
  ];
  return [
    {
      files: TEST_FILES,
      rules: {
        "bun:test/no-disabled-tests": "error",
        "bun:test/no-focused-tests": "error",
        "bun:test/expect-expect": expectExpect,
        "bun:test/no-conditional-expect": "error",
        "bun:test/valid-expect": "error",
        "vitest/no-disabled-tests": "error",
        "vitest/no-focused-tests": "error",
        "vitest/expect-expect": expectExpect,
        "vitest/no-conditional-expect": "error",
        "vitest/valid-expect": "error",
        "starship/no-module-mock": "error",
        "starship/no-real-timers-in-tests": "error",
        "starship/no-source-reads-in-tests": "error",
        "starship/no-inline-lint-disable-in-tests": "error",
        ...pickAnywhere(TESTING_RULES),
      },
    },
  ];
}

export function testingLayer(options: TestingLayerOptions): LintLayer {
  return {
    rules: {},
    overrides: testFileRules(options.testBlocks).map(({ files, rules }): OxlintOverride => ({
      files: [...files],
      rules,
    })),
    jsPlugins: pickJsPlugins(["no-only-tests"]),
  };
}
