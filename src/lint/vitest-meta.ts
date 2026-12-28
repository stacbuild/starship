import type { RuleMeta } from "../core/index.ts";

export const VITEST_LINT_RULE_META = {
  "starship/no-vitest": {
    id: "starship/no-vitest",
    why: "Starship runs every test on Bun: contract tests on bun:test, Effect tests on @stacbuild/starship/testing, and laws on the oracle engine. A file that imports Vitest needs a second test runner, and the lint rules for bun:test do not check it.",
    ways: [
      {
        safety: "care",
        text: "Import test, it, describe, expect, and the hooks from bun:test, and it.effect from @stacbuild/starship/testing instead of @effect/vitest.",
      },
      {
        safety: "care",
        text: "State a property from @fast-check/vitest as a law with oracleProperty and fc from @stacbuild/starship/oracle.",
      },
      {
        safety: "care",
        text: "Delete the Vitest config, move the settings you still need to [test] in bunfig.toml, and remove the Vitest packages from package.json.",
      },
    ],
    example: {
      finding: 'import { expect, test } from "vitest"',
      fixed: 'import { expect, test } from "bun:test"',
    },
  },
} satisfies { readonly [id: string]: RuleMeta };
