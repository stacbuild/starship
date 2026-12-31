import type { FixWay, RuleMeta } from "../core/index.ts";
import { CONTRACT_LINT_RULE_META } from "./contract-meta.ts";
import { DATABASE_LINT_RULE_META } from "./database-meta.ts";
import { E2E_LINT_RULE_META } from "./e2e-meta.ts";
import { PAGE_SCRIPT_RULE_META } from "./rules/page-scripts.ts";
import { SHELL_LINT_RULE_META } from "./shell-meta.ts";
import { VITEST_LINT_RULE_META } from "./vitest-meta.ts";

export const MOVE_TO_UI: FixWay = {
  safety: "care",
  text: "Move native modules and browser state into the ui workspace of the app that has them, and pass their values or an interface into the shared function.",
};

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
      {
        safety: "care",
        text: "Take it.effect from @stacbuild/starship/testing, or from the repository's Bun test helper.",
      },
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
        text: "Route the fact to its home: domain rules to oracle files, architecture to CONTEXT-MAP.md or docs/, workarounds to sunsets.yaml, friction to papercuts.yaml, quirks to test assertions, history to git.",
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
    why: "UI and HTTP server frameworks (React, TanStack, Vue, Hono, Express, Fastify, Inngest, and others) belong to service and ui packages, so every config bans them in domain, vendor, platform, and shared packages, where they would couple rules to a transport or a renderer. Starship.externalImports() adds the host's own bans.",
    ways: [
      {
        safety: "care",
        text: "Move the code that needs the package into a service or ui package.",
      },
      { safety: "care", text: "Declare a port in this package and let the service implement it." },
      {
        safety: "person",
        text: "Ask the owner to except a package from the framework ban with Starship.externalImports([], { allowFrameworks: [{ packages, from, why }] }).",
      },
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
  "starship/consistent-type-definitions": {
    id: "starship/consistent-type-definitions",
    why: "Starship standardizes on `type` over `interface`: a type alias cannot merge declarations or be reopened from another file, it composes unions, intersections, and mapped types with one syntax, and it matches the types Effect Schema derives (`typeof X.Type`), so every shape reads the same way. An interface inside `declare global` or `declare module` passes, since TypeScript merges only interfaces there.",
    ways: [
      {
        safety: "safe",
        text: "Rewrite `interface X { ... }` as `type X = { ... }`, and `interface X extends A, B { ... }` as `type X = A & B & { ... }`; `starship lint --fix` does both.",
      },
      {
        safety: "safe",
        text: "Derive the type from its schema with `type X = typeof X.Type` when an Effect Schema already describes the shape.",
      },
      {
        safety: "care",
        text: "Move an interface that augments a global or a library type into a `declare global` or `declare module` block.",
      },
    ],
    example: {
      finding: "interface Order { readonly id: string }",
      fixed: "type Order = { readonly id: string }",
    },
  },
  ...SHELL_LINT_RULE_META,
  "starship/io-imports": {
    id: "starship/io-imports",
    why: "I/O stays in adapters so every other file is pure and an oracle can own it: in domain and vendor packages only src/repo/ opens the database and only src/http/ speaks HTTP, and so does src/drivers/ of a vendor package that declares vendor: { drivers: true }, src/parsers/ of a vendor package that declares vendor: { parsers: true } reaches no file system, network, process, or runtime module either, and a shared package reaches no I/O at all: no database, HTTP, or runtime module, no React Native or Expo module, and no browser state such as document or localStorage, so web and mobile apps can both import it. Type-only imports carry no I/O and pass.",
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
      MOVE_TO_UI,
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
  ...DATABASE_LINT_RULE_META,
  "starship/runtime-targets": {
    id: "starship/runtime-targets",
    why: "A shared package compiles against one set of type libraries and runs on several engines, so a missing API passes every type check and throws on the device. The targets of a workspace in starship.config.ts name its runtimes, and its code may use only what all of them provide. hermes means Hermes with the globals React Native adds.",
    ways: [
      {
        safety: "care",
        text: "Take the capability as a parameter or an interface, and let the ui or service workspace of each app pass its own implementation.",
      },
      {
        safety: "care",
        text: "Import a portable implementation as a value, such as Segmenter from @formatjs/intl-segmenter, instead of using the global. A polyfill that patches the global still fails this rule.",
      },
      {
        safety: "care",
        text: "Replace the API with one every target provides, such as DateTime from effect instead of Temporal.",
      },
      {
        safety: "person",
        text: "Ask the owner to remove a runtime the package never runs on from its targets, or to record a sunset waiveLint entry while the move lands.",
      },
    ],
    example: {
      finding: 'new Intl.Segmenter() in @acme/model, which declares targets: ["browser", "hermes"]',
      fixed:
        "export const clip = (segment: (text: string) => Iterable<string>, text: string) => ..., and each app passes its own segment",
    },
  },
  "starship/adapter-imports": {
    id: "starship/adapter-imports",
    why: "Core code that imports an adapter loads its SQL or HTTP client everywhere, oracles included, so the only way to run the rules is against a real database, and importing the package's own src/index.ts or src/live.ts loads the adapters behind it the same way; an abstract port lets an oracle provide an in-memory Layer instead. A type-only import, `import type` or `typeof import(...)`, still lets the adapter decide the shape the core depends on, so it fails too.",
    ways: [
      {
        safety: "care",
        text: "Move a type the core shares with the adapter, such as the port's shape or a row, into a core module, and import it from both sides.",
      },
      {
        safety: "care",
        text: "Declare the port in the core with `class Orders extends Context.Service<Orders, Shape>()(id) {}` and no static layer, export the live Layer from src/repo/ or src/http/, and wire that Layer in src/live.ts or re-export it from src/index.ts.",
      },
      {
        safety: "care",
        text: "Import a sibling core module directly instead of the package's own src/index.ts or src/live.ts, which loads every adapter behind it.",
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
        "src/orders.ts declares the Orders port, src/repo/orders.ts exports ordersLive, src/live.ts composes it into OrdersLive, and src/index.ts re-exports Orders and OrdersLive",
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
      {
        safety: "care",
        text: "When the file calls a third-party SDK, move the SDK client into a `vendor` package, or list the SDK in `Starship.ioWalls({ httpPackages: [...] })` so src/http/ may wrap it.",
      },
    ],
    example: {
      finding: "packages/tickets/src/http/parse.ts sits in src/http/ but reaches no HTTP module",
      fixed: "packages/tickets/src/parse.ts holds the parser, and an oracle owns it",
    },
  },
  "starship/driver-io": {
    id: "starship/driver-io",
    why: "A vendor package that declares vendor: { drivers: true } takes src/drivers/** out of strict oracle ownership because a driver steers a browser or a web protocol; a file there that reaches neither, itself or through src/drivers/** and src/http/**, is a parser or a rule hiding from its checks.",
    ways: [
      {
        safety: "care",
        text: "Move a pure parser to src/parsers/** under vendor: { parsers: true }, where contract tests run it on saved fixtures, and other pure logic into the package's core, where an oracle owns it.",
      },
      {
        safety: "care",
        text: "Merge the file into the driver that does the I/O it supports.",
      },
      {
        safety: "person",
        text: "When the file calls a third-party SDK over HTTP, or takes an HTTP or browser port as an argument, ask the owner to list the SDK or the port's module, such as @acme/browser/driver/read, in Starship.ioWalls httpPackages. A type-only import of a listed module counts here.",
      },
    ],
    example: {
      finding: "packages/sellers/src/drivers/price.ts only formats a price",
      fixed:
        "packages/sellers/src/price.ts formats the price and has an oracle, and src/drivers/checkout.ts imports it and drives a Playwright Page",
    },
  },
  "starship/page-script-isolation": PAGE_SCRIPT_RULE_META,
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
  ...CONTRACT_LINT_RULE_META,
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
    why: "An oracle runs its code thousands of times, once for each generated history and mutant; with a database behind it, that takes minutes and gigabytes, and the verdict depends on the engine as well as on the code. Adapters under src/repo/** and src/http/**, and src/parsers/** or src/drivers/** of a vendor package that declares vendor: { parsers: true } or vendor: { drivers: true }, are checked by contract tests, so no oracle owns them.",
    ways: [
      {
        safety: "care",
        text: "Have the code require an Effect service, and provide a fake Layer that keeps its state in memory.",
      },
      {
        safety: "care",
        text: "Move the decision out of src/repo/, src/http/, or src/drivers/ into a pure function, and let the oracle own that.",
      },
      {
        safety: "care",
        text: "Remove the src/parsers/** entry from `owns`, and check that parser on saved fixtures in a *.contract.test.* file under src/parsers/**. A rule that every seller has to keep belongs in a module outside src/parsers/**, such as src/_shared/**, and an oracle owns it there.",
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
  ...VITEST_LINT_RULE_META,
} satisfies { readonly [id: string]: RuleMeta };

export type LintRuleId = keyof typeof LINT_RULE_META;
