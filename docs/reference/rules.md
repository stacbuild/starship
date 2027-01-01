# Rules reference

Starship ships 137 rules, grouped below by the export that reports them.
`bun run docs:rules` generates this page from each rule's `RuleMeta`, and
`bun run docs:rules:check` fails CI when it drifts. `starship explain <rule-id>`
prints the same text in a terminal, and `starship explain` lists every rule,
including the custom rules a repository declares with `Starship.rules([...])`.

| Module | Rules |
| :--- | ---: |
| `@stacbuild/starship/core` | 26 |
| `@stacbuild/starship/dag` | 5 |
| `@stacbuild/starship/context` | 11 |
| `@stacbuild/starship/deadcode` | 4 |
| `@stacbuild/starship/lint` | 39 |
| `@stacbuild/starship/effect` | 21 |
| `@stacbuild/starship/oracle` | 15 |
| `@stacbuild/starship/cli` | 16 |

## `@stacbuild/starship/core`

### `starship/kind-matrix`

Dependencies point down service -> domain | vendor -> platform -> shared and ui -> ui library -> shared, and only tooling depends on a service or an app ui package, so a change to a lower layer never has to know about the layers above it. A platform package that declares platform: { serviceOnly: true } serves only service packages, ui server paths, tooling, and other serviceOnly platform packages, so retries and error reporting stay out of domain code.

Fixes:

- `[care]` Move the code both packages need into a package of a lower kind.
- `[care]` Invert the dependency: the lower package declares a port and the service wires it.
- `[person]` Ask the owner whether the package has the right kind.

Example:

```text
finding: @acme/model (shared) depends on @acme/db (platform)
fixed:   @acme/db depends on @acme/model, and @acme/model keeps only pure values.
```

### `starship/domain-vendor-isolation`

Domain and vendor packages are independent units: only a service composes them, so each can change, test, and deploy without its siblings.

Fixes:

- `[care]` Declare a port in the calling package and let the service wire the sibling into it.
- `[care]` Move the shared values into a shared package both siblings may use.
- `[person]` Ask the owner to record a sunset waiver while the edge is retired.

Example:

```text
finding: @acme/orders (domain) imports @acme/payments-api (vendor)
fixed:   @acme/orders declares a PaymentsPort, and the service provides a layer built on @acme/payments-api.
```

### `starship/db-owner-required`

Only domain and vendor packages that own a database slice may reach the database package, so every table has one owner.

Fixes:

- `[care]` Declare the package's own slice with db in starship.config.ts.
- `[care]` Call the domain that owns the data instead of the database.

Example:

```text
finding: @acme/catalog (domain, no db) depends on @acme/db
fixed:   "@acme/catalog": { kind: "domain", db: "catalog" } in starship.config.ts
```

### `starship/db-slice-isolation`

A package that owns a database slice reads and writes only its own tables, so a schema change has exactly one owner to review it.

Fixes:

- `[safe]` Import the package's own schema slice or the database package root.
- `[care]` Call the owning domain's public API for data in another slice.

Example:

```text
finding: @acme/orders (db "orders") imports @acme/db/schema/catalog
fixed:   @acme/orders calls @acme/catalog through a port the service wires.
```

### `starship/db-unique-owner`

Each database slice has one owning package, so ownership of every table stays unambiguous.

Fixes:

- `[care]` Give each package its own db slice name.
- `[person]` Ask the owners which package keeps the slice, and merge or split the packages.

Example:

```text
finding: @acme/orders and @acme/billing both declare db "orders"
fixed:   @acme/billing declares db "billing" and owns its own tables.
```

### `starship/db-missing-export`

A declared database slice must exist as a subpath export of the database package, or its owner cannot import its own schema.

Fixes:

- `[safe]` Add the slice's schema subpath to the database package's exports.
- `[care]` Fix the db slice name in starship.config.ts.

Example:

```text
finding: @acme/orders declares db "orders", but @acme/db exports no "./schema/orders"
fixed:   "./schema/orders": "./src/schema/orders.ts" in the exports of @acme/db
```

### `starship/db-runtime-subpath`

Only composition roots, Effect hosts, tooling, and tests open database connections, so domain code stays transport-neutral and testable.

Fixes:

- `[safe]` Depend on the database service and let the service provide its layer.
- `[care]` Move the connection wiring into the service or an Effect host package.

Example:

```text
finding: @acme/orders imports @acme/db/runtime
fixed:   @acme/orders requires the Database service, and the service provides the runtime layer.
```

### `starship/db-no-orm-in-shells`

Services and ui packages are shells; queries live in the domain that owns the data, so a shell never bypasses domain rules.

Fixes:

- `[safe]` Keep ORM imports in test files only.
- `[care]` Move the query into the domain package that owns the table.
- `[care]` For local-first browser storage, return pure { sql, params } query plans from a shared package and run them through a thin worker executor.

Example:

```text
finding: @acme/api imports drizzle-orm
fixed:   @acme/api calls @acme/orders, which runs the query.
```

### `starship/wire-isolation`

A wire package holds the external HTTP, MCP, or event contract that shells expose; packages below service and ui, and non-wire shared packages, stay decoupled from it so domain and model code can change without breaking clients.

Fixes:

- `[safe]` Import the shared value or schema from a non-wire shared model package instead.
- `[care]` Return a plain domain or model value and map it to the wire contract inside the service or ui shell.

Example:

```text
finding: @acme/orders (domain) depends on @acme/wire (wire)
fixed:   @acme/orders imports shared types from @acme/model, and @acme/api maps results to @acme/wire.
```

### `starship/ui-browser-boundary`

Browser modules ship to users, so a ui package's browser files import only shared and ui library packages, and only its server paths import the packages its ui.allowServer lists.

Fixes:

- `[safe]` Import the browser-safe values from a shared package.
- `[care]` Move the import into a file under the package's ui.serverPaths.
- `[person]` Ask the owner to add the package to ui.allowServer.

Example:

```text
finding: apps/web/src/routes/index.tsx imports @acme/db
fixed:   apps/web/src/server/orders.ts imports the domain, and the route calls the server function.
```

### `starship/shared-browser-safe`

Shared packages run in every runtime, including the browser, so they never import Node or Bun runtime modules outside tests.

Fixes:

- `[safe]` Use a web-standard API, or take the value as a parameter.
- `[care]` Move the runtime-specific code into a platform package.

Example:

```text
finding: @acme/model imports "node:crypto"
fixed:   @acme/model uses globalThis.crypto.randomUUID().
```

### `starship/domain-no-fetch`

Domain packages stay transport-neutral; external HTTP belongs in a vendor package behind a service.

Fixes:

- `[care]` Call a vendor package's service instead of fetch.
- `[care]` Move the HTTP call into a new vendor package.

Example:

```text
finding: @acme/orders calls fetch("https://payments.example")
fixed:   @acme/orders requires PaymentsPort, and the service provides it from a vendor package.
```

### `starship/tooling-no-prod-import`

Tooling serves development and operations, so production code never depends on it and it never ships to users.

Fixes:

- `[safe]` Move the dependency to devDependencies and use it only from tests.
- `[care]` Move the code production needs out of the tooling package.

Example:

```text
finding: @acme/orders depends on @acme/test-kit in dependencies
fixed:   @acme/orders lists @acme/test-kit in devDependencies and imports it only from tests.
```

### `starship/import-zone`

Zones keep a package's internal layers apart, so a component never reaches into code its zone must not know about.

Fixes:

- `[care]` Move the shared code into a zone both sides may import.
- `[care]` Pass the value in from the caller, as a parameter, a prop, or a Layer, instead of importing it.
- `[person]` Ask the owner to change the zone's allowZones or denyZones.

Example:

```text
finding: src/components/cart.tsx in zone "components" imports src/server/db.ts
fixed:   src/components/cart.tsx receives the data as a prop from its route.
```

### `starship/allowed-paths`

A workspace that declares allowedPaths keeps each linted file under one of them, so new code lands only in the layers its layout names; test files follow the code they test and are exempt.

Fixes:

- `[care]` Move the file under the allowed path of the layer it belongs to, and split it first when it holds code for more than one layer.
- `[person]` Ask the owner to list the path, such as a root config file, in allowedPaths.

Example:

```text
finding: src/util.ts is outside the allowedPaths of @acme/api: src/index.ts, src/handlers/**
fixed:   the helper moves to src/handlers/util.ts
```

### `starship/undeclared-workspace`

Every workspace has a declared kind, so the architecture checks never skip a package.

Fixes:

- `[safe]` Add the package under packages in starship.config.ts.
- `[safe]` Add a glob under globs that matches its directory.

Example:

```text
finding: packages/search (@acme/search) matches no packages or globs entry
fixed:   "@acme/search": { kind: "domain" } in starship.config.ts
```

### `starship/stale-workspace`

Configuration names only packages that exist, so a rename or deletion never leaves a silent, dead rule.

Fixes:

- `[safe]` Remove the entry, or rename it to the package's current name.

Example:

```text
finding: packages declares "@acme/legacy", but no workspace has that name
fixed:   the "@acme/legacy" entry is removed from starship.config.ts
```

### `starship/unused-glob`

Every glob matches at least one workspace directory, so a moved directory never leaves a silent, dead rule.

Fixes:

- `[safe]` Remove the glob, or point it at the directory that moved.

Example:

```text
finding: glob "libs/*" matches no workspace directory
fixed:   the glob is "packages/*", where the workspaces now live
```

### `starship/ambiguous-glob`

A workspace's kind comes from one declaration, so two matching globs never disagree about it.

Fixes:

- `[safe]` Declare the package under packages, which wins over globs.
- `[care]` Narrow the globs so only one matches the directory.

Example:

```text
finding: tooling/ci matches globs "tooling/*" and "tooling/**"
fixed:   only "tooling/**" remains in globs
```

### `starship/features-from`

featuresFrom lets the laws of one workspace use the features of another workspace's GLOSSARY.md. It names a declared workspace that lists its own features, so every law reaches its feature list in one step.

Fixes:

- `[safe]` Name the workspace whose GLOSSARY.md holds the features, and never one that has featuresFrom itself.
- `[safe]` Remove featuresFrom when the workspace lists features in its own GLOSSARY.md.

Example:

```text
finding: @acme/ids has featuresFrom @acme/model, which has featuresFrom @acme/accounts
fixed:   "@acme/ids": { kind: "shared", featuresFrom: "@acme/accounts" } in starship.config.ts
```

### `starship/cycle`

Production dependencies form a DAG, so every package can build, test, and change without its dependents.

Fixes:

- `[care]` Move the code both packages need into a package of a lower kind.
- `[person]` Ask the owners which edge to remove.

Example:

```text
finding: production dependency cycle: @acme/a -> @acme/b -> @acme/a
fixed:   @acme/a and @acme/b both depend on @acme/common.
```

### `starship/shadowed-zone`

A file belongs to the first zone in declaration order that holds it, so a zone path an earlier zone already holds never applies and its import rules silently do nothing.

Fixes:

- `[safe]` Move the more specific zone above the broader one.
- `[care]` Merge the two zones into one zone with both paths.

Example:

```text
finding: "@acme/app": zone "device" path "src/web/device" is never reached: zone "web" path "src/web" comes first
fixed:   zone "device" is declared before zone "web" in starship.config.ts
```

### `starship/tsconfig-missing`

Every workspace that holds TypeScript files has its own tsconfig.json, so those files typecheck under the strict floor instead of an editor's defaults.

Fixes:

- `[safe]` Add a tsconfig.json that extends @stacbuild/starship/tsconfig.json and lists the package's runtime types (for example "types": \["bun"\]).
- `[care]` Extend the repository's shared base tsconfig if it keeps the floor.

Example:

```text
finding: @acme/search holds TypeScript files but has no packages/search/tsconfig.json
fixed:   packages/search/tsconfig.json extends "@stacbuild/starship/tsconfig.json"
```

### `starship/tsconfig-unresolved`

A tsconfig whose extends chain cannot be read gives TypeScript options nobody can check, so the floor cannot vouch for it.

Fixes:

- `[safe]` Fix the extends path, or install the package it names.
- `[care]` Break the extends cycle so each file extends a base, never itself.

Example:

```text
finding: apps/web/tsconfig.json extends "@acme/tsconfig/base.json", which does not resolve
fixed:   @acme/tsconfig is a devDependency of apps/web, so the extends target resolves
```

### `starship/tsconfig-floor`

Strict type checking is the floor every workspace builds on, so a weakened flag lets unsound code typecheck where the rest of the repository rejects it.

Fixes:

- `[safe]` Remove the override, or set the flag to true.
- `[care]` Fix the type errors the flag reports once it is on.
- `[person]` Ask the owner to list the flag in Starship.tsconfig({ relax }) with a sunset.

Example:

```text
finding: packages/legacy/tsconfig.json: noUncheckedIndexedAccess resolves to false, set in packages/legacy/tsconfig.json
fixed:   the override is gone, so the flag resolves to true from @stacbuild/starship/tsconfig.json
```

### `starship/tsconfig-effect-plugin`

With Starship.effect(), every tsconfig runs @effect/language-service with all required rules at error severity and exit-code flags enabled, so Effect diagnostics gate the build.

Fixes:

- `[safe]` Extend @stacbuild/starship/effect/tsconfig.json (or @stacbuild/starship/effect/tsconfig.hybrid.json for ui and tooling packages).
- `[care]` Remove any plugin flags, diagnosticSeverity entries, or overrides that disable diagnostics or weaken required rules below error. An override whose include globs all end in a test or testkit suffix, such as \*\*/\*.test.ts, may still turn off strictEffectProvide and asyncFunction.

Example:

```text
finding: apps/api/tsconfig.json: plugins is unset: @effect/language-service no @effect/language-service plugin is configured
fixed:   apps/api/tsconfig.json extends "@stacbuild/starship/effect/tsconfig.json"
```

## `@stacbuild/starship/dag`

### `starship/config`

starship.config.ts is the one place that declares every workspace's kind, so every check reads the same architecture.

Fixes:

- `[safe]` Fix the error the message names in starship.config.ts.
- `[care]` Create starship.config.ts at the repository root with Starship.define and Starship.core() or Starship.boundaries().

Example:

```text
finding: starship.config.ts is invalid: packs must include Starship.core() (every layer) or Starship.boundaries() (Layer 1)
fixed:   packs: [Starship.core(), ...] in starship.config.ts
```

### `starship/workspace-manifest`

Every workspace package.json is a readable JSON object with a unique name and no kind of its own, so discovery sees each package once.

Fixes:

- `[safe]` Fix the package.json field the message names.
- `[safe]` Delete a leftover "starship" block; starship.config.ts declares the kind.

Example:

```text
finding: packages/orders/package.json declares a "starship" block
fixed:   the block is gone, and "@acme/orders": { kind: "domain" } sits in starship.config.ts
```

### `starship/duplicate-name`

Package names identify workspaces in dependencies and in starship.config.ts, so two workspaces never share one.

Fixes:

- `[safe]` Rename one of the packages and update its dependents.

Example:

```text
finding: package name "@acme/orders" is also declared by legacy/orders/package.json
fixed:   legacy/orders is named @acme/legacy-orders
```

### `starship/unknown-dependency`

A workspace: dependency names a package in this repository, so a typo never resolves to nothing.

Fixes:

- `[safe]` Fix the dependency's package name.
- `[care]` Add the missing workspace to the root package.json workspaces.

Example:

```text
finding: dependencies names "@acme/ordrs" with "workspace:*", but no workspace has that name
fixed:   "@acme/orders": "workspace:*"
```

### `starship/ui-server-paths`

Each ui.serverPaths entry matches a server-only file in the ui package, so the browser boundary never exempts a path that does not exist.

Fixes:

- `[safe]` Point the entry at the package's server files, or remove it.
- `[care]` Move the package's server modules under one declared path.

Example:

```text
finding: ui.serverPaths entry "src/server" matches no file in apps/web
fixed:   serverPaths: ["src/server.ts"]
```

## `@stacbuild/starship/context`

### `starship/context`

Agents read AGENTS.md, CONTEXT-MAP.md, and the glossaries before they read code. Each domain package and each vendor package that owns a db slice therefore keeps a GLOSSARY.md of its nouns and a row in CONTEXT-MAP.md, and the context files stay short, filled in, and free of broken links.

Fixes:

- `[safe]` Run `bunx starship init` to write the starter files that are missing, then replace their placeholders. Fix or remove each broken link.
- `[care]` Write the package's GLOSSARY.md from the nouns its schemas and API types already use, and add a row with the package's directory or name to CONTEXT-MAP.md.
- `[person]` Ask the owner for a sunsets.yaml entry while legacy packages get their docs one by one: add waiveLint: \[{ rule: starship/context, path: contexts/legacy-orders }\]. It waives only the missing GLOSSARY.md and the missing CONTEXT-MAP.md row of the packages its path matches, never the root files, broken links, or line caps, and it stops when the entry expires.

Example:

```text
finding: domain workspace `packages/orders` is missing from CONTEXT-MAP.md
fixed:   CONTEXT-MAP.md has a row for packages/orders, and packages/orders/GLOSSARY.md defines Refund
```

### `starship/allowed-markdown`

Markdown lives only where Starship checks it: the root context files, docs/, .github/, skills/, templates/, the agent skill directories, and the GLOSSARY.md of a domain or stateful vendor package, of a package that holds oracle files, or of a package that featuresFrom names. A README.md, CONTEXT.md, SPEC.md, or RULES.md anywhere else restates rules that the oracle laws already hold, and no check keeps the two in step.

Fixes:

- `[safe]` Delete the file when the code, its oracle laws, and the glossaries already say what it says.
- `[care]` Route each fact to its home, then delete the file: domain nouns to GLOSSARY.md, behavioral rules to \*.oracle.test.ts files (recorded in oracles.lock), and architecture to CONTEXT-MAP.md or docs/.
- `[person]` Ask the owner to list the path in Starship.context({ allowMarkdown }) when a tool needs the file there, or for a sunset waiveLint entry while its content moves.

Example:

```text
finding: packages/orders/README.md is not one of the Markdown files Starship allows
fixed:   packages/orders/README.md is deleted; packages/orders/GLOSSARY.md defines Refund, and refund.oracle.test.ts states when one is allowed
```

### `starship/glossary-redefinition`

The root GLOSSARY.md defines each shared term once. A package GLOSSARY.md that defines the same term again gives one word two meanings, and a reader of either file never learns about the other.

Fixes:

- `[safe]` Delete the package entry and use the term as the root GLOSSARY.md defines it. An entry that only points there, such as `See the root GLOSSARY.md`, passes.
- `[care]` Rename the package entry, and its uses in the code, when the package means a different concept.
- `[person]` Ask the owner to change the root definition when the package entry is the right one.

Example:

```text
finding: packages/orders/GLOSSARY.md redefines "Account", which the root GLOSSARY.md already defines
fixed:   packages/orders/GLOSSARY.md defines Billing Account, and Account keeps its root meaning
```

### `starship/no-em-dash`

The em-dash is a prose tell; plain punctuation reads the same and stays greppable. The prose check reads every text file git lists, so code, styles, SQL, and scripts follow the same rule as docs.

Fixes:

- `[safe]` Use a period, colon, comma, parentheses, or an ASCII hyphen.
- `[care]` Write a data literal that must render the character as the escape `"\u2014"` or the HTML entity `&mdash;`.
- `[person]` List a whole content tree such as `changes/**` in `Starship.prose({ exclude })` once its owner confirms the tree holds data rather than prose.

Example:

```text
finding: "alpha \u2014 beta"
fixed:   "alpha: beta"
```

### `starship/chat-residue`

Chatbot openers and sign-offs carry no technical fact and mark a committed doc as pasted from an assistant.

Fixes:

- `[safe]` Delete the conversational filler and keep only technical facts.

Example:

```text
finding: Great question! The worker retries twice.
fixed:   The worker retries twice.
```

### `starship/placeholder-residue`

A placeholder ships an unfinished doc as if it were finished.

Fixes:

- `[safe]` Delete the placeholder when the section reads complete without it.
- `[care]` Replace the placeholder with the content it stands in for.

Example:

```text
finding: [TODO: describe retries]
fixed:   The worker retries a failed job twice.
```

### `starship/negative-parallelism`

A contrast with a claim nobody made spends a sentence on rhetoric; the direct statement carries the same fact.

Fixes:

- `[safe]` State the direct positive fact once instead of staging a contrast.

Example:

```text
finding: This design is not just fast for reads but reliable under load.
fixed:   Reads return in 5 ms, and the queue retries failed writes.
```

### `starship/copula-inflation`

Phrases like `serves as` and `plays a key role` dress up a plain is or has and hide what the code does.

Fixes:

- `[safe]` Use a plain verb such as `is`, `has`, `runs`, or `acts`.

Example:

```text
finding: The adapter serves as the sole client.
fixed:   The adapter is the only client.
```

### `starship/trailing-analysis`

A trailing clause like `, ensuring consistency` asserts a benefit without showing how the code earns it.

Fixes:

- `[safe]` Drop the commentary tail.
- `[care]` Split the claim into a concrete second sentence that names the mechanism.

Example:

```text
finding: The worker retries failed jobs, ensuring eventual consistency.
fixed:   The worker retries a failed job until it succeeds or lands in the dead-letter queue.
```

### `starship/throat-clearing`

Transition openers such as `Moreover` delay the point and add no fact.

Fixes:

- `[safe]` Delete the transition phrase and lead with the concrete point.

Example:

```text
finding: Moreover, the cache expires hourly.
fixed:   The cache expires hourly.
```

### `starship/ai-hype-vocab`

Hype words such as `seamless` and `cutting-edge` claim quality without naming a behavior a reader can check.

Fixes:

- `[safe]` Delete the hype word when the sentence still reads without it.
- `[care]` Replace it with plain concrete words naming what the code actually does.

Example:

```text
finding: A seamless Stripe integration.
fixed:   Checkout creates a Stripe session and stores its id on the order.
```

## `@stacbuild/starship/deadcode`

### `starship/dead-file`

Every source file in a workspace is reachable from an entry (a package export, a bin, a script, a config, a test, or a file a tool loads by path), so code nothing runs never ships, rots, or misleads a reader.

Fixes:

- `[safe]` Delete the file.
- `[care]` If a tool loads the file by a path Starship cannot see, add that path to Starship.deadCode({ entry }).
- `[person]` Ask the owner for a sunset waiveLint entry while the file waits for its first caller.

Example:

```text
finding: packages/orders/src/legacy.ts is reachable from no entry
fixed:   packages/orders/src/legacy.ts is deleted
```

### `starship/misnamed-test-file`

Do not delete this file: it is a test. No entry reaches it because its name lacks a canonical test suffix, so Starship's test rules skip it. A file counts as a misnamed test when it is named \*.e2e.\*, \*.e2e-spec.\*, or \*.e2e-test.\*, or when it imports a test runner such as bun:test, @playwright/test, or vitest. The files it imports count as reached.

Fixes:

- `[safe]` Rename the file to the suffix of its kind: \*.e2e.test.\* for an end-to-end test, \*.contract.test.\* for a contract test, or \*.oracle.test.\* for an oracle. Update the file pattern of the test runner, such as testMatch in playwright.config.ts, in the same change.
- `[care]` While you migrate many files, add their paths to Starship.deadCode({ entry }), and remove each path once its files are renamed.
- `[person]` Ask the owner for a sunset waiveLint entry when the rename has to wait.

Example:

```text
finding: apps/web/e2e/login.e2e.ts is a test file under a name Starship does not recognize; do not delete it: rename it to login.e2e.test.ts, or list it in Starship.deadCode({ entry }) while you migrate
fixed:   apps/web/e2e/login.e2e.ts is renamed to apps/web/e2e/login.e2e.test.ts
```

### `starship/shared-single-consumer`

A shared package holds code that several workspaces run. A function that one domain, vendor, shared, or ui package alone imports belongs in that package, next to the code it serves. A service package may be the only importer, because it extracts pure logic into a shared package for strict oracle ownership. So may a ui package when Starship.thinShell({ checkUiBrowserPureModules: true }) bans pure modules there, or when Starship.deadCode({ allowSingleUiConsumer }) lists the file. Types, schemas, errors, service tags, constants, wire packages, and code the shared package itself uses are never reported.

Fixes:

- `[safe]` Move the declaration and its tests into the package that imports it, then delete the export from the shared package.
- `[care]` If another workspace holds its own copy of the function, import the shared one there and delete the copy.
- `[care]` If the file is a browser security module that strict oracles own and one ui package wraps on purpose, such as card-capture messaging or session isolation, add its path to Starship.deadCode({ allowSingleUiConsumer }). The list exempts ui importers only.
- `[person]` Ask the owner for a sunset waiveLint entry while a second consumer is on its way.

Example:

```text
finding: packages/money/src/round.ts exports roundCents, which @acme/orders (domain) alone uses; move it from shared package @acme/money into @acme/orders
fixed:   packages/orders/src/round.ts declares roundCents, and @acme/money no longer exports it
```

### `starship/unused-export`

A module exports only what another reached module imports, so its public surface shows what callers rely on and a refactor never keeps an export alive for nobody.

Fixes:

- `[safe]` Drop the export keyword when the file still uses the name.
- `[safe]` Delete the declaration when nothing uses it.
- `[care]` If a tool reads the export by path, add the file to Starship.deadCode({ entry }) or ignore.
- `[person]` Ask the owner for a sunset waiveLint entry while the export waits for its first caller.

Example:

```text
finding: packages/orders/src/total.ts exports roundCents, which no reached module imports; drop the export keyword, since the file uses it
fixed:   function roundCents is no longer exported
```

## `@stacbuild/starship/lint`

### `starship/no-module-mock`

Module mocks swap code behind the test's back and leak between files; Effect Layers make every fake an explicit, typed dependency.

Fixes:

- `[care]` Provide a fake Layer for the service the code under test requires.
- `[care]` Pass the dependency in as a parameter at an explicit seam.

Example:

```text
finding: mock.module("./mailer.ts", () => ({ send: fake }))
fixed:   program.pipe(Effect.provide(Mailer.layerFake))
```

### `starship/no-real-timers-in-tests`

Tests that wait for real time (including live-clock Effect.sleep or Effect.delay outside TestClock) are slow and flaky; TestClock makes time deterministic.

Fixes:

- `[safe]` Run Effect sleeps under it.effect or TestClock.layer() and advance TestClock instead of waiting on the live clock.
- `[care]` Take it.effect from @stacbuild/starship/testing, or from the repository's Bun test helper.

Example:

```text
finding: await Effect.runPromise(Effect.sleep("1 second"))
fixed:   yield* TestClock.adjust("1 second")
```

### `starship/no-source-reads-in-tests`

A test that reads source text breaks on every refactor and proves nothing about behavior.

Fixes:

- `[care]` Assert the code's observable behavior instead.
- `[care]` Enforce the structure with a lint rule over the AST.

Example:

```text
finding: readFileSync("src/orders.ts", "utf8").includes("Effect.gen")
fixed:   the test runs the program and checks its result
```

### `starship/no-inline-lint-disable-in-tests`

Tests prove the rules hold; a test that switches a rule off hides the problem the rule names.

Fixes:

- `[safe]` Refactor the test so the rule passes.
- `[person]` Ask the owner for a sunset waiveLint entry if the rule cannot pass yet.

Example:

```text
finding: // oxlint-disable-next-line no-console
fixed:   the test asserts on the logger's output instead of printing
```

### `starship/no-quarantined-imports`

A quarantined sunset path is a workaround on its way out, so it gains no new callers.

Fixes:

- `[safe]` Import the replacement the sunset entry names instead.
- `[person]` Ask the sunset's owner before adding a caller.

Example:

```text
finding: import { legacy } from "./legacy.ts"
fixed:   import { current } from "./current.ts"
```

### `starship/no-prose-comments`

Every fact has one home that a check keeps true; prose comments drift from the code they describe.

Fixes:

- `[care]` Route the fact to its home: domain rules to oracle files, architecture to CONTEXT-MAP.md or docs/, workarounds to sunsets.yaml, friction to papercuts.yaml, quirks to test assertions, history to git.
- `[safe]` Delete the comment when the code already says it.

Example:

```text
finding: // retry twice because the vendor drops the first request
fixed:   a test named after the vendor quirk asserts the retry
```

### `starship/boundary-imports`

Imports cross workspaces only by package name, so each import passes through the package's public exports and the kind boundaries.

Fixes:

- `[safe]` Import the other workspace by its package name.
- `[care]` Export what you need from the other package's public entry.

Example:

```text
finding: import { billing } from "../../billing/src/index.ts"
fixed:   import { billing } from "@acme/billing"
```

### `starship/validator-not-function`

A server function's validator is the only check on untrusted client input; a raw function only asserts the type, while a Standard Schema decodes the value and rejects bad input at the boundary.

Fixes:

- `[safe]` Pass Schema.toStandardSchemaV1(schema) built from the input's Effect Schema.
- `[care]` Move the input's shape into a shared Schema that the caller and the server both use.

Example:

```text
finding: createServerFn().inputValidator((id: string) => id)
fixed:   createServerFn().inputValidator(Schema.toStandardSchemaV1(Schema.String))
```

### `starship/external-imports`

UI and HTTP server frameworks (React, TanStack, Vue, Hono, Express, Fastify, Inngest, and others) belong to service and ui packages, so every config bans them in domain, vendor, platform, and shared packages, where they would couple rules to a transport or a renderer. Starship.externalImports() adds the host's own bans.

Fixes:

- `[care]` Move the code that needs the package into a service or ui package.
- `[care]` Declare a port in this package and let the service implement it.
- `[person]` Ask the owner to except a package from the framework ban with Starship.externalImports(\[\], { allowFrameworks: \[{ packages, from, why }\] }).

Example:

```text
finding: @acme/orders (domain) must not import "hono"
fixed:   @acme/api mounts the Hono routes and calls @acme/orders
```

### `starship/no-ambient-env`

Configuration enters through the composition root, so a package's behavior never depends on hidden process state.

Fixes:

- `[care]` Read the value through an Effect Config or a service the composition root provides.
- `[person]` Ask the owner to add a narrow file path to ambientEnv allowPaths (for a standalone script), or add a host package to allow.

Example:

```text
finding: process.env.API_KEY in @acme/orders
fixed:   yield* Config.redacted("API_KEY") in the service that provides the layer
```

### `starship/no-junk-drawer-files`

A module named types, helpers, utils, common, misc, shared, or stuff, or a numbered part split, says nothing about what it owns, so unrelated code collects in it and every reader has to open it to find out.

Fixes:

- `[care]` Move each export to a module named after the concept it owns, such as invoice.ts, refund-policy.ts, or http-client.ts, keep each type beside the code that produces it, and delete the grab bag.
- `[person]` Ask the owner to record a sunset waiveLint entry while the exports move.

Example:

```text
finding: src/utils.ts exports formatPrice, retryFetch, and the Order type
fixed:   src/price.ts exports formatPrice, src/http/client.ts owns the retry, and Order lives in src/order.ts
```

### `starship/file-size`

A file over its budget holds more than one concern, so agents load code they do not need and merges collide; the fileSize pack in starship.config.ts sets each path's budget in lines of code, without blank or comment-only lines.

Fixes:

- `[care]` In domain or vendor packages, move I/O out of the file: database queries to src/repo/, HTTP calls to src/http/, and each Context.Service into its own file, so pure logic sits where an oracle can own it.
- `[care]` In service workspaces, split runtime wiring, ports, and route or job handlers into focused modules; in ui workspaces, split components or hooks and extract pure logic into shared.
- `[care]` Split the remaining module along its domain nouns, one concept and one HttpApiGroup per file, named after what it owns, never types.ts, helpers.ts, utils.ts, or a -part2 file.
- `[person]` Ask the owner to change the budget in starship.config.ts, or to record a sunset waiveLint entry while the split lands.

Example:

```text
finding: src/orders.ts has 612 lines of code, over its 350-line budget.
fixed:   src/orders/pricing.ts holds the pure rules, src/orders/repo.ts the queries, and src/orders/service.ts the Layer
```

### `starship/consistent-type-definitions`

Starship standardizes on `type` over `interface`: a type alias cannot merge declarations or be reopened from another file, it composes unions, intersections, and mapped types with one syntax, and it matches the types Effect Schema derives (`typeof X.Type`), so every shape reads the same way. An interface inside `declare global` or `declare module` passes, since TypeScript merges only interfaces there.

Fixes:

- `[safe]` Rewrite `interface X { ... }` as `type X = { ... }`, and `interface X extends A, B { ... }` as `type X = A & B & { ... }`; `starship lint --fix` does both.
- `[safe]` Derive the type from its schema with `type X = typeof X.Type` when an Effect Schema already describes the shape.
- `[care]` Move an interface that augments a global or a library type into a `declare global` or `declare module` block.

Example:

```text
finding: interface Order { readonly id: string }
fixed:   type Order = { readonly id: string }
```

### `starship/thin-shell`

Service and ui code is a shell: it calls ports, decodes results, and hands values to pure functions. No oracle owns it, so a decision there goes unchecked. Starship.thinShell() caps each function's cognitive complexity, 8 in service and ui workspaces by default: if, switch, loops, catch, and ?: add 1 plus their nesting depth, while else, else if, each change of && or || operator, and labeled jumps add 1. Nested functions score on their own, and a file's code outside functions scores as one unit.

Fixes:

- `[care]` First simplify in place: return early, map over data instead of branching inside loops, or split a private helper in the same file. That is the whole fix for a boot entrypoint, CLI flags, or trivial wiring. Move only what remains, by concern: a business rule to a domain package; observability or PII scrubbing, HTTP rate limits or caches, retries, polling, or sweeps, and token signing to a platform package, with serviceOnly when only services use it; a contract or pure rule that two or more workspaces use, or that browser code needs, to a shared package. Never move observability scrubbing, CLI flags, or single-component UI copy into a domain or shared (\*-contracts) package.
- `[care]` In .tsx ui components, split conditional JSX sections into focused subcomponents, keep the labels and predicates of one component in its own file, and extract only view-model rules into a shared package.
- `[care]` When a business rule moves out, own it with an oracle, and have the shell call it and run the I/O it returns.
- `[person]` Ask the owner to change the cap or add a path budget in Starship.thinShell(), or to record a sunset waiveLint entry while the extraction lands.

Example:

```text
finding: `syncPlacement` in apps/worker/src/placement.ts has cognitive complexity 9, over its thin-shell service cap of 8. Increments: line 12 (for...of +1), 13 (if +2), 14 (if +3), 15 (switch +3).
fixed:   packages/market/src/placement-rules.ts#placementDecision decides, an oracle owns it, and syncPlacement calls it and runs the I/O it names.
```

### `starship/max-lines-per-function`

A service or ui function past one screen mixes wiring with decisions no oracle owns. Starship.thinShell() caps each function at 60 lines of code, and at 100 for a function that returns JSX, since markup is long without being complex. Blank and comment-only lines do not count.

Fixes:

- `[care]` First split the function in place: give each I/O or wiring step a named private helper in the same module. That is the whole fix for a boot entrypoint, CLI flags, or trivial wiring. Move only what remains, by concern: a business rule to a domain package; observability or PII scrubbing, HTTP rate limits or caches, retries, polling, or sweeps, and token signing to a platform package, with serviceOnly when only services use it; a contract or pure rule that two or more workspaces use, or that browser code needs, to a shared package. Never move observability scrubbing, CLI flags, or single-component UI copy into a domain or shared (\*-contracts) package.
- `[care]` Split a component along its visible sections into focused subcomponents, starting in the same module, and move state and effects into a hook. Keep the labels and copy of one component beside it, never in a shared package.
- `[person]` Ask the owner to change maxLinesPerFunction or maxLinesPerJsxFunction in Starship.thinShell(), or to record a sunset waiveLint entry while the split lands.

Example:

```text
finding: `OrderPage` has 131 lines of code, over the 100-line cap for a function that returns JSX.
fixed:   OrderPage renders OrderHeader, OrderLines, and OrderTotals
```

### `starship/no-pure-modules-in-shell`

Service and ui workspaces hold no oracle tests, so a pure module there is a set of rules nothing checks, however small. Starship.thinShell() rejects a non-JSX file that exports functions while neither it nor a module of its workspace that it imports reaches I/O, an Effect service, a platform package, a browser adapter library, a runtime global, or UI. It checks every service file and the ui.serverPaths of a ui workspace by default. Browser files in ui pass, since presentation formatting, copy, and visual tokens stay there, unless checkUiBrowserPureModules: true adds them. Async code and a module that composes two or more domain or vendor packages count as shell code.

Fixes:

- `[care]` First fold a helper that one file uses into that file as a private function, when it is wiring, a CLI flag, or a label or predicate of one component. Move only what remains, by concern: a business rule to a domain package; observability or PII scrubbing, HTTP rate limits or caches, retries, polling, or sweeps, and token signing to a platform package, with serviceOnly when only services use it; a contract or pure rule that two or more workspaces use, or that browser code needs, to a shared package. Never move observability scrubbing, CLI flags, or single-component UI copy into a domain or shared (\*-contracts) package.
- `[care]` Move view models and local-first { sql, params } query plans into a shared package, where strict oracle ownership covers them automatically.
- `[person]` Ask the owner to add a browser adapter package to Starship.thinShell({ browserPackages }), or record a sunset waiveLint entry while the move lands.

Example:

```text
finding: apps/worker/src/scrub-event.ts is a pure module in @acme/worker (service): it exports `scrubEvent` and reaches no I/O, Effect service, platform package, runtime global, or UI, so no oracle can own it here.
fixed:   packages/observability/src/scrub-event.ts exports scrubEvent from @acme/observability, a platform package with serviceOnly, and apps/worker imports it from there. It never moves to a domain or shared package.
```

### `starship/io-imports`

I/O stays in adapters so every other file is pure and an oracle can own it: in domain and vendor packages only src/repo/ opens the database and only src/http/ speaks HTTP, and so does src/drivers/ of a vendor package that declares vendor: { drivers: true }, src/parsers/ of a vendor package that declares vendor: { parsers: true } reaches no file system, network, process, or runtime module either, and a shared package reaches no I/O at all: no database, HTTP, or runtime module, no React Native or Expo module, and no browser state such as document or localStorage, so web and mobile apps can both import it. Type-only imports carry no I/O and pass.

Fixes:

- `[safe]` Change an import used only for types to `import type`.
- `[care]` Move the code that reaches the database into src/repo/, or the code that speaks HTTP into src/http/, behind a service the rest of the package requires.
- `[care]` Move I/O out of a shared package into the platform, domain, or vendor package that owns it, or return pure { sql, params } query plans from shared for a thin worker executor.
- `[care]` Move native modules and browser state into the ui workspace of the app that has them, and pass their values or an interface into the shared function.
- `[person]` Ask the owner for a sunset waiveLint entry while the move lands.

Example:

```text
finding: packages/accounts/src/accounts.ts imports DbClient from "@acme/db"
fixed:   packages/accounts/src/repo/accounts.ts owns the DbClient queries and exports the live Layer of the port that src/accounts.ts declares
```

### `starship/no-db-reexport`

Lock A (starship/io-imports) finds SQL by the module a file imports. A package that re-exports drizzle-orm, kysely, @effect/sql, or a database driver gives that module a second name, so a file outside src/repo/ can build queries while it imports only a workspace package. Every workspace except tooling keeps database modules out of its exports. Type-only exports carry no I/O and pass. Until a re-export is gone, waived or not, Starship counts the package as a database module in starship/io-imports, starship/adapter-io, starship/contract-boundary, starship/no-pure-modules-in-shell, starship/file-size, and strict oracle ownership.

Fixes:

- `[care]` Delete the re-export and import the database module directly in each src/repo/ file that builds queries, or write `export type` when consumers need only its types.
- `[care]` Export only the runtime client and the schema slices from a platform database package.
- `[person]` Ask the owner for a sunset waiveLint entry while the consumers move. starship/io-imports still reports each consumer outside src/repo/.

Example:

```text
finding: packages/db/src/index.ts has `export * from "drizzle-orm"`, and packages/orders/src/orders.ts imports { eq } from "@acme/db"
fixed:   packages/db/src/index.ts exports DbClient, and packages/orders/src/repo/orders.ts imports { eq } from "drizzle-orm"
```

### `starship/runtime-targets`

A shared package compiles against one set of type libraries and runs on several engines, so a missing API passes every type check and throws on the device. The targets of a workspace in starship.config.ts name its runtimes, and its code may use only what all of them provide. hermes means Hermes with the globals React Native adds.

Fixes:

- `[care]` Take the capability as a parameter or an interface, and let the ui or service workspace of each app pass its own implementation.
- `[care]` Import a portable implementation as a value, such as Segmenter from @formatjs/intl-segmenter, instead of using the global. A polyfill that patches the global still fails this rule.
- `[care]` Replace the API with one every target provides, such as DateTime from effect instead of Temporal.
- `[person]` Ask the owner to remove a runtime the package never runs on from its targets, or to record a sunset waiveLint entry while the move lands.

Example:

```text
finding: new Intl.Segmenter() in @acme/model, which declares targets: ["browser", "hermes"]
fixed:   export const clip = (segment: (text: string) => Iterable<string>, text: string) => ..., and each app passes its own segment
```

### `starship/adapter-imports`

Core code that imports an adapter loads its SQL or HTTP client everywhere, oracles included, so the only way to run the rules is against a real database, and importing the package's own src/index.ts or src/live.ts loads the adapters behind it the same way; an abstract port lets an oracle provide an in-memory Layer instead. A type-only import, `import type` or `typeof import(...)`, still lets the adapter decide the shape the core depends on, so it fails too. In a domain package that declares domain: { reads: true }, src/reads/\*\* depends on the core and on no adapter, and core and oracle files never import it, so a read model can follow a screen without changing a rule.

Fixes:

- `[care]` Move a type the core shares with the adapter, such as the port's shape or a row, into a core module, and import it from both sides.
- `[care]` Declare the port in the core with `class Orders extends Context.Service<Orders, Shape>()(id) {}` and no static layer, export the live Layer from src/repo/ or src/http/, and wire that Layer in src/live.ts or re-export it from src/index.ts.
- `[care]` Import a sibling core module directly instead of the package's own src/index.ts or src/live.ts, which loads every adapter behind it.
- `[care]` Move a constant or a pure function the core needs out of the adapter or src/reads/\*\*, and import it from both sides.
- `[care]` Declare the port of a read in src/reads/\*\*, and let the adapter under src/repo/\*\* import and implement it.
- `[person]` Ask the owner for a sunset waiveLint entry while the ports move.

Example:

```text
finding: packages/orders/src/checkout.ts imports "./repo/orders.ts"
fixed:   src/orders.ts declares the Orders port, src/repo/orders.ts exports ordersLive, src/live.ts composes it into OrdersLive, and src/index.ts re-exports Orders and OrdersLive
```

### `starship/adapter-io`

Strict oracle ownership skips adapters because they do I/O; a file under src/repo/ or src/http/ that reaches no database or HTTP module is pure code hiding from its oracle.

Fixes:

- `[care]` Move the pure file out of src/repo/ or src/http/ into the package's core, where an oracle owns it.
- `[care]` Merge the file into the adapter that does the I/O it supports.
- `[care]` When the file calls a third-party SDK, move the SDK client into a `vendor` package, or list the SDK in `Starship.ioWalls({ httpPackages: [...] })` so src/http/ may wrap it.

Example:

```text
finding: packages/tickets/src/http/parse.ts sits in src/http/ but reaches no HTTP module
fixed:   packages/tickets/src/parse.ts holds the parser, and an oracle owns it
```

### `starship/driver-io`

A vendor package that declares vendor: { drivers: true } takes src/drivers/\*\* out of strict oracle ownership because a driver steers a browser or a web protocol; a file there that reaches neither, itself or through src/drivers/\*\* and src/http/\*\*, is a parser or a rule hiding from its checks.

Fixes:

- `[care]` Move a pure parser to src/parsers/\*\* under vendor: { parsers: true }, where contract tests run it on saved fixtures, and other pure logic into the package's core, where an oracle owns it.
- `[care]` Merge the file into the driver that does the I/O it supports.
- `[person]` When the file calls a third-party SDK over HTTP, or takes an HTTP or browser port as an argument, ask the owner to list the SDK or the port's module, such as @acme/browser/driver/read, in Starship.ioWalls httpPackages. A type-only import of a listed module counts here.

Example:

```text
finding: packages/sellers/src/drivers/price.ts only formats a price
fixed:   packages/sellers/src/price.ts formats the price and has an oracle, and src/drivers/checkout.ts imports it and drives a Playwright Page
```

### `starship/page-script-isolation`

Playwright serializes the functions of a \*.page-script.{ts,mts,cts} file with toString() and runs them in a remote browser page, where no import of this repository exists. Those files may use fetch, timers, async, and other native APIs that Effect code may not. They stay in platform and tooling packages, in src/http/\*\* of a vendor package, and in src/drivers/\*\* of one that declares vendor: { drivers: true }, and load only other page scripts, so the suffix never hides ordinary code from those rules.

Fixes:

- `[safe]` Write `import type` for a type that the page script needs.
- `[care]` Pass the value in as a serializable argument of page.evaluate or addInitScript.
- `[care]` Move the code that needs the import into the adapter that runs the page script, and give the page script only the code that runs in the browser.
- `[care]` Move the page script to a platform or tooling package, or to src/http/\*\* of the vendor package that drives the page, or to its src/drivers/\*\* when it declares vendor: { drivers: true }.
- `[care]` Drop the .page-script suffix when the code runs in this repository's own process.

Example:

```text
finding: packages/shop/src/http/cart.page-script.ts: import { Effect } from "effect"; export const readCart = () => Effect.promise(() => fetch("/cart.js"))
fixed:   packages/shop/src/http/cart.page-script.ts: export const readCart = async () => (await fetch("/cart.js")).text()
```

### `starship/adapter-branches`

An adapter is excluded from strict oracle ownership, so every decision in it goes unchecked; the caps keep each adapter function and file thin enough that its branches are I/O plumbing, not domain rules.

Fixes:

- `[care]` Extract the decision into a pure function outside src/repo/ and src/http/, own it with an oracle, and call it from the adapter.
- `[care]` Split a fat adapter file along its tables or endpoints.
- `[person]` Ask the owner to change Starship.ioWalls adapters caps, or to record a sunset waiveLint entry while the extraction lands.

Example:

```text
finding: Adapter packages/market/src/repo/ledger.ts has 22 branch points, over the 12-branch file budget.
fixed:   src/ledger-rules.ts#refusalOf decides, an oracle owns it, and the repo calls it
```

### `starship/no-test-doubles`

A spy or mock function proves only that the code called what the test expected it to call, which restates the implementation; a fake Layer with real behavior lets the test check outcomes.

Fixes:

- `[care]` Provide a fake Layer whose service keeps state, and assert on the state or the program's result.
- `[care]` Pass a plain function that records its input into an array the test reads.

Example:

```text
finding: expect(send).toHaveBeenCalledWith(order)
fixed:   expect(yield* Outbox.sent).toEqual([order])
```

### `starship/no-snapshot-tests`

A snapshot records whatever the code produced and asserts it never changes, so it checks no rule and is accepted blindly on every update.

Fixes:

- `[care]` Assert the specific fields or properties the behavior promises.
- `[care]` State the rule as an oracle law over generated inputs.

Example:

```text
finding: expect(render(order)).toMatchSnapshot()
fixed:   expect(summaryOf(order).total).toBe(1200)
```

### `starship/no-dom-render-tests`

Rendering markup in a test checks the view's text, not its decisions; the decisions belong in a pure view-model an oracle owns, and real browsers belong in E2E tests.

Fixes:

- `[care]` Extract the decision the component makes into a pure view-model function and own it with an oracle.
- `[care]` Cover the rendered page in an E2E test that drives a real browser.

Example:

```text
finding: import { renderToStaticMarkup } from "react-dom/server"
fixed:   src/features/cards/card-view.ts#spendActionsOf decides, and an oracle owns it
```

### `starship/contract-boundary`

A contract test exists to check our code against a real boundary; in a domain, vendor, shared, service, or ui workspace, one that touches no database, HTTP, file system, process, or declared boundary module is an oracle in disguise. Under src/drivers/\*\* of a vendor package that declares vendor: { drivers: true }, a value import of Playwright, Patchright, or Puppeteer is a boundary too, and the database is one only when the package declares a db slice. A vendor package that declares vendor: { parsers: true } is different under src/parsers/\*\*: no oracle owns those files, so a contract test there imports a parser, runs it on saved fixtures, and reaches no database or HTTP. src/schemas/\*\* of a shared package that declares shared: { schemas: true } works the same way with schemas. Under src/reads/\*\* of a domain package that declares domain: { reads: true }, a contract test runs a read on fixtures or on the database, which it may open only when the package declares a db slice, and reaches no HTTP. In the browser files of a ui workspace, everything outside ui.serverPaths, a contract test checks presentation code such as formatting, copy, and visual tokens instead: it imports a browser production file of that workspace and no file under ui.serverPaths, and reaches no database. Starship.thinShell({ checkUiBrowserPureModules: true }) bans that code from ui, so a contract test there needs a real boundary again. Platform and tooling workspaces are exempt, since their boundary is an SDK, a host runtime, or the toolchain.

Fixes:

- `[safe]` In a domain, vendor, or shared workspace, rename the file to \<name>.oracle.test.\<ext> and state its rules as oracle laws.
- `[care]` In a service workspace or under ui.serverPaths, move the pure logic the test checks into a domain, vendor, platform, or shared package that holds its oracle.
- `[care]` Exercise the real boundary directly, or through a \*.testkit.\* module that opens it, such as a database from @stacbuild/starship/testing/postgres, or a browser from Playwright for a driver under src/drivers/\*\*.
- `[person]` Ask the owner to list the harness module in Starship.oracle contractBoundaries.

Example:

```text
finding: src/repo/orders.contract.test.ts imports only the pure pricing module
fixed:   src/repo/orders.contract.test.ts opens a test database through the Postgres harness
```

### `starship/require-parser-tests`

A vendor package that declares vendor: { parsers: true } takes src/parsers/\*\* out of strict oracle ownership, so a parser that no contract test loads has no check at all. Every production file there that holds runtime code has to be imported by a \*.contract.test.\* file under src/parsers/\*\*, directly or through other files of the package. A file that declares only types passes.

Fixes:

- `[care]` Add \<name>.contract.test.\<ext> beside the parser, and run the parser there on saved pages, responses, or documents.
- `[safe]` Delete the file when nothing uses it.
- `[care]` Move a rule that every parser shares out of src/parsers/\*\*, such as to src/\_shared/\*\*, and let an oracle own it.

Example:

```text
finding: packages/sellers/src/parsers/shopify/json-ld.ts, which no contract test imports
fixed:   packages/sellers/src/parsers/shopify/shopify.contract.test.ts runs ./index.ts, which imports ./json-ld.ts, on a saved page
```

### `starship/require-read-tests`

A domain package that declares domain: { reads: true } takes src/reads/\*\* out of strict oracle ownership, so a read model that no contract test loads has no check at all. Every production file there that holds runtime code has to be imported by a \*.contract.test.\* file under src/reads/\*\* or src/repo/\*\*, directly or through other files of the package. A file that declares only types passes.

Fixes:

- `[care]` Add \<name>.contract.test.\<ext> beside the read, and run its projection there on fixture rows or against the package's db slice.
- `[care]` Import the read from the adapter under src/repo/\*\* that implements its port, and check both in that adapter's contract test.
- `[safe]` Delete the file when nothing uses it.
- `[care]` Move a business rule out of src/reads/\*\* into the domain core, and let an oracle own it.

Example:

```text
finding: packages/orders/src/reads/totals.ts, which no contract test imports
fixed:   packages/orders/src/repo/dashboard.contract.test.ts runs ./dashboard.ts, which imports ../reads/dashboard.ts and, through it, ../reads/totals.ts
```

### `starship/require-schema-tests`

No oracle owns src/schemas/\*\* of a shared package that declares shared: { schemas: true }, so contract tests there are the only check that each schema accepts and rejects the right input.

Fixes:

- `[care]` Add a \*.contract.test.ts file under src/schemas/ that imports the schema, decodes valid input, and expects invalid input to fail.
- `[care]` Import the schema file from a contract test under src/schemas/ that exists, directly or through a testkit or an index file.
- `[care]` Delete the schema when nothing uses it.

Example:

```text
finding: src/schemas/fee.ts exports Fee, and no contract test under src/schemas/ loads it
fixed:   src/schemas/fee.contract.test.ts imports Fee from "./fee.ts" and decodes a valid and an invalid fee
```

### `starship/schema-module-only`

No oracle owns src/schemas/\*\* of a shared package that declares shared: { schemas: true }, so a business function exported there goes unchecked. The rest of the package builds on those schemas, so an import back into it, a type included, makes the two depend on each other.

Fixes:

- `[safe]` Export the curried runner, `export const decodeFee = Schema.decodeUnknownOption(Fee)`, instead of a function that calls it.
- `[care]` Move a business function, a service, a Layer, or an Effect out of src/schemas/ into the core of the shared package, where an oracle owns it, and import the schema there.
- `[care]` Keep a function that only a schema needs private, and pass it to Schema.makeFilter, SchemaTransformation.transform, or SchemaGetter.
- `[care]` Move a schema or constant that src/schemas/ imports from the core into src/schemas/, and import it from both sides.

Example:

```text
finding: src/schemas/fee.ts: export const feeOf = (cents: number) => cents * 0.03
fixed:   src/schemas/fee.ts exports the Fee schema, src/fee.ts exports feeOf, and an oracle owns src/fee.ts
```

### `starship/no-test-imports`

Production code ships to users; a test file or testkit it imports drags test runners, fixtures, and fakes into the build.

Fixes:

- `[care]` Move the shared value into a production module and import it from both sides.
- `[care]` Pass the fake in through a Layer at the test's composition root.

Example:

```text
finding: src/orders.ts imports "./orders.testkit.ts"
fixed:   src/orders.testkit.ts imports src/orders.ts, never the reverse
```

### `starship/oracle-purity`

An oracle runs its code thousands of times, once for each generated history and mutant; with a database behind it, that takes minutes and gigabytes, and the verdict depends on the engine as well as on the code. Adapters under src/repo/\*\* and src/http/\*\*, src/reads/\*\* of a domain package that declares domain: { reads: true }, src/schemas/\*\* of a shared package that declares shared: { schemas: true }, and src/parsers/\*\* or src/drivers/\*\* of a vendor package that declares vendor: { parsers: true } or vendor: { drivers: true }, are checked by contract tests, so no oracle owns them.

Fixes:

- `[care]` Have the code require an Effect service, and provide a fake Layer that keeps its state in memory.
- `[care]` Move the decision out of src/repo/, src/http/, or src/drivers/ into a pure function, and let the oracle own that.
- `[care]` Remove the src/parsers/\*\* entry from `owns`, and check that parser on saved fixtures in a \*.contract.test.\* file under src/parsers/\*\*. A rule that every seller has to keep belongs in a module outside src/parsers/\*\*, such as src/\_shared/\*\*, and an oracle owns it there.
- `[care]` Remove the src/reads/\*\* or src/schemas/\*\* entry from `owns`, and check that file in a \*.contract.test.\* file beside it. A business rule belongs outside those directories, where an oracle owns it.
- `[care]` Check SQL, triggers, and row security in a \*.contract.test.\* file against a real database.
- `[person]` Ask the owner to list a package whose product is a client-side SQLite store in Starship.oracle allowEmbeddedSqlite.

Example:

```text
finding: src/orders.oracle.test.ts reaches a database engine ("@electric-sql/pglite") through packages/db/src/memory.testkit.ts
fixed:   src/orders.oracle.test.ts provides an in-memory Layer for the Orders port, and src/repo/orders.contract.test.ts opens Postgres
```

### `starship/e2e-no-retries`

A retry turns a flaky E2E test green and hides the fault; E2E tests run once and a failure is a fault to fix.

Fixes:

- `[safe]` Set retries to 0 in e2e.config.ts and drop --retries flags.
- `[care]` Replace the race the retry hides with a wait for the condition, such as expect.poll or locator.waitFor().

Example:

```text
finding: export default { retries: 2 } satisfies E2EConfig
fixed:   export default { retries: 0 } satisfies E2EConfig
```

### `starship/e2e-no-blind-sleeps`

A fixed sleep is too short on a slow run and wasted time on a fast one; an E2E test waits for the condition it needs.

Fixes:

- `[care]` Wait for the condition with expect.poll, locator.waitFor(), or an e2e matcher.
- `[care]` Bound a real wait with AbortSignal.timeout on the request that needs it.

Example:

```text
finding: await Bun.sleep(2000)
fixed:   await expect(screen.getByText("Paid")).toBeVisible()
```

### `starship/e2e-no-internal-imports`

E2E tests drive the deployed system from outside; importing domain, vendor, service, or ui code, or the database outside its seeding exceptions, couples them to internals and lets them skip the path a user takes.

Fixes:

- `[care]` Drive the behavior through the public API or the browser instead of calling the package.
- `[care]` Import shared wire types and clients, which E2E tests may use.
- `[person]` Ask the owner to add the seeding module to Starship.e2e allowImports.

Example:

```text
finding: tooling/e2e/src/checkout.e2e.test.ts imports "@acme/orders"
fixed:   tooling/e2e/src/checkout.e2e.test.ts calls the orders endpoint through the typed API client
```

### `starship/e2e-no-playwright`

Starship standardizes E2E tests on `e2e` (e2e.com) with the `@e2e-dev/web` engine; a Playwright import brings a second runner whose config, retries, and reports the `e2e run` gate never sees.

Fixes:

- `[care]` Import `expect` from "e2e" and `test` from "@e2e-dev/web", or from a `test.extend` fixture built on it.
- `[care]` Move playwright.config.ts settings to e2e.config.ts (`satisfies E2EConfig`, `retries: 0`), run the tests with `e2e run`, and remove the Playwright packages from package.json.

Example:

```text
finding: import { expect, test } from "@playwright/test"
fixed:   import { expect } from "e2e"; import { test } from "@e2e-dev/web"
```

### `starship/no-vitest`

Starship runs every test on Bun: contract tests on bun:test, Effect tests on @stacbuild/starship/testing, and laws on the oracle engine. A file that imports Vitest needs a second test runner, and the lint rules for bun:test do not check it.

Fixes:

- `[care]` Import test, it, describe, expect, and the hooks from bun:test, and it.effect from @stacbuild/starship/testing instead of @effect/vitest.
- `[care]` State a property from @fast-check/vitest as a law with oracleProperty and fc from @stacbuild/starship/oracle.
- `[care]` Delete the Vitest config, move the settings you still need to \[test\] in bunfig.toml, and remove the Vitest packages from package.json.

Example:

```text
finding: import { expect, test } from "vitest"
fixed:   import { expect, test } from "bun:test"
```

## `@stacbuild/starship/effect`

### `starship-effect/no-manual-effect-error-tag`

Schema.TaggedError and Data.TaggedError own the \_tag, so a hand-written one can only drift from the class name. Schema.Error defines no \_tag, so a Schema.Error that declares one is a Schema.TaggedError written by hand.

Fixes:

- `[safe]` Delete the \_tag field and let the tagged base class define it.
- `[safe]` Extend Schema.TaggedError instead, `class X extends Schema.TaggedError<X, { readonly brand: unique symbol }>()("X", fields, annotations) {}`, and drop the \_tag field.
- `[care]` Turn the `extends Error` class into a Schema.TaggedError.

Example:

```text
finding: class Missing extends Error { readonly _tag = "Missing" }
fixed:   class Missing extends Schema.TaggedError<Missing, { readonly brand: unique symbol }>()("Missing", {}) {}
```

### `starship-effect/no-manual-tag-comparison`

Effect's tag-aware combinators narrow the type and stay exhaustive; comparing \_tag strings by hand does neither.

Fixes:

- `[safe]` Use Effect.catchTag, Match.valueTags, Schema.is, or Predicate.isTagged.

Example:

```text
finding: if (error._tag === "Missing")
fixed:   Effect.catchTag("Missing", () => fallback)
```

### `starship-effect/no-manual-tagged-construction`

Tagged values built by hand skip their schema and constructor, so they can carry fields the type never allows.

Fixes:

- `[safe]` Construct the value with its TaggedError, TaggedClass, Option, or Result constructor.

Example:

```text
finding: Effect.fail({ _tag: "Missing" } as const)
fixed:   Effect.fail(Missing.make())
```

### `starship-effect/no-service-constructor-imports`

Services arrive through Layers, so deterministic packages name only the service tag and the service chooses the live implementation. Contract tests and testkits may import a live Layer, because they check the real adapter. The wiring files src/index.\* and src/live.\* of a domain or vendor package may import their own Layers from ./repo/\*, ./http/\*, and ./live\*, because they only compose and export them. Oracle tests may not, and `new` on a service class stays banned everywhere.

Fixes:

- `[safe]` Access the service with `yield* Service` instead of `new`.
- `[care]` Import the service tag, and provide the live Layer in the service package. Compose a package's own live Layers in its src/live.ts or src/index.ts.

Example:

```text
finding: import { MailerLive } from "./mailer.live.ts"
fixed:   yield* Mailer, with Mailer.layer provided by the service package
```

### `starship-effect/prefer-effect-match`

Match and catchTags check every case at compile time; a switch on \_tag silently misses new variants.

Fixes:

- `[safe]` Use Match.valueTags, Match.typeTags, or Effect.catchTags.

Example:

```text
finding: switch (event._tag) { ... }
fixed:   Match.valueTags(event, { Created: ..., Deleted: ... })
```

### `starship-effect/no-schema-class`

Schema.Class and Schema.TaggedClass decode into class instances that spread, compare, and serialize unlike the plain values every other schema yields; Schema.Opaque over a Struct keeps a nominal type on plain data. Errors keep Schema.TaggedError.

Fixes:

- `[safe]` Declare `class X extends Schema.Opaque<X, { readonly brand: unique symbol }>()(Schema.Struct({ ... })) {}` with the same fields.
- `[care]` Wrap a Schema.TaggedStruct in Schema.Opaque for a tagged value, and build values with `X.make(...)` instead of `new X(...)`.

Example:

```text
finding: class Pulse extends Schema.Class<Pulse>("Pulse")({ at: Schema.Finite }) {}
fixed:   class Pulse extends Schema.Opaque<Pulse, { readonly brand: unique symbol }>()(Schema.Struct({ at: Schema.Finite })) {}
```

### `starship-effect/no-error-in-success-channel`

An error in the success channel A of Effect\<A, E, R> hides a failure from the type checker: retry, catchTag, and the error reporter read only E, so each caller has to inspect the value to learn that the call failed. The rule reads Effect.Effect and Effect.fn.Return annotations, Effect.succeed, and the returns of Effect.gen, Effect.fn, and Effect.fnUntraced. It follows errors through objects, arrays, local variables, Effect.catch\* handlers, the `.failure` of a Result, the `.cause` of an Exit, and error classes imported from the repository. A Result, Exit, or Cause may be the whole success value, because the type then states both outcomes to the caller. Nested in an object, array, tuple, Record, or Option it hides the failure again, so the rule rejects it there, and it rejects `Result.Failure` and `Exit.Failure` types everywhere.

Fixes:

- `[care]` Fail with the error, `return yield* error` or `Effect.fail(error)`, so it stays in E and the caller chooses to retry, report, or recover.
- `[care]` Return plain data about the failure, such as a count, an id, or a status literal.
- `[care]` Return the Result from Effect.result, or the Exit from Effect.exit, as the whole success value when the caller needs both outcomes: `return read`, never `return { read }`.

Example:

```text
finding: const read = yield* Effect.result(readBio(channel)); return { bio: null, failure: Result.isFailure(read) ? read.failure : null }
fixed:   return { bio: yield* readBio(channel) }
```

### `starship-effect/no-effect-run`

Only composition roots, Effect hosts, tooling, and tests run Effects, so every other package returns a value the caller can compose, retry, and test.

Fixes:

- `[safe]` Return the Effect and let the service or ui package run it.
- `[person]` Ask the owner to list the package under the effect pack's hosts.

Example:

```text
finding: Effect.runPromise(program) in @acme/orders
fixed:   @acme/orders returns program, and @acme/api runs it
```

### `starship-effect/no-vendor-transport`

Vendor clients depend on HttpClient.HttpClient, so the service package picks the transport and tests swap it for a fake.

Fixes:

- `[safe]` Depend on HttpClient.HttpClient and let the service package provide the transport Layer.

Example:

```text
finding: import { FetchHttpClient } from "effect/http"
fixed:   yield* HttpClient.HttpClient, with FetchHttpClient.layer provided by the service package
```

### `starship-effect/no-ambient-time-or-random`

Domain, shared, vendor, and non-host platform packages read time and randomness from Effect services, so TestClock and seeded tests control them. The rule bans new Date(), Date.now(), Math.random(), crypto.randomUUID, crypto.getRandomValues, crypto.subtle.generateKey, and the node:crypto random and key generators (randomBytes, randomUUID, randomInt, randomFill, generateKey, generateKeyPair, generatePrime), in tests too. Outside tests it also bans Date.parse and new Date(string), whose lenient parser accepts engine-specific formats. Random from effect replaces only Math.random(): it is not cryptographically secure, so tokens, keys, IVs, and unguessable ids come from SecureRandom in effect/crypto. starship-effect/no-raw-crypto bans the rest of node:crypto and crypto.subtle in production files.

Fixes:

- `[safe]` Read time from Clock or DateTime.now.
- `[safe]` Parse dates with DateTime.make, or decode date strings at the boundary with Schema.DateTimeUtcFromString.
- `[safe]` Draw the non-cryptographic randomness Math.random() gave from Random, which tests seed with Random.withSeed.
- `[safe]` Take SecureRandom from effect/crypto: `yield* SecureRandom.SecureRandom`, then `uuidV4()`, `randomBytes(n)`, or `ulid`, provided by SecureRandom.layerWebCrypto or, in tests, a Layer over a seeded SecureRandom.make. Random from effect is not cryptographically secure, so never use it for tokens, keys, or unguessable ids.
- `[care]` Generate keys with generateKey on Mac, Aead, Cipher, or KeyWrap, and key pairs with generateKeyPair on Signature, KeyAgreement, or KeyWrap, all from effect/crypto.
- `[care]` Build fixed dates from epoch milliseconds with new Date(ms).
- `[person]` Ask the owner to list a runtime platform package under the effect pack's hosts.

Example:

```text
finding: const token = crypto.randomUUID()
fixed:   const random = yield* SecureRandom.SecureRandom; const token = yield* random.uuidV4()
```

### `starship-effect/prefer-inferred-service`

A concrete service that writes its shape as a type argument and builds it in `static layer` states every method signature twice; Effect 4's `Context.Service<Self>()(id, { make })` infers the shape from `make`, so the signatures live once, beside their code. An abstract port, `Context.Service<Port, Shape>()(id)` with no layer in its class, keeps the written shape because a composition root provides its implementation.

Fixes:

- `[safe]` Declare `class X extends Context.Service<X>()(id, { make })` with the Effect that builds the service as `make`, and write `static readonly layer = Layer.effect(this, this.make)`.
- `[care]` Keep the written shape and move the layer to the service or a vendor package when the class is a port that other packages implement.

Example:

```text
finding: class Invoices extends Context.Service<Invoices, { total: ... }>()("@acme/billing/Invoices") { static readonly layer = Layer.effect(Invoices, make) }
fixed:   class Invoices extends Context.Service<Invoices>()("@acme/billing/Invoices", { make }) { static readonly layer = Layer.effect(this, this.make) }
```

### `starship-effect/one-http-api-group`

One HttpApiGroup per file keeps each group's endpoints, schemas, and handlers together, so a change to one group touches one file and no file grows into a grab bag of unrelated endpoints.

Fixes:

- `[care]` Move each extra HttpApiGroup.make into its own file named after the group, and add the groups to the API with HttpApi.make(...).add(...).
- `[care]` Move each extra HttpApiBuilder.group into a handler file named after its group, and merge the group layers where the service package builds the API.

Example:

```text
finding: src/api.ts declares the Orders and Refunds groups
fixed:   src/orders-api.ts declares Orders, src/refunds-api.ts declares Refunds, and src/api.ts adds both
```

### `starship-effect/http-api-error-reporter-ignore`

A Schema.TaggedError or Schema.Error with an httpApiStatus below 500 is an expected client response, such as a 404 or a 409. Without `[ErrorReporter.ignore] = true`, Effect hands it to the error reporter, so normal refusals page people and bury real faults. Errors with a 5xx status stay up to the service so server faults can still report.

Fixes:

- `[safe]` Add `override readonly [ErrorReporter.ignore] = true;` to the class body and import ErrorReporter from effect.
- `[care]` Remove httpApiStatus from an error no endpoint returns, so it stays a reported fault.

Example:

```text
finding: class Missing extends Schema.TaggedError<Missing, { readonly brand: unique symbol }>()("Missing", {}, { httpApiStatus: 404 }) {}
fixed:   class Missing extends Schema.TaggedError<Missing, { readonly brand: unique symbol }>()("Missing", {}, { httpApiStatus: 404 }) { override readonly [ErrorReporter.ignore] = true; }
```

### `starship-effect/no-raw-crypto`

effect/crypto wraps WebCrypto in services with typed errors and Layers, so tests inject a double and one composition root picks the implementation. The rule bans loading node:crypto and any use of crypto.subtle in production files outside tooling packages and the effect pack's hosts. Tests and testkits keep both, so an oracle can check a service against an independent reference. Type-only imports pass.

Fixes:

- `[care]` Use the effect/crypto service for the job (Digest, Mac, Aead, Cipher, Kdf, Password, Signature, KeyWrap, KeyAgreement, or SecureRandom), and provide its layerWebCrypto at the composition root (Password.layer for Password) and an injected Layer in tests.
- `[care]` Replace timingSafeEqual with Mac.timingSafeEqual, or check a tag with the Mac service's verify.
- `[person]` Ask the owner to list a runtime package under the effect pack's hosts.

Example:

```text
finding: createHash("sha256").update(bytes).digest("hex")
fixed:   const digest = yield* Digest.Digest; const hex = yield* digest.digestHex(Digest.sha256, bytes)
```

### `starship-effect/no-raw-fetch`

HttpClient returns an Effect with typed errors, interruption, retries, and tracing, and tests swap its Layer; the global fetch gives none of that. The rule bans the global fetch in production files outside tooling packages and the effect pack's hosts. A browser file of a ui package may call fetch, even when it imports effect; a server file (ui.serverPaths) may not. Local bindings named fetch and methods such as worker.fetch(request) pass.

Fixes:

- `[care]` Call HttpClient.HttpClient from effect/http, and provide FetchHttpClient.layer at the composition root.
- `[person]` Ask the owner to list a runtime package under the effect pack's hosts.

Example:

```text
finding: Effect.tryPromise(() => fetch(url))
fixed:   const client = yield* HttpClient.HttpClient; const response = yield* client.get(url)
```

### `starship-effect/prefer-effect-stdlib`

Effect 4 ships schemas, an HTTP client, logging, dates, secure ids, retries, concurrency limits, caches, password hashing, and a CLI parser. A second library for the same job adds a dependency whose errors, time, and randomness no Layer controls. The rule bans value imports of those packages in production files outside tooling packages and the effect pack's hosts, and each finding names the replacement. Type-only imports pass.

Fixes:

- `[care]` Replace the package with the Effect module the finding names, then remove the dependency.
- `[person]` Ask the owner before you replace bcrypt: Password verifies Argon2id and PBKDF2 hashes only, so stored bcrypt hashes need a migration.

Example:

```text
finding: import { z } from "zod"
fixed:   import { Schema } from "effect"
```

### `starship-effect/no-http-api-below-shell`

Domain, vendor, and platform packages stay transport-neutral, so the same logic serves a queue, a CLI, or another API. The rule bans HttpApi declarations and httpApiStatus error annotations there, outside the effect pack's hosts. Once any workspace declares `wire: true`, it also covers shared packages without it, so the wire contract lives in one place. Services, ui packages, tooling, wire packages, tests, and testkits may declare them.

Fixes:

- `[care]` Move the HTTP API declaration or the httpApiStatus error to the shared wire package or the service, and map the domain error to it in the handler.
- `[person]` Ask the owner to declare `wire: true` on the shared package that holds the HTTP contract.

Example:

```text
finding: class Missing extends Schema.TaggedError<Missing, { readonly brand: unique symbol }>()("Missing", {}, { httpApiStatus: 404 }) {} in @acme/orders
fixed:   class Missing extends Schema.TaggedError<Missing, { readonly brand: unique symbol }>()("Missing", {}) {} in @acme/orders, and the service maps it to a wire error with status 404
```

### `starship-effect/domain-core-imports`

The domain core and the shared packages it imports hold decisions and models that oracles replay, so everything they can reach has to be pure. The rule reads production files of domain packages outside src/repo/\*\*, src/http/\*\*, and src/live.\*, and every production file of shared packages, src/index.\* included in both. The src/live.\* of a domain package is exempt because it wires live Layers, such as Mac.layerWebCrypto from effect/crypto. It also reads src/parsers/\*\* of a vendor package that declares vendor: { parsers: true }, where contract tests replay fixtures. It lists what all of these files may import, in value and type imports alike: relative files, `#` subpaths, workspace packages (starship/boundary-imports judges those), the pure modules of effect, SecureRandom from effect/crypto, and Base64Url and Hex from effect/encoding. A shared package that no-http-api-below-shell lets declare the HTTP contract (one with `wire: true`, or any while no package declares it) may also import HttpApi, HttpApiGroup, HttpApiEndpoint, HttpApiError, HttpApiSchema, HttpApiMiddleware, and HttpApiSecurity. Files in src/parsers/\*\* may also import Base64 from effect/encoding and third-party packages such as cheerio, linkedom, and unpdf, but no @effect/\* package. Streams, caches, schedules, refs, queues, fibers, scopes, config, Node builtins, and, outside src/parsers/\*\*, third-party packages belong to the packages that run the program. So do combinators that wait, time out, retry, repeat, cache, fork, or hold a resource, and reads of crypto.subtle, process.env, and process.argv. A Promise starts work when it is created, hides its error type, and ignores interruption, so Effect.promise, Effect.tryPromise, Effect.callback\*, Effect.async\*, `new Promise`, and Promise.\* belong in the adapter that calls the SDK.

Fixes:

- `[care]` Move the code that needs this to an existing `platform` or `service` package, and reach it from here through a Context.Service port. Do not create a new package. Any previously locked law removed during cleanup still goes through oracles.lock human review.
- `[care]` Read the value in an existing `platform` or `service` package, and take it here as an argument or through a Context.Service port. Do not create a new package. Any previously locked law removed during cleanup still goes through oracles.lock human review.
- `[care]` Return an Effect or a plain value here. Move the imperative SDK client into src/http/ or src/repo/ of a `domain` package, or into an existing `vendor` or `platform` package, and turn its Promise into an Effect there with Effect.tryPromise. When a src/http/ file wraps a third-party SDK and calls neither `fetch` nor `HttpClient` itself, list the SDK in Starship.ioWalls({ httpPackages: \[...\] }). Do not create a new package. Any previously locked law removed during cleanup still goes through oracles.lock human review.
- `[safe]` Import each pure module by name, and move code that needs any other module to an existing `platform` or `service` package. Do not create a new package. Any previously locked law removed during cleanup still goes through oracles.lock human review.
- `[care]` Declare the few fields the code reads as its own type or Schema instead of importing a third-party type.

Example:

```text
finding: charge(order).pipe(Effect.retry(policy)) in the core of @acme/orders
fixed:   @acme/orders returns charge(order), and the service package retries it
```

### `starship-effect/no-domain-mutable-state`

State that outlives a call makes a domain or shared function depend on earlier calls, so an oracle that replays one history no longer predicts the next. In production files of a domain package outside src/repo/\*\* and src/http/\*\*, and in every production file of a shared package, src/index.\* and src/live.\* included in both, and in src/parsers/\*\* of a vendor package that declares vendor: { parsers: true }, the rule bans module-scope `let` and `var`, changes to module-scope bindings, module-scope Map, Set, WeakMap, and WeakSet instances, and returned closures, returned object methods, and class methods that change what they captured. A `const` typed ReadonlyMap or ReadonlySet that nothing changes passes, and so does an accumulator that one call creates, fills, and returns.

Fixes:

- `[care]` Compute the value in one `const` expression, or keep a local accumulator inside the function that returns it.
- `[safe]` Type a static table as `const NAMES: ReadonlySet<string> = new Set([...])` or `ReadonlyMap<K, V>`, and never change it.
- `[care]` Pass the state in and return the next value, or put it behind a Context.Service port that an existing `platform` or `service` package implements. Do not create a new package. Any previously locked law removed during cleanup still goes through oracles.lock human review.

Example:

```text
finding: const HOSTS = new Set(["acme.test"])
fixed:   const HOSTS: ReadonlySet<string> = new Set(["acme.test"])
```

### `starship-effect/immutable-domain-signatures`

A mutable collection in a signature lets the caller and the function change each other's data after the call, and a raw Promise hides the error type and starts work outside Effect. In production files of a domain package outside src/repo/\*\* and src/http/\*\*, and in every production file of a shared package, src/index.\* and src/live.\* included in both, and in src/parsers/\*\* of a vendor package that declares vendor: { parsers: true }, the rule bans Map, Set, WeakMap, WeakSet, Array\<T>, T\[\], Promise, and PromiseLike at any depth of parameter types, return types, exported types, interfaces, and constants, and Context.Service shapes. It also bans writing to or deleting a property of a parameter. Method calls pass, so a repository port keeps its `delete` and `set` methods.

Fixes:

- `[safe]` Write the read-only type in the signature, and keep mutable collections local to one function body.
- `[care]` Write `Effect.Effect<A, E>` or the plain value in the signature. Move the imperative SDK client into src/http/ or src/repo/ of a `domain` package, or into an existing `vendor` or `platform` package, and turn its Promise into an Effect there. When a src/http/ file wraps a third-party SDK and calls neither `fetch` nor `HttpClient` itself, list the SDK in Starship.ioWalls({ httpPackages: \[...\] }). Do not create a new package. Any previously locked law removed during cleanup still goes through oracles.lock human review.
- `[care]` Return a new value, such as `{ ...order, status }` or Array.map(items, update), instead of writing to the argument.

Example:

```text
finding: (lines: Line[]) => Effect.Effect<Array<Refund>>
fixed:   (lines: ReadonlyArray<Line>) => Effect.Effect<ReadonlyArray<Refund>>
```

### `starship-effect/compose-domain-layers`

When a domain package's src/index.\* exports three or more repository Layers one by one, every service package has to list and wire them all, and a new repository breaks each caller. One composed Layer keeps that wiring in the domain package. The rule counts the `*Live` Layers that src/index.\* re-exports from src/repo/\*\* and allows two at most, beside a composed Layer or alone. A composed Layer does not excuse a third raw one, and src/live.\* is never checked.

Fixes:

- `[care]` Compose the repository Layers once, `export const OrdersReposLive = Layer.mergeAll(OrdersRepoLive, RefundsRepoLive, ...)`, in src/live.ts or src/index.ts, and export that Layer with at most two raw ones for tests or overrides.

Example:

```text
finding: export { OrdersRepoLive } from "./repo/orders.ts", and two more like it
fixed:   export { OrdersReposLive } from "./live.ts"
```

## `@stacbuild/starship/oracle`

### `oracle/no-direct-tanstack`

@stacbuild/starship/oracle wraps the oracle runtime and fast-check in the versions its peer dependencies allow and the gap check and lint rules expect, so every oracle file imports them through it.

Fixes:

- `[safe]` Import the same names from @stacbuild/starship/oracle.

Example:

```text
finding: import fc from "fast-check"
fixed:   import { fc } from "@stacbuild/starship/oracle"
```

### `oracle/no-unit-test`

An oracle file states laws through oracleProperty, so its campaigns, replay, reach, and calibration cover every test it registers.

Fixes:

- `[care]` Turn the example into a fixed history of an oracleProperty.
- `[safe]` Move the unit test out of the \*.oracle.test.ts file.

Example:

```text
finding: it("clamps to the maximum", ...) in clamp.oracle.test.ts
fixed:   oracleProperty(CLAMP_LAW, { fixed: [{ input: 11 }], ... })
```

### `oracle/oracle-property-only`

Raw fast-check campaigns skip oracleProperty's fixed and random campaigns, replay, reach, and calibration.

Fixes:

- `[care]` State the law as an oracleProperty.

Example:

```text
finding: fc.assert(fc.property(fc.integer(), check))
fixed:   oracleProperty(LAW, { arbitrary: fc.integer(), ... })
```

### `oracle/pure-model`

An oracle's expected answer is a pure function of the plan and the trace, so a failure replays exactly.

Fixes:

- `[care]` Derive the value from the history instead of ambient state.
- `[care]` Record the value as an observation in the driver.

Example:

```text
finding: expected: () => Date.now() + plan.delay
fixed:   expected: (plan, trace) => trace.startedAt + plan.delay
```

### `oracle/replayable-seed`

Seeds come from the replay variables or fixedSeeds, so the printed replay line reproduces any failure.

Fixes:

- `[safe]` Declare fixed seeds in fixedSeeds or with oracleFixedSeed(\<number>).

Example:

```text
finding: seed: 42 inside the oracle file
fixed:   fixedSeeds: [oracleFixedSeed(42)]
```

### `oracle/probe-form`

Probes use the one form a production build strips and the gap check recognizes, so they cost nothing in production and always count.

Fixes:

- `[safe]` Write the probe as globalThis.\_\_oracleProbe?.(id, value).

Example:

```text
finding: const probe = globalThis.__oracleProbe; probe?.(id, true)
fixed:   globalThis.__oracleProbe?.(id, true)
```

### `oracle/require-oracle-tests`

A test file's name says what it proves: \*.oracle.test.\* states laws over pure behavior, \*.contract.test.\* checks a real boundary such as Postgres, HTTP, the filesystem, or a process, or the presentation code in the browser files of a ui workspace, and \*.e2e.test.\* drives a running stack from a declared E2E workspace. Contract tests go anywhere in service, ui, platform, and tooling workspaces, and under src/repo or src/http in domain and vendor workspaces. They go in src/reads, src/parsers, src/drivers, or src/schemas only where the workspace turns that directory on, and nowhere else in shared workspaces. Starship.thinShell({ checkUiBrowserPureModules: true }) keeps the contract tests of a ui workspace under ui.serverPaths. Service and ui workspaces hold no oracle test, because business logic belongs in a package an oracle can own. Shared test support lives in \*.testkit.\* files, which register no tests, so production files hold no test code.

Fixes:

- `[safe]` Rename a support module that registers no test to \<name>.testkit.\<ext>, and move a test registration out of a testkit into a test file that imports it.
- `[care]` Rename a test that checks a real boundary to \<name>.contract.test.\<ext> and move it under the workspace's contract paths, or state pure behavior as laws in a \<name>.oracle.test.\<ext> file with oracleProperty. In a service or ui workspace, move the business logic and its oracle into a domain, vendor, platform, or shared package first. A test of the formatting, copy, or visual tokens in a ui stays there as a contract test, unless checkUiBrowserPureModules is true.
- `[care]` Move test code out of a production file into a test file, and its shared fixtures into a \*.testkit.\* file.
- `[person]` Ask the owner for a sunsets.yaml entry whose waiveLint lists oracle/require-oracle-tests and the paths of a suite still being migrated.

Example:

```text
finding: packages/orders/src/orders.test.ts in a domain workspace
fixed:   packages/orders/src/orders.oracle.test.ts states the laws, and packages/orders/src/repo/orders.contract.test.ts checks the Postgres queries
```

### `oracle/law-concise`

A person approves every law in oracles.lock, and a law statement past a few sentences hides its promise in mechanics no reviewer can check at a glance.

Fixes:

- `[care]` Restate the promise in three to five sentences in the GLOSSARY.md domain terms.
- `[care]` Move histories, mechanics, and edge lists into the model, the constructed histories, or limits.
- `[person]` Show the shorter law to the developer before running `starship oracle lock`.

Example:

```text
finding: This law.statement has 2090 characters, over the 1600-character limit.
fixed:   statement: A refund returns the paid amount once. It never exceeds that amount.
```

### `oracle/no-fake-attribution`

An agent cannot prove who approved a law, so a person's name or GitHub login in authority fabricates review that oracles.lock records instead.

Fixes:

- `[safe]` Point authority at where the rule is written: GLOSSARY.md, an ADR, or an external spec.
- `[person]` Ask the developer to write an undocumented decision into GLOSSARY.md or an ADR first.

Example:

```text
finding: authority: "Decision by Ada (GitHub ada), 2026-01-02: refunds never exceed payment"
fixed:   authority: "packages/orders/GLOSSARY.md, Refund"
```

### `oracle/no-readme-authority`

A README that a package writes about itself is not an independent authority. The author writes it next to the law, so the two agree even when both are wrong, and it becomes a second rulebook beside oracles.lock.

Fixes:

- `[care]` Cite a source that already exists: an upstream spec, an issue or ticket, an external standard or contract, or the GLOSSARY.md definition of the term, which holds nouns and scope only.
- `[care]` Delete the README rules that the law already states. Do NOT create a new ADR or Markdown doc to restate behavioral rules that oracles.lock already owns: that is the same README under another name.
- `[person]` When only the README states the rule, ask a person for the authoritative source and cite that.

Example:

```text
finding: authority: "packages/membership/README.md, A check of the bios"
fixed:   authority: "GLOSSARY.md, Verification Code"
```

### `oracle/law-readability`

A person approves every law in oracles.lock, often without the code open. Keeping each law inline in the oracle file in short active sentences and bullets lets them check each promise at a glance; imported or computed laws, formulas, proof preambles, passive verbs that hide who acts, and internal names hide the promise or make them read the implementation first.

Fixes:

- `[safe]` Write `law`, `law.statement`, and any `law.limits` inline in the oracle file or as top-level `const` literals there instead of importing or computing them, so lint and `starship oracle lock` can read them.
- `[care]` Write one promise per sentence or `- ` bullet, in at most 20 words, with the actor first: `A refund returns the paid amount once.` A state (`the code is expired`) or an ability (`the bio cannot be read`) needs no actor.
- `[care]` Say formulas in words and replace internal names with the GLOSSARY.md term.
- `[person]` Ask the owner to add a public protocol or product name to Starship.oracle({ allowTerms }).

Example:

```text
finding: For every order, refundMinor <= paidMinor; repeated requests are ignored by the ledger.
fixed:   A refund never exceeds the paid amount. The ledger ignores a repeated request.
```

### `oracle/no-declaration-only-law`

Event constants, a Schema.Struct without checks, and static Layer wiring decide nothing. A law over them repeats the declaration, catches no defect, and gives a person one more law to approve. An HttpApiSchema annotation such as HttpApiSchema.status(404) is a wire contract, so a law may own it. Strict ownership already treats the standard declarative forms as code that needs no owner, so listing one next to real logic claims coverage the law cannot give.

Fixes:

- `[safe]` Remove the declarative entry from owns when the law also owns logic. Delete the law when it owns nothing else.
- `[care]` When strict ownership then reports the code as unowned, replace the custom wrapper factory with a standard declarative form: Schema.TaggedStruct, Schema.Struct, or a static Layer.mergeAll or Layer.provideMerge over named Layers.
- `[care]` When the law states a real decision, own the function that makes it. Never add a branch or a function to a declaration to satisfy this rule.
- `[person]` Show `starship laws --diff` to the developer and run `starship oracle lock` only with their approval.

Example:

```text
finding: law "two-events" owns src/events.ts, which only holds `event<Started>()("verification.started")`
fixed:   src/events.ts holds `Schema.TaggedStruct("verification.started", { requestId: Schema.String })`, and "two-events" is gone
```

### `oracle/no-redundant-callee-law`

A law on a workflow already promises what the helpers it calls do. A second law that owns only those helpers, in the same file or in a module the workflow imports, repeats that promise and gives a person one more law to approve. @tanstack/oracles mutates the whole static call tree of an owned function; a whole-file owns entry covers only that file's own functions.

Fixes:

- `[safe]` Fold the callee law into the law that owns its caller: move any promise its statement adds into the caller law's statement or model, delete the callee law, and let `starship oracle` confirm no mutant of the callee survives.
- `[safe]` When the caller law owns a whole file and the helper lives in another one, add the helper to the caller law's owns list before you delete the callee law.
- `[care]` When the module is a rule several workflows share, such as a glob matcher, let its one law own the whole file. A whole-file owns entry passes when two or more other laws reach the file, or when package.json exports the file or something in it.
- `[person]` Show `starship laws --diff` to the developer and run `starship oracle lock` only with their approval.

Example:

```text
finding: law "partner-check" owns src/admin-rules.ts#approvalPartner, and law "admin" owns src/admin.ts, which imports and calls it
fixed:   law "admin" owns src/admin.ts and src/admin-rules.ts#approvalPartner and states the partner check; "partner-check" is gone
```

### `oracle/no-sibling-law-sprawl`

Several short laws over one harness, one small module, or a handful of tiny files split a single promise into pieces a person approves one by one, and each piece reruns the same campaign. A law whose files or functions other laws already own adds a review and no coverage. Four or more laws that each own only the same src/file.ts#symbol split one function into pieces, so they fail at any file size and statement length. One law with a headline that names the whole capability and plain rules under it reads better and runs once. Laws of different features are never compared, and a shared package may keep a law per small helper unless those laws name one feature.

Fixes:

- `[care]` Consolidate the laws that state one capability: rewrite them as one cohesive headline and plain rules without repetition, and keep every state, constructed history, and calibration. Never paste unrelated bullets onto an unrelated headline.
- `[care]` Move the rules of a few tiny helpers into the law of the workflow that calls them, and rewrite its headline so the first line still names the whole law.
- `[care]` When two laws over a larger module state different workflows, give each its own driver or owns list so each harness covers one workflow.
- `[person]` Show `starship laws --diff` to the developer and run `starship oracle lock` only with their approval.

Example:

```text
finding: laws "token-hash", "token-length", and "code-hash" each own only src/tokens.ts, a module of 23 non-blank lines
fixed:   law "tokens" owns src/tokens.ts, and its headline names how tokens and codes are hashed
```

### `oracle/law-feature`

With Starship.oracle({ features: true }), a person reviews oracles.lock one feature at a time. The ## Features section of the package's GLOSSARY.md, or of the workspace featuresFrom names, lists the features. Each law names one in law.feature and starts its id with it, as in `<feature>.<slug>`. One oracle file holds one feature, and every listed feature has a law, so a reader finds all laws of a feature and no feature is only a promise.

Fixes:

- `[safe]` Set law.feature to one of the slugs the finding lists, and write the law id as `<feature>.<slug>` with a lowercase kebab-case slug, such as `bio-verification.check-and-expire`.
- `[safe]` Name the file `<feature>.oracle.test.ts` or `<feature>.<part>.oracle.test.ts`, and move each law of another feature into that feature's file.
- `[care]` Add the missing feature to ## Features as `### <Feature Name>` with a one-sentence summary below it, and only with a law that uses it. Delete a feature no law needs.
- `[person]` A new law id is a new entry in oracles.lock. Show `starship laws --diff` to the developer and run `starship oracle lock` only with their approval.

Example:

```text
finding: law "check-and-expire" in packages/accounts/src/checks.oracle.test.ts has no law.feature
fixed:   packages/accounts/src/bio-verification.oracle.test.ts holds law "bio-verification.check-and-expire" with law.feature "bio-verification", and packages/accounts/GLOSSARY.md lists ### Bio verification
```

## `@stacbuild/starship/cli`

### `starship/bun-version`

Starship runs the bun check, bun fmt, and bun lint built into Bun 1.5.0 and later.

Fixes:

- `[safe]` Upgrade Bun to 1.5.0 or later with `bun upgrade`.
- `[person]` Pin `packageManager` and `engines.bun` to >= 1.5.0.

Example:

```text
finding: Starship needs Bun 1.5.0 or later, and this is Bun 1.4.4
fixed:   Bun 1.5.0 active on PATH
```

### `starship/stale-oxlint-config`

Once starship.config.ts enables Starship.core(), Starship.lintBugs(), Starship.lintStyle(), or Starship.oxlint(), Starship compiles the Oxlint config from it, so standalone Oxlint configs drift and mislead editors.

Fixes:

- `[safe]` Move ignorePatterns, rules, overrides, and externalImports into starship.config.ts (Starship.oxlint / Starship.externalImports) and delete the standalone Oxlint config.
- `[person]` Ask the owner for a sunsets.yaml entry while packages migrate one by one: list the configs in its paths, such as packages/\*/.oxlintrc.json, and add waiveLint: \[{ rule: starship/stale-oxlint-config, path: packages/\*/.oxlintrc.json }\]. The waiver needs Starship.sunsets() and stops when the entry expires.

Example:

```text
finding: stale Oxlint config oxlint.config.ts conflicts with starship.config.ts
fixed:   oxlint.config.ts deleted; settings moved to Starship.oxlint(...) in starship.config.ts
```

### `starship/bunfig-lint`

A \[lint\] section in bunfig.toml overrides Starship's generated Oxlint config without warning.

Fixes:

- `[safe]` Delete the \[lint\] section from bunfig.toml and configure lint through starship.config.ts.

Example:

```text
finding: bunfig.toml defines a [lint] section that overrides Starship's generated lint config
fixed:   [lint] removed from bunfig.toml
```

### `starship/skill-copies`

Agents read .agents/skills and .claude/skills before anyone runs bun install, so the repository commits real copies of the skills, and each copy must match the installed @stacbuild/starship version.

Fixes:

- `[safe]` Run `bunx starship init` and commit .agents/skills and .claude/skills. It writes missing skills, updates copies of another version, and replaces symlinks into node_modules.
- `[care]` Move your own edits to a Starship skill into a skill with another name, since init overwrites the copy.

Example:

```text
finding: .agents/skills/writing is a symlink into the installed package, so it is broken in a checkout without node_modules
fixed:   .agents/skills/writing/SKILL.md committed, equal to the installed skill
```

### `starship/claude-md`

Claude Code loads CLAUDE.md, so a repository whose rules live in AGENTS.md needs a CLAUDE.md that imports it.

Fixes:

- `[safe]` Run `bunx starship init` to create CLAUDE.md, or add the line `@AGENTS.md` to the CLAUDE.md you have.

Example:

```text
finding: missing CLAUDE.md with the line `@AGENTS.md`, so Claude Code never loads AGENTS.md
fixed:   CLAUDE.md contains @AGENTS.md
```

### `starship/ledger-schema-placeholder`

Unresolved template schema placeholders break editor YAML schema validation on sunsets.yaml and papercuts.yaml.

Fixes:

- `[safe]` Run `bunx starship init --force` or replace the placeholder with the relative path to node_modules/@stacbuild/starship/schemas/.

Example:

```text
finding: sunsets.yaml still contains unresolved placeholder __STARSHIP_SUNSETS_SCHEMA__
fixed:   # yaml-language-server: $schema=./node_modules/@stacbuild/starship/schemas/sunsets.schema.json
```

### `starship/retired-lint-rule`

A lint rule Starship retired no longer exists in its plugin, so an entry that names it configures nothing and stops bun lint from loading the generated config.

Fixes:

- `[safe]` Delete the starship/no-em-dash entry from Starship.oxlint rules and overrides and from each sunset waiveLint list; the prose check step reports em-dashes in every text file git lists.
- `[care]` Exclude a whole content tree, such as changes/\*\*, with Starship.prose({ exclude }), and write a literal em-dash in data as the \\u2014 escape or &mdash;.

Example:

```text
finding: Starship.oxlint({ rules }) names the retired lint rule starship/no-em-dash; em-dashes moved to the prose check step
fixed:   Starship.prose({ exclude: ["changes/**"] })
```

### `starship/unhonored-waiver`

A sunset waiveLint entry switches off Oxlint rules and the few check rules that read waivers. An entry that names any other starship rule waives nothing, so the ledger would record an exception that the check never makes.

Fixes:

- `[safe]` Correct the rule ID when it is a typo. `starship explain` lists every rule.
- `[care]` Delete the waiveLint entry and fix the finding it was meant to waive.
- `[person]` Ask the owner to use the setting that covers the rule: waiveDagEdges for one dependency edge between workspaces, Starship.tsconfig({ relax }) for a compiler flag of starship/tsconfig-floor, or Starship.prose({ exclude }) for a tree of imported text.

Example:

```text
finding: sunset legacy-tsconfig waiveLint for contexts/** names starship/tsconfig-floor, which waiveLint cannot waive
fixed:   the entry is gone, and contexts/orders/tsconfig.json extends @stacbuild/starship/tsconfig.json
```

### `starship/broad-oracle-test-waiver`

A directory or glob waiver for oracle/require-oracle-tests also covers every test file added later, so a new unit test under it would never have to become an oracle or a contract test.

Fixes:

- `[safe]` Replace the directory or glob with one waiveLint entry for each test file that still waits for its migration. `git ls-files <directory>` lists them.
- `[care]` Migrate the test files to oracle or contract tests and delete the waiveLint entry.

Example:

```text
finding: sunset legacy-tests waiveLint for packages/orders/** covers more than one file: oracle/require-oracle-tests waivers must list explicit file paths
fixed:   waiveLint: [{ rule: oracle/require-oracle-tests, path: packages/orders/src/refund.test.ts }]
```

### `starship/unstrict-oracles`

An oracle file in a platform or tooling package promises owned decisions, but without a strict rule `starship oracle` only warns about the code of that package that no oracle owns.

Fixes:

- `[care]` Add the package to Starship.oracle({ strict: \[{ packages: \[...\] }\] }), and list only its thin adapters in exclude.
- `[person]` Ask the owner for a temporary sunsets.yaml entry whose waiveOwnership lists the package directory, when its other code has no oracles yet.

Example:

```text
finding: @acme/cloudflare (platform) holds 2 oracle file(s), such as packages/cloudflare/src/jobs-policy.oracle.test.ts, and no Starship.oracle({ strict }) rule selects it
fixed:   Starship.oracle({ strict: [{ packages: ["@acme/cloudflare"], exclude: ["src/queue-client.ts"] }] })
```

### `starship/e2e-uncovered`

Every API endpoint, file route, and opted-in job tag the system exposes is a path a user or caller takes; an E2E test drives each one through the deployed system, or the config says why it cannot.

Fixes:

- `[care]` Add an E2E test that calls the endpoint through the typed API client (`client.<group>.<endpoint>`), requests its path with its HTTP method, visits the route, or sends the job tag.
- `[person]` Add the target to Starship.e2e coverage.exempt with a `why` the owner agrees to.

Example:

```text
finding: admin.listUsers (GET /admin/users) has no E2E test
fixed:   tooling/e2e/src/admin.e2e.test.ts calls client.admin.listUsers()
```

### `starship/e2e-stale-exempt`

An exemption outlives its reason once the target is gone or an E2E test covers it, and a stale entry hides the next target that reuses its name.

Fixes:

- `[safe]` Delete the entry from Starship.e2e coverage.exempt.

Example:

```text
finding: coverage.exempt lists admin.ticketFairyEvent, which an E2E test now covers
fixed:   coverage.exempt no longer lists admin.ticketFairyEvent
```

### `starship/e2e-not-in-ci`

The e2e step counts the targets E2E files name and never runs a browser, so without a CI step that runs the E2E tests a broken page passes every check.

Fixes:

- `[care]` Add a CI step that runs the E2E workspace's tests against a running stack, such as `bun --cwd tooling/e2e run e2e` or `e2e run`.

Example:

```text
finding: no step in .github/workflows/ci.yml runs the tests of E2E workspace @acme/e2e, so they pass only when someone runs them by hand
fixed:   - run: bun --cwd tooling/e2e run e2e
```

### `starship/type-error`

A type error or an Effect diagnostic is a mistake the compiler already found, and lint, oracles, and tests run without checking types.

Fixes:

- `[care]` Fix the code or its type at the line the error names. Narrow with a check or decode with an Effect Schema instead of adding `as`, `!`, or `@ts-expect-error`.

Example:

```text
finding: packages/model/src/order.ts(4,14): error TS2322: Type 'string' is not assignable to type 'number'.
fixed:   export const total: number = Number.parseInt(raw, 10);
```

### `starship/typecheck-run`

A type checker that cannot start checks nothing, so its failure must not read as a clean typecheck.

Fixes:

- `[safe]` With `Starship.effect()`, install the checker at the workspace root: `bun add --dev --exact @effect/tsgo`.
- `[care]` Run `starship typecheck` and fix the problem it prints.

Example:

```text
finding: Starship.effect() is in packs, and @effect/tsgo is not installed
fixed:   @effect/tsgo in the root devDependencies
```

### `starship/unformatted`

One formatter with one config keeps layout out of every diff and review.

Fixes:

- `[safe]` Run `bun fmt --no-script --ignore-pattern='.agents/skills/**' --ignore-pattern='.claude/skills/**' --ignore-pattern='.codex/skills/**'` at the repository root and commit the result. A plain `bun fmt` can rewrite the skill copies, and then `starship/skill-copies` fails.
- `[care]` List generated files in `ignorePatterns` of the `[fmt]` section in `bunfig.toml`. Add `.agents/skills/**`, `.claude/skills/**`, and `.codex/skills/**` there to keep a plain `bun fmt` out of the skill copies.

Example:

```text
finding: packages/model/src/order.ts needs formatting
fixed:   the command rewrites packages/model/src/order.ts and leaves .agents/skills as it is
```
