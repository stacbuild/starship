import type { RuleMeta } from "../core/index.ts";
import { E2E_LINT_RULE_META } from "./e2e-meta.ts";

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
    why: "Tests that wait for real time (including live-clock Effect.sleep or Effect.delay outside TestClock) are slow and flaky; TestClock makes time deterministic.",
    ways: [
      {
        safety: "safe",
        text: "Run Effect sleeps under it.effect or TestClock.layer() and advance TestClock instead of waiting on the live clock.",
      },
      { safety: "care", text: "Use the repository's Bun test helper instead of @effect/vitest." },
    ],
    example: {
      finding: 'await Effect.runPromise(Effect.sleep("1 second"))',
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
    why: "Some external packages belong to one layer, such as HTTP frameworks in services; the host bans them where they would couple a package to a transport.",
    ways: [
      {
        safety: "care",
        text: "Move the code that needs the package into a service or ui package.",
      },
      { safety: "care", text: "Declare a port in this package and let the service implement it." },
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
      {
        safety: "person",
        text: "Ask the owner to add a narrow file path to ambientEnv allowPaths (for a standalone script), or add a host package to allow.",
      },
    ],
    example: {
      finding: "process.env.API_KEY in @acme/orders",
      fixed: 'yield* Config.redacted("API_KEY") in the service that provides the layer',
    },
  },
  "starship/no-junk-drawer-files": {
    id: "starship/no-junk-drawer-files",
    why: "A module named types, helpers, utils, common, misc, shared, or stuff, or a numbered part split, says nothing about what it owns, so unrelated code collects in it and every reader has to open it to find out.",
    ways: [
      {
        safety: "care",
        text: "Move each export to a module named after the concept it owns, such as invoice.ts, refund-policy.ts, or http-client.ts, keep each type beside the code that produces it, and delete the grab bag.",
      },
      {
        safety: "person",
        text: "Ask the owner to record a sunset waiveLint entry while the exports move.",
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
        safety: "care",
        text: "In domain or vendor packages, move I/O out of the file: database queries to src/repo/, HTTP calls to src/http/, and each Context.Service into its own file, so pure logic sits where an oracle can own it.",
      },
      {
        safety: "care",
        text: "In service workspaces, split runtime wiring, ports, and route or job handlers into focused modules; in ui workspaces, split components or hooks and extract pure logic into shared.",
      },
      {
        safety: "care",
        text: "Split the remaining module along its domain nouns, one concept and one HttpApiGroup per file, named after what it owns, never types.ts, helpers.ts, utils.ts, or a -part2 file.",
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
    why: "Service and ui code is a shell: it calls ports, decodes results, and hands values to pure functions. No oracle owns it, so a decision there goes unchecked. Starship.thinShell() caps each function's cognitive complexity, 6 in service and 8 in ui workspaces by default: if, switch, loops, catch, and ?: add 1 plus their nesting depth, while else, else if, each change of && or || operator, and labeled jumps add 1. Nested functions score on their own, and a file's code outside functions scores as one unit.",
    ways: [
      {
        safety: "care",
        text: "Extract the decision into a pure function in a domain, vendor, platform, or shared package, own it with an oracle, and have the shell call it and run the I/O it returns.",
      },
      {
        safety: "care",
        text: "In .tsx ui components, split conditional JSX sections into focused subcomponents and extract pure view-model rules into a shared package.",
      },
      {
        safety: "care",
        text: "Flatten the nesting that is left: return early, and map over data instead of branching inside loops.",
      },
      {
        safety: "person",
        text: "Ask the owner to change the cap or add a path budget in Starship.thinShell(), or to record a sunset waiveLint entry while the extraction lands.",
      },
    ],
    example: {
      finding:
        "`syncPlacement` in apps/worker/src/placement.ts has cognitive complexity 9, over its thin-shell service cap of 6. Increments: line 12 (for...of +1), 13 (if +2), 14 (if +3), 15 (switch +3).",
      fixed:
        "packages/market/src/placement-rules.ts#placementDecision decides, an oracle owns it, and syncPlacement calls it and runs the I/O it names.",
    },
  },
  "starship/no-pure-modules-in-shell": {
    id: "starship/no-pure-modules-in-shell",
    why: "Service and ui workspaces hold no oracle tests, so a pure module there is a set of rules nothing checks, however small. Starship.thinShell() rejects a non-JSX file of a service or ui workspace that exports functions while neither it nor a relative module it imports reaches I/O, an Effect service, a platform package, a browser adapter library, a runtime global, or UI. Async code and a module that composes two or more domain or vendor packages count as shell code.",
    ways: [
      {
        safety: "care",
        text: "Move the pure functions (such as rules, view models, or local-first { sql, params } query plans) into a domain, vendor, or shared package, where strict oracle ownership covers them automatically.",
      },
      {
        safety: "care",
        text: "Fold a helper only one handler uses into that handler's file when it is wiring, not a rule.",
      },
      {
        safety: "person",
        text: "Ask the owner to add a browser adapter package to Starship.thinShell({ browserPackages }), or record a sunset waiveLint entry while the move lands.",
      },
    ],
    example: {
      finding:
        "apps/worker/src/jobs-policy.ts is a pure module in @acme/worker (service): it exports `retryDelay` and reaches no I/O, Effect service, platform package, runtime global, or UI, so no oracle can own it here.",
      fixed:
        "packages/jobs/src/retry-policy.ts exports retryDelay, an oracle owns it, and apps/worker imports it from @acme/jobs",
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
        text: "Move I/O out of a shared package into the platform, domain, or vendor package that owns it, or return pure { sql, params } query plans from shared for a thin worker executor.",
      },
      {
        safety: "person",
        text: "Ask the owner for a sunset waiveLint entry while the move lands.",
      },
    ],
    example: {
      finding: 'packages/accounts/src/accounts.ts imports DbClient from "@acme/db"',
      fixed:
        "packages/accounts/src/repo/accounts.ts owns the DbClient queries and exports the live Layer of the port that src/accounts.ts declares",
    },
  },
  "starship/adapter-imports": {
    id: "starship/adapter-imports",
    why: "Core code that imports an adapter loads its SQL or HTTP client everywhere, oracles included, so the only way to run the rules is against a real database; an abstract port lets an oracle provide an in-memory Layer instead.",
    ways: [
      {
        safety: "safe",
        text: "Change an import used only for types to `import type`.",
      },
      {
        safety: "care",
        text: "Declare the port in the core with `class Orders extends Context.Service<Orders, Shape>()(id) {}` and no static layer, export the live Layer from src/repo/ or src/http/, and re-export that Layer from src/index.ts.",
      },
      {
        safety: "care",
        text: "Move a constant or a pure function the core needs out of the adapter, and import it from both sides.",
      },
      {
        safety: "person",
        text: "Ask the owner for a sunset waiveLint entry while the ports move.",
      },
    ],
    example: {
      finding: 'packages/orders/src/checkout.ts imports "./repo/orders.ts"',
      fixed:
        "src/orders.ts declares the Orders port, src/repo/orders.ts exports ordersLive, and src/index.ts re-exports both",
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
    why: "A contract test exists to check our code against a real boundary; in a domain, vendor, shared, service, or ui workspace, one that touches no database, HTTP, file system, process, or declared boundary module is an oracle in disguise. Platform and tooling workspaces are exempt, since their boundary is an SDK, a host runtime, or the toolchain.",
    ways: [
      {
        safety: "safe",
        text: "In a domain, vendor, or shared workspace, rename the file to <name>.oracle.test.<ext> and state its rules as oracle laws.",
      },
      {
        safety: "care",
        text: "In a service or ui workspace, move the pure logic the test checks into a domain, vendor, platform, or shared package that holds its oracle.",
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
  "starship/oracle-purity": {
    id: "starship/oracle-purity",
    why: "An oracle runs its code thousands of times, once for each generated history and mutant; with a database behind it, that takes minutes and gigabytes, and the verdict depends on the engine as well as on the code.",
    ways: [
      {
        safety: "care",
        text: "Have the code require an Effect service, and provide a fake Layer that keeps its state in memory.",
      },
      {
        safety: "care",
        text: "Move the decision out of src/repo/ or src/http/ into a pure function, and let the oracle own that.",
      },
      {
        safety: "care",
        text: "Check SQL, triggers, and row security in a *.contract.test.* file against a real database.",
      },
      {
        safety: "person",
        text: "Ask the owner to list a package whose product is a client-side SQLite store in Starship.oracle allowEmbeddedSqlite.",
      },
    ],
    example: {
      finding:
        'src/orders.oracle.test.ts reaches a database engine ("@electric-sql/pglite") through packages/db/src/memory.testkit.ts',
      fixed:
        "src/orders.oracle.test.ts provides an in-memory Layer for the Orders port, and src/repo/orders.contract.test.ts opens Postgres",
    },
  },
  ...E2E_LINT_RULE_META,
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
