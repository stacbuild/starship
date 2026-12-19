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
  "starship/no-em-dash": {
    id: "starship/no-em-dash",
    why: "The em-dash is a prose tell; plain punctuation reads the same and stays greppable.",
    ways: [
      { safety: "safe", text: "Use a period, colon, comma, parentheses, or an ASCII hyphen." },
    ],
    example: { finding: '"alpha \u2014 beta"', fixed: '"alpha: beta"' },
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
  "starship/import-zones": {
    id: "starship/import-zones",
    why: "A workspace's zones keep its internal layers apart; the rule applies each zone's allowZones, denyZones, and allowExternal to relative imports inside the workspace.",
    ways: [
      { safety: "safe", text: "Import the value through a zone this zone may use." },
      { safety: "person", text: "Ask the owner to change the zone in starship.config.ts." },
    ],
    example: {
      finding: 'src/components/cart.tsx in zone "components" imports src/server/db.ts',
      fixed: "src/components/cart.tsx receives the data as a prop from its route",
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
