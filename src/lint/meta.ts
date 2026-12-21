import type { RuleMeta } from "../core/index.ts";

export const LINT_RULE_META = {
  "starship/no-module-mock": {
    id: "starship/no-module-mock",
    why: "Module mocks swap code behind the test's back and leak between files; Effect Layers make every fake an explicit, typed dependency.",
    ways: [
      {
        safety: "care",
        text: "Provide a fake Layer for the service the code under test requires.",
      },
      { safety: "care", text: "Pass the dependency in as a parameter at an explicit seam." },
    ],
    example: {
      finding: 'mock.module("./mailer.ts", () => ({ send: fake }))',
      fixed: "program.pipe(Effect.provide(Mailer.layerFake))",
    },
  },
  "starship/no-real-timers-in-tests": {
    id: "starship/no-real-timers-in-tests",
    why: "Tests that wait for real time are slow and flaky; TestClock makes time deterministic.",
    ways: [
      { safety: "safe", text: "Advance TestClock instead of arming a real timer." },
      { safety: "care", text: "Use the repository's Bun test helper instead of @effect/vitest." },
    ],
    example: {
      finding: "await Bun.sleep(1000)",
      fixed: 'yield* TestClock.adjust("1 second")',
    },
  },
  "starship/no-source-reads-in-tests": {
    id: "starship/no-source-reads-in-tests",
    why: "A test that reads source text breaks on every refactor and proves nothing about behavior.",
    ways: [
      { safety: "care", text: "Assert the code's observable behavior instead." },
      { safety: "care", text: "Enforce the structure with a lint rule over the AST." },
    ],
    example: {
      finding: 'readFileSync("src/orders.ts", "utf8").includes("Effect.gen")',
      fixed: "the test runs the program and checks its result",
    },
  },
  "starship/no-inline-lint-disable-in-tests": {
    id: "starship/no-inline-lint-disable-in-tests",
    why: "Tests prove the rules hold; a test that switches a rule off hides the problem the rule names.",
    ways: [
      { safety: "safe", text: "Refactor the test so the rule passes." },
      {
        safety: "person",
        text: "Ask the owner for a sunset waiveLint entry if the rule cannot pass yet.",
      },
    ],
    example: {
      finding: "// oxlint-disable-next-line no-console",
      fixed: "the test asserts on the logger's output instead of printing",
    },
  },
  "starship/no-quarantined-imports": {
    id: "starship/no-quarantined-imports",
    why: "A quarantined sunset path is a workaround on its way out, so it gains no new callers.",
    ways: [
      { safety: "safe", text: "Import the replacement the sunset entry names instead." },
      { safety: "person", text: "Ask the sunset's owner before adding a caller." },
    ],
    example: {
      finding: 'import { legacy } from "./legacy.ts"',
      fixed: 'import { current } from "./current.ts"',
    },
  },
  "starship/no-prose-comments": {
    id: "starship/no-prose-comments",
    why: "Every fact has one home that a check keeps true; prose comments drift from the code they describe.",
    ways: [
      {
        safety: "care",
        text: "Route the fact to its home: domain rules to oracle files, architecture to CONTEXT.md, workarounds to sunsets.yaml, friction to papercuts.yaml, quirks to test assertions, history to git.",
      },
      { safety: "safe", text: "Delete the comment when the code already says it." },
    ],
    example: {
      finding: "// retry twice because the vendor drops the first request",
      fixed: "a test named after the vendor quirk asserts the retry",
    },
  },
  "starship/boundary-imports": {
    id: "starship/boundary-imports",
    why: "Imports cross workspaces only by package name, so each import passes through the package's public exports and the kind boundaries.",
    ways: [
      { safety: "safe", text: "Import the other workspace by its package name." },
      { safety: "care", text: "Export what you need from the other package's public entry." },
    ],
    example: {
      finding: 'import { billing } from "../../billing/src/index.ts"',
      fixed: 'import { billing } from "@acme/billing"',
    },
  },
  "starship/validator-not-function": {
    id: "starship/validator-not-function",
    why: "A server function's validator is the only check on untrusted client input; a raw function only asserts the type, while a Standard Schema decodes the value and rejects bad input at the boundary.",
    ways: [
      {
        safety: "safe",
        text: "Pass Schema.toStandardSchemaV1(schema) built from the input's Effect Schema.",
      },
      {
        safety: "care",
        text: "Move the input's shape into a shared Schema that the caller and the server both use.",
      },
    ],
    example: {
      finding: "createServerFn().inputValidator((id: string) => id)",
      fixed: "createServerFn().inputValidator(Schema.toStandardSchemaV1(Schema.String))",
    },
  },
  "starship/external-imports": {
    id: "starship/external-imports",
    why: "Some external packages belong to one layer, such as HTTP frameworks in apps; the host bans them where they would couple a package to a transport.",
    ways: [
      { safety: "care", text: "Move the code that needs the package into an app." },
      { safety: "care", text: "Declare a port in this package and let the app implement it." },
    ],
    example: {
      finding: '@acme/orders (domain) must not import "hono"',
      fixed: "@acme/api mounts the Hono routes and calls @acme/orders",
    },
  },
  "starship/no-ambient-env": {
    id: "starship/no-ambient-env",
    why: "Configuration enters through the composition root, so a package's behavior never depends on hidden process state.",
    ways: [
      {
        safety: "care",
        text: "Read the value through an Effect Config or a service the composition root provides.",
      },
      { safety: "person", text: "Ask the owner to add the package to the ambientEnv allow list." },
    ],
    example: {
      finding: "process.env.API_KEY in @acme/orders",
      fixed: 'yield* Config.redacted("API_KEY") in the app that provides the layer',
    },
  },
  "starship/no-junk-drawer-files": {
    id: "starship/no-junk-drawer-files",
    why: "A module named types, helpers, utils, common, misc, shared, or stuff, or a numbered part split, says nothing about what it owns, so unrelated code collects in it and every reader has to open it to find out.",
    ways: [
      {
        safety: "safe",
        text: "Let TypeScript infer a type used once, and keep a named type beside the code that produces it.",
      },
      {
        safety: "care",
        text: "Name the module after the domain concept or role it owns, such as invoice.ts, refund-policy.ts, or http-client.ts, and move each export to the module that owns its concept.",
      },
    ],
    example: {
      finding: "src/utils.ts exports formatPrice, retryFetch, and the Order type",
      fixed:
        "src/price.ts exports formatPrice, src/http/client.ts owns the retry, and Order lives in src/order.ts",
    },
  },
  "starship/file-size": {
    id: "starship/file-size",
    why: "A file over its budget holds more than one concern, so agents load code they do not need and merges collide; the fileSize pack in starship.config.ts sets each path's budget in lines of code, without blank or comment-only lines.",
    ways: [
      {
        safety: "safe",
        text: "Remove redundant manual types: declare concrete services as Context.Service<Self>()(id, { make }), and let TypeScript infer query and helper return types.",
      },
      {
        safety: "care",
        text: "Separate I/O adapters (src/repo/, src/http/) from pure rules and parsers, so the pure logic sits where an oracle can own it.",
      },
      {
        safety: "care",
        text: "Split a module that holds several subdomains along its real domain nouns, with one HttpApiGroup per file. Never create types.ts, helpers.ts, or utils.ts.",
      },
      {
        safety: "person",
        text: "Ask the owner to change the budget in starship.config.ts, or to record a sunset waiveLint entry while the split lands.",
      },
    ],
    example: {
      finding: "src/orders.ts has 612 lines of code, over its 350-line budget.",
      fixed:
        "src/orders/pricing.ts holds the pure rules, src/orders/repo.ts the queries, and src/orders/service.ts the Layer",
    },
  },
  "starship/thin-shell": {
    id: "starship/thin-shell",
    why: "A shell file orchestrates I/O: it calls ports, decodes results, and hands values to pure core functions. Strict oracle ownership excludes shell paths, so a branch in a shell is a decision no oracle checks; the thinShell pack in starship.config.ts caps the branch points in each function there.",
    ways: [
      {
        safety: "care",
        text: "Extract the decision into a pure core function, own it with an oracle, and call it from the shell.",
      },
      {
        safety: "safe",
        text: "Write a default for an absent value with ??, which does not count as a branch.",
      },
      {
        safety: "person",
        text: "Ask the owner to change the budget in starship.config.ts, or to record a sunset waiveLint entry while the extraction lands.",
      },
    ],
    example: {
      finding:
        "`syncPlacement` in packages/market/src/shell/placement.ts has 9 branch points, over its 4-branch thin-shell budget.",
      fixed:
        "src/placement-rules.ts#placementDecision decides, an oracle owns it, and syncPlacement calls it and runs the I/O it names.",
    },
  },
  "starship/io-imports": {
    id: "starship/io-imports",
    why: "I/O stays in adapters so every other file is pure and an oracle can own it: in domain and vendor packages only src/repo/ opens the database and only src/http/ speaks HTTP, and a shared package reaches no I/O at all. Type-only imports carry no I/O and pass.",
    ways: [
      {
        safety: "safe",
        text: "Change an import used only for types to `import type`.",
      },
      {
        safety: "care",
        text: "Move the code that reaches the database into src/repo/, or the code that speaks HTTP into src/http/, behind a service the rest of the package requires.",
      },
      {
        safety: "care",
        text: "Move I/O out of a shared package into the platform, domain, or vendor package that owns it.",
      },
      {
        safety: "person",
        text: "Ask the owner for a sunset waiveLint entry while the move lands.",
      },
    ],
    example: {
      finding: 'packages/accounts/src/accounts.ts imports DbClient from "@acme/db"',
      fixed:
        "packages/accounts/src/repo/accounts.ts owns the DbClient queries, and src/accounts.ts re-exports the service",
    },
  },
  "starship/adapter-io": {
    id: "starship/adapter-io",
    why: "Strict oracle ownership skips adapters because they do I/O; a file under src/repo/ or src/http/ that reaches no database or HTTP module is pure code hiding from its oracle.",
    ways: [
      {
        safety: "care",
        text: "Move the pure file out of src/repo/ or src/http/ into the package's core, where an oracle owns it.",
      },
      {
        safety: "care",
        text: "Merge the file into the adapter that does the I/O it supports.",
      },
    ],
    example: {
      finding: "packages/tickets/src/http/parse.ts sits in src/http/ but reaches no HTTP module",
      fixed: "packages/tickets/src/parse.ts holds the parser, and an oracle owns it",
    },
  },
  "starship/adapter-branches": {
    id: "starship/adapter-branches",
    why: "An adapter is excluded from strict oracle ownership, so every decision in it goes unchecked; the caps keep each adapter function and file thin enough that its branches are I/O plumbing, not domain rules.",
    ways: [
      {
        safety: "safe",
        text: "Write a default for an absent value with ??, which does not count as a branch.",
      },
      {
        safety: "care",
        text: "Extract the decision into a pure function outside src/repo/ and src/http/, own it with an oracle, and call it from the adapter.",
      },
      {
        safety: "care",
        text: "Split a fat adapter file along its tables or endpoints.",
      },
      {
        safety: "person",
        text: "Ask the owner to change Starship.ioWalls adapters caps, or to record a sunset waiveLint entry while the extraction lands.",
      },
    ],
    example: {
      finding:
        "Adapter packages/market/src/repo/ledger.ts has 22 branch points, over the 12-branch file budget.",
      fixed: "src/ledger-rules.ts#refusalOf decides, an oracle owns it, and the repo calls it",
    },
  },
  "starship/no-test-doubles": {
    id: "starship/no-test-doubles",
    why: "A spy or mock function proves only that the code called what the test expected it to call, which restates the implementation; a fake Layer with real behavior lets the test check outcomes.",
    ways: [
      {
        safety: "care",
        text: "Provide a fake Layer whose service keeps state, and assert on the state or the program's result.",
      },
      {
        safety: "care",
        text: "Pass a plain function that records its input into an array the test reads.",
      },
    ],
    example: {
      finding: "expect(send).toHaveBeenCalledWith(order)",
      fixed: "expect(yield* Outbox.sent).toEqual([order])",
    },
  },
  "starship/no-snapshot-tests": {
    id: "starship/no-snapshot-tests",
    why: "A snapshot records whatever the code produced and asserts it never changes, so it checks no rule and is accepted blindly on every update.",
    ways: [
      {
        safety: "care",
        text: "Assert the specific fields or properties the behavior promises.",
      },
      {
        safety: "care",
        text: "State the rule as an oracle law over generated inputs.",
      },
    ],
    example: {
      finding: "expect(render(order)).toMatchSnapshot()",
      fixed: "expect(summaryOf(order).total).toBe(1200)",
    },
  },
  "starship/no-dom-render-tests": {
    id: "starship/no-dom-render-tests",
    why: "Rendering markup in a test checks the view's text, not its decisions; the decisions belong in a pure view-model an oracle owns, and real browsers belong in E2E tests.",
    ways: [
      {
        safety: "care",
        text: "Extract the decision the component makes into a pure view-model function and own it with an oracle.",
      },
      {
        safety: "care",
        text: "Cover the rendered page in an E2E test that drives a real browser.",
      },
    ],
    example: {
      finding: 'import { renderToStaticMarkup } from "react-dom/server"',
      fixed: "src/features/cards/card-view.ts#spendActionsOf decides, and an oracle owns it",
    },
  },
  "starship/contract-boundary": {
    id: "starship/contract-boundary",
    why: "A contract test exists to check our code against a real boundary; one that touches no database, HTTP, file system, process, or declared boundary module is an oracle in disguise.",
    ways: [
      {
        safety: "safe",
        text: "Rename the file to <name>.oracle.test.<ext> and state its rules as oracle laws.",
      },
      {
        safety: "care",
        text: "Exercise the real boundary directly, or through a *.testkit.* module that opens it.",
      },
      {
        safety: "person",
        text: "Ask the owner to list the harness module in Starship.oracle contractBoundaries.",
      },
    ],
    example: {
      finding: "src/repo/orders.contract.test.ts imports only the pure pricing module",
      fixed: "src/repo/orders.contract.test.ts opens a test database through the Postgres harness",
    },
  },
  "starship/no-test-imports": {
    id: "starship/no-test-imports",
    why: "Production code ships to users; a test file or testkit it imports drags test runners, fixtures, and fakes into the build.",
    ways: [
      {
        safety: "care",
        text: "Move the shared value into a production module and import it from both sides.",
      },
      {
        safety: "care",
        text: "Pass the fake in through a Layer at the test's composition root.",
      },
    ],
    example: {
      finding: 'src/orders.ts imports "./orders.testkit.ts"',
      fixed: "src/orders.testkit.ts imports src/orders.ts, never the reverse",
    },
  },
  "starship/e2e-no-retries": {
    id: "starship/e2e-no-retries",
    why: "A retry turns a flaky E2E test green and hides the fault; E2E tests run once and a failure is a fault to fix.",
    ways: [
      { safety: "safe", text: "Set retries to 0." },
      {
        safety: "care",
        text: "Replace the race the retry hides with a wait for the condition, such as expect.poll or locator.waitFor().",
      },
    ],
    example: {
      finding: "test.describe.configure({ retries: 2 })",
      fixed: "test.describe.configure({ retries: 0 })",
    },
  },
  "starship/e2e-no-blind-sleeps": {
    id: "starship/e2e-no-blind-sleeps",
    why: "A fixed sleep is too short on a slow run and wasted time on a fast one; an E2E test waits for the condition it needs.",
    ways: [
      {
        safety: "care",
        text: "Wait for the condition with expect.poll, toPass({ timeout }), or locator.waitFor().",
      },
      {
        safety: "care",
        text: "Bound a real wait with AbortSignal.timeout on the request that needs it.",
      },
    ],
    example: {
      finding: "await page.waitForTimeout(2000)",
      fixed: 'await expect(page.getByText("Paid")).toBeVisible()',
    },
  },
  "starship/e2e-no-internal-imports": {
    id: "starship/e2e-no-internal-imports",
    why: "E2E tests drive the deployed system from outside; importing domain, vendor, or app code, or the database outside its seeding exceptions, couples them to internals and lets them skip the path a user takes.",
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
} satisfies { readonly [id: string]: RuleMeta };

export type LintRuleId = keyof typeof LINT_RULE_META;

export const PRESET_RULE_META = {
  "typescript/consistent-type-definitions": {
    id: "typescript/consistent-type-definitions",
    why: "Starship standardizes on `type` over `interface`: a type alias cannot merge declarations or be reopened from another file, it composes unions, intersections, and mapped types with one syntax, and it matches the types Effect Schema derives (`typeof X.Type`), so every shape reads the same way.",
    ways: [
      {
        safety: "safe",
        text: "Rewrite `interface X { ... }` as `type X = { ... }`, and `interface X extends A, B { ... }` as `type X = A & B & { ... }`.",
      },
      {
        safety: "safe",
        text: "Derive the type from its schema with `type X = typeof X.Type` when an Effect Schema already describes the shape.",
      },
      {
        safety: "care",
        text: "Replace declaration merging or module augmentation with an explicit intersection type, and keep `interface` only where a library requires augmentation.",
      },
    ],
    example: {
      finding: "interface Order { readonly id: string }",
      fixed: "type Order = { readonly id: string }",
    },
  },
} satisfies { readonly [id: string]: RuleMeta };
