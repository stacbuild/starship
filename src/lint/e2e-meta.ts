import type { RuleMeta } from "../core/index.ts";

export const E2E_LINT_RULE_META = {
  "starship/e2e-no-retries": {
    id: "starship/e2e-no-retries",
    why: "A retry turns a flaky E2E test green and hides the fault; E2E tests run once and a failure is a fault to fix.",
    ways: [
      { safety: "safe", text: "Set retries to 0 in e2e.config.ts and drop --retries flags." },
      {
        safety: "care",
        text: "Replace the race the retry hides with a wait for the condition, such as expect.poll or locator.waitFor().",
      },
    ],
    example: {
      finding: "export default { retries: 2 } satisfies E2EConfig",
      fixed: "export default { retries: 0 } satisfies E2EConfig",
    },
  },
  "starship/e2e-no-blind-sleeps": {
    id: "starship/e2e-no-blind-sleeps",
    why: "A fixed sleep is too short on a slow run and wasted time on a fast one; an E2E test waits for the condition it needs.",
    ways: [
      {
        safety: "care",
        text: "Wait for the condition with expect.poll, locator.waitFor(), or an e2e matcher.",
      },
      {
        safety: "care",
        text: "Bound a real wait with AbortSignal.timeout on the request that needs it.",
      },
    ],
    example: {
      finding: "await Bun.sleep(2000)",
      fixed: 'await expect(screen.getByText("Paid")).toBeVisible()',
    },
  },
  "starship/e2e-no-internal-imports": {
    id: "starship/e2e-no-internal-imports",
    why: "E2E tests drive the deployed system from outside; importing domain, vendor, service, or ui code, or the database outside its seeding exceptions, couples them to internals and lets them skip the path a user takes.",
    ways: [
      {
        safety: "care",
        text: "Drive the behavior through the public API or the browser instead of calling the package.",
      },
      {
        safety: "care",
        text: "Import shared wire types and clients, which E2E tests may use.",
      },
      {
        safety: "person",
        text: "Ask the owner to add the seeding module to Starship.e2e allowImports.",
      },
    ],
    example: {
      finding: 'tooling/e2e/src/checkout.e2e.test.ts imports "@acme/orders"',
      fixed:
        "tooling/e2e/src/checkout.e2e.test.ts calls the orders endpoint through the typed API client",
    },
  },
  "starship/e2e-no-playwright": {
    id: "starship/e2e-no-playwright",
    why: "Starship standardizes E2E tests on `e2e` (e2e.com) with the `@e2e-dev/web` engine; a Playwright import brings a second runner whose config, retries, and reports the `e2e run` gate never sees.",
    ways: [
      {
        safety: "care",
        text: 'Import `expect` from "e2e" and `test` from "@e2e-dev/web", or from a `test.extend` fixture built on it.',
      },
      {
        safety: "care",
        text: "Move playwright.config.ts settings to e2e.config.ts (`satisfies E2EConfig`, `retries: 0`), run the tests with `e2e run`, and remove the Playwright packages from package.json.",
      },
    ],
    example: {
      finding: 'import { expect, test } from "@playwright/test"',
      fixed: 'import { expect } from "e2e"; import { test } from "@e2e-dev/web"',
    },
  },
} satisfies { readonly [id: string]: RuleMeta };
