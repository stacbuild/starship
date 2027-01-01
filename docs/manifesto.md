# Starship engineering manifesto

How we build software with Starship: why fast-moving, agent-assisted codebases
decay, how recurring failure modes share one root cause, how six pillars reverse
them, and the closed feedback loops that keep the system healthy over time.
See [reference/exports.md](reference/exports.md) for the package map and
[influences.md](influences.md) for primary sources.

---

## The core story: why separate problems are really one problem

In an agent-heavy codebase, almost every form of decay starts from one root
cause: **intent lives in prose instead of structure, types, and executable
specifications.**

Here is the chain reaction that plays out when intent is only prose:

1. **Weak boundaries let code leak everywhere.** When package roles and types do
   not enforce what kind of code lives where, business logic gets written inside
   HTTP handlers, background jobs duplicate it, domains query each other's
   database tables, ambient globals sneak into business rules, and temporary
   hacks spread across dozens of files.
2. **Missing executable specs create comment walls.** Because the system's real
   rules are not expressed as runnable contracts, engineers and agents write
   walls of inline JSDoc and explanatory comments to leave breadcrumbs for the
   next reader. When code changes and comments do not, stale prose derails
   future changes, and a single inline excuse (`// workaround for X`) becomes a
   permission slip that gets copied everywhere.
3. **Weak specs produce low-value tests.** Without clear domain invariants and
   clean service seams to test against, suites fill up with module mocks,
   repetitive example tests, config mirrors (*"assert timeout === 30s"*),
   tombstones (*"assert deleted job stays deleted"*), and tests proving Postgres
   or a cloud provider obeys its own manual. Test suites grow huge and slow
   while still missing real bugs.
4. **Prose rules create review noise, which creates *more* defensive code and
   flaky tests.** When automated reviewers check vague prose without a
   materiality bar, they treat minor nitpicks and speculative micro-races as
   merge blockers. Obedient agents appease those complaints with defensive shims
   and brittle race tests.
5. **Fear of breaking things locks in bad design.** Once tests are brittle and
   boundaries are tangled, lint warnings and awkward seams get hand-waved
   (*"turn that rule off, relax it in tests"*) instead of triggering a clean
   refactor.

**Starship reverses this entire chain** by pushing every constraint up the
inverted pyramid, from weakest (prose) to strongest:

```text
1. Declared Architecture & Effect    → makes wrong dependencies, hidden I/O & untyped failures impossible
2. Strict Static Checks              → catches bugs & sloppy patterns in seconds; prompts refactors
3. Executable Specs, Oracles & E2E   → proves domain laws, real UI/preview journeys, and prod health separately
4. Minimal Structured Context Plane  → one canonical home for non-code facts + schema-validated ledgers
5. High-Signal Code Review           → catches real ship-stoppers without nitpick appeasement
```

Starship is a **standalone, thin governance and enforcement layer** built as
one package, `@stacbuild/starship`, with independent modules (manifesto, templates, YAML/JSON schemas,
workspace DAG verifier, lint plugin, oracle contract checks, skills, and CLI). Starship enforces rules and boundaries; each host repository
keeps its own folder layout and runtime tools (test command, database
provider, E2E browser/device runner, preview deploys, and CI platform). The
Bun test harness in `@stacbuild/starship/testing` is optional.

---

## Pillar 1: declared architecture (`starship.config.ts` as dependency law)

### The problems we're solving

- **Undeclared package roles hide intent.** When pure models, wire DTOs,
  database plumbing, business domains, external vendor clients, and dev tooling
  all sit inside `packages/*` with no machine-readable role, neither humans nor
  agents can tell what is browser-safe, what is server infrastructure, and what
  is domain logic. Every new package requires maintaining manual allowlists in
  lint and CI configs.
- **Rigid folder hierarchies block adoption.** Forcing existing monorepos to
  move dozens of packages into nested bucket folders breaks git history and
  blocks incremental adoption, even though the folder path was only ever a proxy
  for each package's kind.
- **Business logic trapped inside transport handlers.** When domain workflows
  live inside HTTP route closures with HTTP status mappings baked in,
  background workers cannot reuse them and services start exporting internal files
  sideways.
- **Shared hotspots and cross-domain table snooping.** Putting every table in
  one monolithic schema file causes parallel merge collisions and lets any
  domain silently query another domain's tables. Duplicating connection pools
  across services wastes resources and prevents cross-store transactions.
- **External vendors mixed into domains.** Mixing third-party HTTP adapters and
  SDKs directly into a business domain breaks the moment a second domain or
  worker job needs that vendor, and makes it impossible to ban raw network/SDK
  calls inside business logic.
- **Browser vs. server cache and bundle leaks.** Mixing browser-shared pure
  logic with server code either leaks server dependencies into client bundles or
  busts frontend build caches on every backend query edit.
- **Global cross-cutting abstractions and stale shims.** Global read seams,
  hidden change-capture triggers, overloaded lookup tables, and temporary
  deploy-skew compatibility shims couple dead features to live hot paths long
  after they should have been deleted.

### How Starship solves it

Keep workspace directories clean and flat (`apps/*`, `packages/*`, `tooling/*`,
`infra/`, or whatever layout the repository prefers), and declare every
workspace's architectural kind once, in a root **`starship.config.ts`**
(`Starship.define({ workspaces, packs })`). Exact package names go under
`packages`, directory globs under `globs`; every discovered workspace matches
one entry, every entry matches a workspace, and no `package.json` carries a
`"starship"` block:

```text
kind: "service"   Deployable backend composition roots ONLY (APIs, workers, jobs)
kind: "ui"        Web and mobile frontends ONLY (ui: { serverPaths, allowServer } adds a thin server,
                  ui: { library: true } marks components that several apps share)
kind: "domain"    Transport-neutral server domains (Effect services + oracle files + GLOSSARY.md, optional db slice)
kind: "vendor"    External API clients + live adapters (optional db slice: a stateful vendor)
kind: "platform"  Runtime server foundations ONLY (database connection and schema slices, HTTP, mail, observability;
                  platform: { serviceOnly: true } keeps error reporters and worker runtimes out of domains)
kind: "shared"    Strictly browser-safe pure values, schemas, and wire contracts
kind: "tooling"   Dev, test, lint, CI, infrastructure, and release tooling ONLY
```

Packs add policy as plain data: `Starship.core()` (the kind matrix,
acyclicity, domain and vendor isolation, shared browser safety, the raw
`fetch` ban in domains, the UI and HTTP server framework ban below the shells,
zero prose comments, and test integrity),
`Starship.database({ package, schemaPrefix, runtimeSubpath, allowedSubpaths,
banOrmInShells })`, `Starship.effect({ hosts, banVendorTransport,
deterministicKinds })`, `Starship.ambientEnv({ envModules, allow })`,
`Starship.oracle({ testHarnesses, contractBoundaries, allowEmbeddedSqlite, strict, lock,
maxStatementChars, banFakeAttribution, maxWords, allowTerms })`, `Starship.ioWalls({ httpPackages,
adapters })` to tune the I/O walls, `Starship.e2e({ workspaces, allowImports,
coverage })` for a declared E2E workspace, `Starship.sunsets({ file })`,
`Starship.papercuts({ file })`, `Starship.context()`,
`Starship.fileSize({ budgets })` for line budgets by kind and by path,
`Starship.thinShell()` for the complexity, depth, and length caps and the
pure-module ban in `service` and `ui` workspaces, and
`Starship.rules([...])` for the repository's own deny rules by package name or
`{ kind: [...] }`. The [config reference](reference/config.md) gives every
option.

- **One policy engine, zero manual allowlists:** `@stacbuild/starship/core` compiles the
  config into one plain-JSON policy and judges every manifest edge
  (`@stacbuild/starship/dag` in `starship check`) and every import (`@stacbuild/starship/lint`,
  through `toOxlintConfig`) with the same evaluators. Every finding carries
  its rule's metadata; `starship explain <rule-id>` prints why the rule
  exists, its fixes ranked `[safe]`, `[care]`, and `[person]`, and an example.
  `starship dag` prints the live graph:
  - Dependencies point down: `service` -> `domain` | `vendor` -> `platform` ->
    `shared`, and `ui` -> ui library -> `shared`. Only `tooling`
    depends on a `service` or an app `ui`. A ui library
    (`ui: { library: true }`) depends only on `shared` packages and other ui
    libraries.
    `platform` and `shared` may use their own kind; `tooling` serves every kind
    from `devDependencies` and tests and never ships.
  - `shared` stays browser-safe: no `node:*` or `bun:*` outside tests.
  - `platform` holds runtime server foundations only. The database pack names
    one platform package that owns one connection, one `migrations/` history,
    and one schema subpath per `db` slice, so foreign keys stay cycle-free
    while each slice owner imports only its own slice. Only
    `service` and `ui` packages, Effect hosts, tooling, and tests open
    connections. Test harnesses stay in `tooling`.
  - `vendor` is the *only* kind allowed to call external HTTP APIs or
    third-party SDKs.
  - `domain` and `vendor` packages never use each other: only a service composes
    them, through ports the calling package declares. A **stateful vendor**
    (a `vendor` with `db`) owns its slice like a domain: it gets a
    `GLOSSARY.md` and the determinism rules, and passes the **Deletion Test**:
    deleting the package removes its tables and nothing else.
  - `domain` holds transport-neutral services shared cleanly by every service.
    Lint bans transport execution (`Effect.run*`), HTTP/worker/UI imports, raw
    `fetch`/vendor SDKs, and other slices' database schemas.
  - `service` and `ui` hold strictly thin shells. Lint bans ORM imports there
    outside tests, caps the complexity of every function, and rejects pure
    modules, so business logic cannot be smuggled out of `domain` packages. A
    `ui` package's browser files import `shared` and ui library packages only; its
    `ui.serverPaths` may also import what `ui.allowServer` lists.
  - Any workspace may declare `zones`, which keep its internal layers apart,
    and `allowedPaths`, the only paths its linted files outside tests may
    live under.
- **No temporary deploy-skew shims:** Keep one clean API composition root,
  prefer simple local queries over global cross-cutting read seams, design
  background jobs to be event-driven or batched (never unbatched fan-out or
  empty every-minute polling), and never add throwaway compatibility shims for
  brief backend-to-web deploy windows.

**Modules that enforce Pillar 1:** [`@stacbuild/starship/core`](reference/exports.md#core) (the
`starship.config.ts` schema, packs, policy evaluators, and rule metadata),
[`@stacbuild/starship/dag`](reference/exports.md#dag) (workspace DAG & acyclicity check in CI, `starship dag`
printer), and
[`@stacbuild/starship/lint`](reference/exports.md#lint) (per-kind import boundaries from the compiled policy,
locking each slice owner to its own schema subpath and keeping ORM imports out
of `service` and `ui` packages).

---

## Pillar 2: Effect-native design (explicit dependencies, typed failures, and determinism)

### The problems we're solving

- **Hidden dependencies force module mocking.** In plain async TypeScript,
  functions reach directly for global DB clients, `fetch`, `process.env`,
  `Date.now()`, and `Math.random()`. Testing them forces fragile `mock.module` /
  `vi.mock` patching, custom clock wrappers, and brittle test harnesses that
  break on every refactor.
- **Untyped exceptions hide failure modes.** Standard `throw` disappears from
  TypeScript signatures. Callers forget to handle domain refusals, catch
  `unknown` with fragile string checks, or accidentally turn real failures into
  silent `500`s.
- **Resource leaks and flaky timing.** Hand-rolled retries, timeouts, database
  pools, and background fibers leak across tests and wait on real wall-clock
  time.
- **Unvalidated data leaks `any` inward.** Without a single schema system at
  every boundary, raw JSON from HTTP, webhooks, environment variables, and
  vendor APIs gets cast with `as` and spreads unchecked shapes through the core.

### How Starship solves it

Effect 4 is the architectural foundation that makes every other pillar work
without bespoke scaffolding:

- **Ports-only I/O via `Context.Service` and `Layer`:** Every database, external
  vendor, queue, secret, clock, and random source is an explicit Effect service
  tracked in the `R` type channel (`Effect<A, E, R>`). Composition happens once
  at the edge (`kind: "service"` and `kind: "ui"`), so `domain` packages stay pure and
  transport-neutral, `mock.module` is never needed, and swapping a live vendor
  adapter for a stateful vendor oracle is a single `Layer` replacement.
- **Concrete services infer, ports declare:** A concrete service builds itself,
  so it lets Effect infer its shape from `make`
  (`class X extends Context.Service<X>()(id, { make })` with
  `static readonly layer = Layer.effect(this, this.make)`), and each method
  signature lives once, beside its code. An abstract port that a service or
  another package implements writes its shape
  (`Context.Service<Port, Shape>()(id)`) and holds no layer in its class. A
  `domain` or `vendor` package declares each database or HTTP port this way in
  its core, and the adapter exports the live `Layer` (Pillar 3). The
  `starship-effect` skill teaches both forms and overrides the service example
  in Effect's own `AGENTS.md`.
- **Typed failure contracts via `Schema.TaggedError`:** Every domain refusal is
  a first-class value in the `E` type channel, handled exhaustively with
  `Effect.catchTag` / `Effect.catchTags`. A domain service's Effect interface
  and error union *are* its transport-free contract, with zero
  translation layer and zero error-string matching.
- **Built-in determinism and structured concurrency:** `Clock` / `TestClock`,
  `Random`, `Schedule`, `Scope`, and fiber interruption eliminate real-time
  sleeps, custom held-clock rigs, and leaked connections. Every test runs on a
  controlled clock starting at `0`.
- **Schema at every boundary:** Effect `Schema` parses untrusted external inputs
  (HTTP payloads, vendor responses, env config, YAML ledgers, `package.json`
  manifests) once at the edge and generates JSON Schemas directly from the same
  TypeScript definition, eliminating `as` casts and duplicate schema files.
  Domain and wire models are `Schema.Opaque` over `Schema.Struct`, never
  `Schema.Class`, and each HTTP API group lives in its own file.
- **Compiler-enforced Effect hygiene (`@effect/tsgo`):** Every Effect diagnostic
  (unhandled errors, missing requirements, unexecuted effects, miswired layers,
  and API suggestions) fails CI automatically.

**Modules that enforce Pillar 2:** [`@stacbuild/starship/effect`](reference/exports.md#effect) (`@effect/tsgo` base
tsconfig, the `starship-effect` skill, and the `starship-effect/*` lint rules:
`no-effect-run` for `Effect.run*`, `ManagedRuntime.make`, and web handler
builders outside services, ui packages, tooling, the effect pack's `hosts`, and tests;
`no-ambient-time-or-random` for ambient `Date`, `Math.random`, and `crypto`
randomness; `domain-core-imports`, `no-domain-mutable-state`, and
`immutable-domain-signatures` for a pure, stateless `domain` core and `shared` package;
`compose-domain-layers` for one composed Layer per `domain` package;
`no-schema-class`; `no-service-constructor-imports`;
`prefer-effect-match`; the manual `_tag` rules; `prefer-inferred-service`;
`one-http-api-group`; `http-api-error-reporter-ignore`; and `no-vendor-transport`, which `banVendorTransport: false` turns off) wired into
[`@stacbuild/starship/lint`](reference/exports.md#lint).

---

## Pillar 3: strict, refactor-first static checking

### The problems we're solving

- **Slow, fragmented lint toolchains.** Stacking legacy ESLint runtimes and
  plugins adds dependency weight and slows down every edit loop.
- **Hand-waving lint warnings breeds rot.** Turning rules off or relaxing them
  in tests (*"too noisy right now"*) teaches agents sloppy shortcuts (`as`, `!`,
  `Record<string, unknown>`, `console.log`, positional JSX arrays, spreading
  class instances) that hide real bugs and get copied into production code.
- **Unconstrained agents weaken unit and E2E tests.** Without static guardrails,
  agents commit `.skip`/`.only`, mock internal modules with `mock.module`, wait
  on real timers or `waitForTimeout`, mask flakes with `retries`, inspect source
  files with regexes, or introduce ambient `new Date()`/`Math.random()`
  nondeterminism.
- **Tautological tests restate the code.** A spy asserting it was called, a
  snapshot of whatever the code printed, or markup rendered and grepped in a
  unit test passes on any behavior the author wrote, so it checks no rule.
- **I/O leaks into logic, and logic hides in adapters.** A domain file that
  opens the database or calls `fetch` cannot be owned by a pure oracle, and an
  adapter directory that strict ownership skips becomes a place to park
  decisions no oracle checks.

### How Starship solves it

- **One fast native linter, zero ESLint:** Run `bun lint` in Oxlint mode with
  type-aware checking and `--doctor` (failing the build if any configured rule
  is silently skipped), alongside strict TypeScript (`strict`,
  `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess`) and `@effect/tsgo`.
- **Strict everywhere (production AND tests, zero `console.*` anywhere):**
  - Keep correctness, consistency, and anti-slop rules enabled uniformly across
    both production code and tests (`curly`, `array-type`,
    `consistent-type-specifier-style`, `no-namespace`,
    `numeric-separators-style`, `no-unsafe-type-assertion`,
    `no-non-null-assertion`, `no-misused-spread`, `react/jsx-key`, `no-console`,
    and `quality/*`).
  - One uniform style means agents write idiomatic code on the first pass by
    following surrounding patterns.
  - **Treat lint and type failures as refactor prompts, never as nuisances to
    suppress:**
    - Spreading a class instance fails `no-misused-spread` → model wire DTOs as
      plain structs or encode explicitly at the boundary.
    - Positional JSX arrays fail `react/jsx-key` → build typed table/list
      components with explicit columns and stable row keys.
    - `console.*` fails `no-console` everywhere → use structured `Effect.log*`
      in services and explicit stdout/stderr streams or Effect `Console` in CLI
      scripts, so any stray debug print anywhere is caught immediately.
    - Unsafe casts in tests fail `no-unsafe-type-assertion` → use typed clients
      and `Schema` decoders so tests catch contract drift at compile time.
- **Starship lint plugin (driven by the workspace table `toOxlintConfig`
  compiles from `starship.config.ts`):**
  - **Test integrity:** ban `mock.module`/`vi.mock`, real timers, reading `.ts`
    source files in tests, and inline lint disables in tests; enforce native
    test correctness rules (`no-disabled-tests`, `no-focused-tests`,
    `expect-expect`, `no-conditional-expect`, `valid-expect`) and seeded
    property randomness. `starship/no-vitest` bans Vitest imports in every
    file, so all tests run on Bun.
  - **Anti-tautology:** in every test file and every `*.testkit.*` module,
    `starship/no-test-doubles` bans spy and mock functions (`spyOn`, `vi.fn`,
    `jest.fn`, and the rest, resolved by import binding so Effect's
    `Layer.mock` stays legal) and call-count matchers such as
    `toHaveBeenCalledWith`; `starship/no-snapshot-tests` bans snapshot
    matchers; `starship/no-dom-render-tests` bans `react-dom/server`,
    `@testing-library/*`, `jsdom`, `happy-dom`, and the other DOM renderers.
    A test checks outcomes through fake `Layer`s with real state, and a
    view's decisions move into a pure view-model an oracle owns.
  - **Test kinds:** every test file names its kind (`*.oracle.test.*`,
    `*.contract.test.*`, or `*.e2e.test.*`) and sits where its workspace kind
    allows it (`oracle/require-oracle-tests`, Pillar 4). Production files
    import no test file or testkit (`starship/no-test-imports`).
  - **Determinism:** ban ambient `new Date()`, `Date.now()`, `Math.random()`,
    and raw randomness (`crypto.randomUUID`, `crypto.getRandomValues`,
    `crypto.subtle.generateKey`, and the `node:crypto` random and key
    generators) in `domain`, `shared`, and `vendor` packages and every
    `platform` package outside the effect pack's `hosts`, and ban lenient
    `Date.parse` and `new Date(string)` there outside tests (use Effect
    `Clock`, `DateTime`, and `Random`; hashes, HMACs, ciphers, and signature
    checks stay allowed).
  - **Cohesive files:** `no-junk-drawer-files` bans grab-bag module names
    (`types`, `helpers`, `utils`, `common`, `misc`, `shared`, `stuff`) and
    numbered part splits, and `file-size` holds each file to a line budget by
    kind (350 in shells, 50 in their entry files, 500 elsewhere) or to the one
    the `fileSize` pack gives its path, counting only lines that hold code. The
    `starship-architecture` skill shows where the split goes: by domain noun,
    or pure logic apart from I/O adapters.
  - **Two-way I/O walls:** I/O lives only in adapters, and adapters hold only
    I/O. The walls run by default in every `domain`, `vendor`, and `shared`
    workspace, on production files:
    - **Lock A** (`starship/io-imports`): in a `domain` or `vendor` package,
      only `src/repo/**` value-imports the database set (the
      `Starship.database` package, SQL drivers, ORMs, and Effect SQL), and
      only `src/http/**` value-imports the HTTP set (Effect and
      `@effect/platform` HTTP clients, `undici`, `axios`, `ky`, and the
      packages `Starship.ioWalls({ httpPackages })` adds) or uses `fetch`,
      `XMLHttpRequest`, or `WebSocket`. A `shared` package reaches no
      database, HTTP, file system, network, process, Bun, or Cloudflare
      module at all. Lock A passes `import type`, which carries no I/O. No
      workspace except `tooling` exports a database module under its own name
      (`starship/no-db-reexport`), and Lock A counts a package that still does
      as part of the database set.
    - **Vendor drivers** (`starship/driver-io`): a `vendor` that declares
      `vendor: { drivers: true }` keeps Playwright and web-protocol code in
      `src/drivers/**`, where HTTP passes, the database fails, and every file
      reaches a browser or HTTP.
    - **Page scripts** (`starship/page-script-isolation`): a
      `*.page-script.{ts,mts,cts}` file runs in a remote browser page, so it
      uses native browser APIs and imports only types and other page scripts.
      It lives in a `platform` or `tooling` package, or in `src/http/**` or
      turned-on `src/drivers/**` of a `vendor`.
    - **Core to adapters** (`starship/adapter-imports`): in a `domain` or
      `vendor` package, only the adapters, `src/index.ts`, and `src/live.ts`
      import `src/repo/**`, `src/http/**`, or turned-on `src/drivers/**`, and
      no core or oracle file reaches them through its own `src/index.ts` or
      `src/live.ts`. Types count: `import type` and `typeof import(...)` fail
      as a value import does, so a type both sides use lives in the core. The
      core declares an abstract port, the adapter exports its live `Layer`,
      `src/live.ts` composes the live Layers, and `src/index.ts` re-exports the
      result for the shell to provide. Every test file but a contract test or
      a testkit is held too, so an oracle provides an in-memory `Layer`.
    - **Lock B1** (`starship/adapter-io`): every file under `src/repo/**`
      reaches the database set, and every file under `src/http/**` reaches
      the HTTP set or another `vendor` workspace, so pure code cannot hide in
      an adapter directory.
    - **Lock B2** (`starship/adapter-branches`): each adapter function has at
      most 6 branch points and each adapter file at most 12 (`if`, `?:`, a
      `case` with a test, loops, `&&`, and `||`; a nested function counts on
      its own). `Starship.ioWalls({ adapters: {
      maxBranches, maxFileBranches } })` tunes the caps. A decision past the
      cap moves into a pure module an oracle owns.

    Strict oracle ownership leaves out exactly the adapters that pass B1 and
    B2 (Pillar 4), so the walls decide what no oracle has to own.
  - **Thin shells:** no oracle owns a `service` or `ui` workspace, so
    `Starship.thinShell()` leaves nothing there to own. `starship/thin-shell`
    caps each function's cognitive complexity (8 in `service` and in `ui`),
    Oxlint's `max-depth` caps its nesting (2), `starship/max-lines-per-function`
    caps its length (60 lines, or 100 when it returns JSX), and
    `starship/no-pure-modules-in-shell` sends a `service` or `ui.serverPaths`
    module that exports functions but reaches no I/O, Effect service, `platform`
    package, runtime global, or UI out of the shell. Presentation formatting,
    copy, and visual tokens stay in the browser files of `ui`, which the rule
    checks only with `checkUiBrowserPureModules: true`. Simplify a flagged
    function or split a private helper in the same file first. Move what remains
    by concern: a business rule to `domain`, observability and retries to
    `platform`, and a rule two or more workspaces use to `shared`.
  - **Effect hygiene, per-kind boundaries, sunset quarantine, and zero prose
    comments** enforced in the same fast pass; the `prose` check step bans
    em-dashes in every text file git lists, code included.
  - **A strict tsconfig floor and no dead code:** `starship check` holds every
    workspace tsconfig to the strict flags and reports files no entry reaches
    and exports no module imports.

**Modules that enforce Pillar 3:** [`@stacbuild/starship/lint`](reference/exports.md#lint) (Oxlint type-aware runner
with `--doctor`, the bug, style, and test-integrity layers, the
anti-tautology rules, `no-test-imports`, `no-prose-comments`,
`no-junk-drawer-files`, `consistent-type-definitions`, `file-size`, the I/O walls (`io-imports`,
`no-db-reexport`, `adapter-imports`, `adapter-io`, `adapter-branches`, `driver-io`),
`page-script-isolation`, `oracle-purity`, `thin-shell`,
`max-lines-per-function`, `no-pure-modules-in-shell`, and sunset quarantine)
together with
[`@stacbuild/starship/effect`](reference/exports.md#effect)
(Effect lint rules and `@effect/tsgo`), [`@stacbuild/starship/tsconfig`](reference/exports.md#tsconfig)
(the strict presets and floor), and [`@stacbuild/starship/deadcode`](reference/exports.md#deadcode)
(dead files and unused exports).

---

## Pillar 4: executable specs, oracles, and honest verification

### The problems we're solving

- **Real bugs hide behind green example tests.** Hand-written example tests only
  check the few scenarios the author thought of; boundary inputs (e.g., all
  calculated shares rounding to zero) and concurrent interleavings (e.g., two
  actors editing the same record simultaneously) slip straight past them.
- **Blurring business-logic tests, boundary tests, and real E2E breaks all
  three.** Putting domain rules into browser tests swells E2E into hundreds of
  slow, flaky runs; skipping real E2E lets broken SSR, auth cookies, routing,
  Worker bindings, and UI interactions ship; hitting live third parties on
  every PR turns external hiccups into merge blockers.
- **A generic test name hides what the test proves.** Nothing tells a reader
  whether a `*.test.ts` file states a law, checks a real database, or drives a
  browser, so domain rules collect in example tests beside the I/O they never
  touch, and fixture modules named like tests run as empty suites.
- **Test suites bloat into expensive dead weight.** Without invariant-first
  discipline, permanent suites accumulate four low-value categories:
  1. **Change-detector mirrors and tombstones:** tests that *only* break on an
     intentional edit or assert a deleted feature stays gone (actively tricking
     agents into reverting deliberate changes).
  2. **Provider, database, OS, or SDK self-tests:** tests verifying Postgres
     enforces `UNIQUE`/`FK`/`CHECK`, a cloud edge enforces rate limits, or a
     standard library obeys its own docs.
  3. **Speculative multi-fault micro-races:** brittle synthetic fault injections
     written to appease review nitpicks.
  4. **Write-once fixture piles and one-off migration tests** left in the
     forever suite long after they served their purpose.

### How Starship solves it

Every test file names its **kind** in its file name, and the kind decides
what the file may prove and where it may live. Each host repository runs its
own stack and tools; Starship governs the file grammar, the placement, and the
lint rules:

| File | Proves | Runs under |
| :--- | :--- | :--- |
| `*.oracle.test.*` | Laws over pure behavior, against an independent model | `starship oracle` only |
| `*.contract.test.*` | Our code against a real boundary: Postgres, HTTP, the file system, a process, a Worker runtime; or the presentation code in the browser files of a `ui` | the host's ordinary test command |
| `*.e2e.test.*` | Real user journeys against a running stack, from a declared E2E workspace | the host's E2E runner |
| `*.testkit.*` | Nothing: fixtures, models, drivers, and fakes that tests share | never run, never mutated |

Any other test name (`*.test.ts`, `*.spec.ts`, `*_test.ts`) is a finding.

An oracle runs its code once for each generated history and mutant, thousands
of times in all, so no database runs behind it. `starship/oracle-purity` fails
an oracle whose imports reach a database engine, client, or driver at any
depth, and `starship oracle` exits 2 when one opens a database or looks up a
name. SQL, triggers, and row security belong in `*.contract.test.*` files. A
package whose product is a client-side SQLite store opts in with
`Starship.oracle({ allowEmbeddedSqlite })`.
`oracle/require-oracle-tests`, on whenever `Starship.oracle()` is in `packs`,
places each kind by workspace kind:

| Workspace | `*.oracle.test.*` | `*.contract.test.*` | `*.e2e.test.*` |
| :--- | :--- | :--- | :--- |
| `shared` | anywhere | never, except under `src/schemas/**` when it turns them on | never |
| `domain`, `vendor` | anywhere | only under `src/repo/**` and `src/http/**`, in a `domain` under `src/reads/**` when it turns them on, and in a `vendor` under `src/parsers/**` or `src/drivers/**` when it turns them on | never |
| `service` | never | anywhere | never |
| `ui` | never | anywhere; only under `ui.serverPaths` with `checkUiBrowserPureModules: true` | never |
| `platform`, `tooling` | anywhere | anywhere | never |
| an E2E workspace `Starship.e2e()` lists | never | never | anywhere |

The same rule rejects a testkit that registers a test, and a test runner
import or a `test`, `it`, or `describe` registration in a production file of
any kind but `tooling` (the `testHarnesses` packages stay exempt). A migration
that cannot rename every file in one PR stages the rest with a sunset
`waiveLint` entry for `oracle/require-oracle-tests`.

1. **Oracles (`*.oracle.test.*` files beside the code they own, in any
   workspace but a `service`, a `ui`, or an E2E workspace), written with
   `@stacbuild/starship/oracle`:**
   - **Laws:** each `oracleProperty` states one human-approved law (its `law`:
     a statement in plain rules, the authority behind it, and its limits) and
     the production code it `owns`. Agents propose laws; only a human adopts or
     changes one. `oracle/law-concise` keeps each statement short enough to
     review at a glance (1600 characters, or `maxStatementChars`), and
     `oracle/no-fake-attribution` rejects a person's approval stamp
     (`Decision by <name> (GitHub <login>)`) in `authority`, since an agent
     cannot prove who approved a law. `oracle/no-readme-authority` rejects a
     `README.md` of the repository there, and
     `oracle/no-declaration-only-law` rejects a law, or an entry of its
     `owns`, over code that decides nothing, such as an event constant. `oracle/law-readability`
     holds statements to short active sentences and bullets.
     `oracle/no-redundant-callee-law` rejects a law that owns only helpers
     another law's code already calls anywhere in the package, and
     `oracle/no-sibling-law-sprawl` rejects several short laws over one
     harness, over code another law owns, over one function, or over a few tiny
     files.
   - **The law lock:** with `Starship.oracle()`, `oracles.lock`
     holds the reviewed copy of every law (`id`, package, `statement`, and
     `limits`). `starship check` fails with a word diff whenever an oracle
     file's laws differ from it, and `starship laws --diff` prints the
     pending laws by layer and package, each statement in full. Only `starship oracle lock`, run with a
     human's explicit approval of that diff, rewrites the lock, so every
     change to what the code must do reaches a person. The lock is the single
     human gate: an agent finishes the feature and its oracles, stops once with
     the diff and concrete examples, and locks the laws itself once approved.
   - **Independent model:** a pure function, reference structure, transition
     table, or step function computes the expected observation from the plan
     alone. It never imports or mirrors production's machinery, and lint
     (`oracle/pure-model`) bans ambient time, randomness, and timers in it.
   - **Histories, driver, and check:** fast-check (`fc`) generates legal
     histories, including call sequences and data-driven schedules
     (`scheduleFrom`) on a controlled clock (`runOracleEffect`). Constructed
     histories enter every declared state on every run. The driver calls the
     real entry point (with Effect `Layer` fakes at external boundaries and
     isolated real Postgres where the host provides them) and records
     observations, and the check compares them with the model at each
     checkpoint. Fixed-seed and random campaigns run together, and every
     failure prints its replay line.
   - **Mandatory calibrations:** every law carries a wrong answer (a corrupted
     trace or a mutant driver) that the check must reject under that law.
   - **The gap check:** `starship oracle` mutates the owned code and reruns the
     owning oracles on each mutant. It fails on any failing oracle, failing
     calibration, unreached declared state, or surviving mutant. There are no
     equivalent mutants and no waivers: a survivor is a missing history,
     observation, or law, or dead code. External vendors are modeled as
     stateful Effect `Layer`s in their `vendor` packages.
   - **Strict ownership, derived from kind:** `starship oracle` fails a
     `shared`, `domain`, or `vendor` package on any mutant in code no oracle
     owns. In a `domain` or `vendor` package it leaves out each adapter file
     under `src/repo/**` or `src/http/**` that passes Lock B1 and Lock B2
     (Pillar 3), computed on every run with the same predicate lint uses, so
     a stowaway or an over-cap adapter is owned even when lint is skipped.
     A `*.page-script.*` file under `src/http/**` passes both locks. A `vendor`
     also leaves out `src/parsers/**` with `vendor: { parsers: true }` and
     `src/drivers/**` with `vendor: { drivers: true }`, a `domain` leaves out
     `src/reads/**` with `domain: { reads: true }`, and a `shared` package
     leaves out `src/schemas/**` with `shared: { schemas: true }`. Contract
     tests check those directories instead.
     `platform` and `tooling` packages opt in through
     `Starship.oracle({ strict })` rules or `--strict-ownership`, and a rule's
     `exclude` paths hold only thin I/O adapters; a rule that selects any
     other kind fails the config. In an excluded file, a surviving mutant
     fails the run only when an `owns` entry names its code or when it is
     authored. A staged
     migration leaves paths out through a sunset's `waiveOwnership`, which
     retires with the entry, and `oracles-review` reports a widened `exclude`
     or a decision moved into an adapter.
   - **Five skills** hold agents to the discipline: `oracles-explore` (an
     interactive session: probe real code, agree on laws, build the first oracle), `oracles-design` (law,
     model, histories, driver, check, evidence, and gap closure, oracle first),
     `oracles-review`, `oracles-evaluate-review` (a lossless ledger of review
     findings), and `oracles-setup`.
2. **Contract tests (`*.contract.test.*`, at the boundary they check):**
   - A contract test checks our code against the real boundary it sits on:
     queries against an isolated real Postgres, an HTTP adapter against a
     local server, a CLI against the file system and a child process. Every
     other boundary stays an Effect `Layer` fake.
   - `starship/contract-boundary` requires each contract file in a `service`,
     `ui`, `domain`, `vendor`, or `shared` workspace to value-import a boundary
     module (the database or HTTP set, `node:fs`, `node:child_process`,
     `node:net`, Bun I/O, `cloudflare:test`, `miniflare`, `wrangler`,
     `@stacbuild/starship/testing/postgres`, or a harness listed in
     `Starship.oracle({ contractBoundaries })`), directly
     or through one testkit it imports. A contract file with no boundary is
     an oracle in disguise: its rules belong in laws. `platform` and
     `tooling` are exempt, since their boundary is an SDK, a host runtime,
     or the toolchain itself.
   - The browser files of a `ui`, everything outside `ui.serverPaths`, keep
     their presentation formatting, copy, and visual tokens, so a contract test
     there checks those instead of a boundary. It imports a browser production
     file of its own workspace, directly or through one testkit, loads no file
     under `ui.serverPaths`, and reaches no database. With
     `Starship.thinShell({ checkUiBrowserPureModules: true })` that code leaves
     `ui`, and every `ui` contract test sits under `ui.serverPaths` and reaches
     a real boundary.
   - Four directories follow their own rule, each in a package that turns it on. Under
     `src/parsers/**` with `vendor: { parsers: true }`, a contract test runs a
     parser on saved fixtures and reaches no database or HTTP, and
     `starship/require-parser-tests` fails a parser no such test imports.
     Under `src/drivers/**` with `vendor: { drivers: true }`, a value import
     of Playwright, Patchright, or Puppeteer is a boundary too. Under
     `src/schemas/**` with `shared: { schemas: true }`, a contract test decodes
     and encodes fixtures with a schema (`starship/require-schema-tests`), and
     `starship/schema-module-only` keeps business functions out. Under
     `src/reads/**` with `domain: { reads: true }`, it runs a read model on
     fixtures or on the package's own `db` slice
     (`starship/require-read-tests`). A read model imports the core, and the
     core never imports it.
3. **Real-runtime E2E (`*.e2e.test.*` in a `tooling` workspace that
   `Starship.e2e({ workspaces })` lists, e.g. `tooling/e2e`):**
   - Runs a real browser or device (`e2e`, `agent-device`) against a
     **real deployed PR preview** (or a single-command local stack during
     development) to prove real user journeys across UI, HTTP API, background
     workers, and migrated DB branches.
   - **PR lane (vendor-isolated, `Proven` gate):** seeds synthetic DB fixtures
     directly so no external third-party seller is reached, enforces `retries:
     0`, bans arbitrary sleeps, uses semantic locators, and captures trace +
     video + screenshots for every run.
   - **Live vendor lane (targeted runs):** same harness hitting real
     third-party sandboxes when explicitly testing external integrations.
   - Lint holds the workspace to those rules: `starship/e2e-no-retries`
     (every `retries`, `retry`, or `repeats` is `0`),
     `starship/e2e-no-blind-sleeps` (no `waitForTimeout`, `Bun.sleep`, or
     `setTimeout` promise; `expect.poll` and `locator.waitFor()` stay legal),
     and `starship/e2e-no-internal-imports` (no `domain`, `vendor`, `service`,
     or `ui` import, and the database package only through `allowImports`, for
     seeding). Real timers are allowed there, and the anti-tautology rules
     still apply.
   - With `coverage`, `starship check` lists every endpoint of the wire
     package's `HttpApiGroup`s and every file route, and fails on each one no
     E2E file or E2E testkit reaches, unless `exempt` names it with a reason.
   - Because Oracles prove domain rules and pure UI state machines in seconds,
     E2E stays focused on real assembled user journeys and rendered DOM/device
     behavior (like dark-mode toggles, focus return, hydration, drag-and-drop,
     and flows across frontends) without asserting brittle CSS tokens.
4. **Testkits (`*.testkit.*`):** fixtures, histories, models, drivers, and
   fakes that several test files share. `bun test` never discovers them and
   `starship oracle` never mutates them. They may import test runners and
   `expect` but register no test, and no production file outside `tooling`
   imports them (`starship/no-test-imports`). File-size budgets,
   `allowedPaths`, and file-name rules treat them as tests.
- **Post-deploy canaries:** a tiny check against production URLs right after
  release proves edge routing, DNS, secrets, DB bindings, and queues came up
  healthy. The host runs it from its infrastructure or E2E workspace, under
  the same kind grammar.
- **Four hard bans across every permanent test suite:** no change-detector
  mirrors or tombstones (keep only structural/security *tripwires* that catch
  accidental mistakes); no testing providers/Postgres/OS/SDKs; no speculative
  multi-fault micro-races; no `mock.module` (Effect `Layer`s only). The
  anti-tautology rules (Pillar 3) add no spies, no snapshots, and no DOM
  render tests. One-off migration backfills and large case matrices run on
  the PR and are never committed. A flaky test is a fault to fix or delete,
  never retry around.

**Modules that enforce Pillar 4:** [`@stacbuild/starship/core`](reference/exports.md#core) (the test-file
grammar, the placement matrix, and kind-derived strict ownership),
[`@stacbuild/starship/oracle`](reference/exports.md#oracle) (the oracle runtime
facade over `@tanstack/oracles`, the `starship oracle` gap check, the `oracle/*`
lint rules with `require-oracle-tests`, the law lock that `starship check`
compares with `oracles.lock` and only `starship oracle lock` rewrites, and the
five oracle skills), [`@stacbuild/starship/lint`](reference/exports.md#lint)
(the four hard test bans, the anti-tautology rules, `contract-boundary`,
`no-test-imports`, and the E2E rules), and
[`@stacbuild/starship/sunset`](reference/exports.md#sunset)
(`waiveOwnership`). Each host repository owns its actual test, Postgres, E2E,
and post-deploy runtimes.

---

## Pillar 5: zero prose comments and the 5-surface context plane

### The problems we're solving

- **Inline comments rot and spread workarounds.** Inline narration and JSDoc
  essays go stale the moment code changes, fooling readers and agents into
  trusting outdated prose. Inline `// temporary` excuse comments act as
  permission slips that spread across the codebase.
- **Temporary scaffolding accumulates silently.** Tooling workarounds, temporary
  allowlists, and pre-drop database columns pile up indefinitely when nothing
  tracks when they become obsolete.
- **Unplanned friction disappears or turns into hacks.** When agents hit a
  confusing API, stale doc, or broken script, they silently work around it
  instead of surfacing it for a structural fix.
- **Parallel documentation trees drift.** Separate mirrored doc trees go out of
  sync whenever code moves or is deleted.

### How Starship solves it

Enforce **zero inline prose comments in source files** (allowing only mechanical
compiler and formatter directives such as `@ts-expect-error` and
`prettier-ignore`, with no free-form quirk loophole; `starship lint` passes
`--no-inline-config`, so an `oxlint-disable` comment turns nothing off) and enforce **plain,
human-sounding engineering prose** across docs and chat (deterministic prose
linting for em-dashes, chatbot residue, negative parallelism, inflated verbs,
and hype words, paired with a short `writing` skill for structure and voice).
Give every category of knowledge **one dedicated, stronger home** surfaced
directly in the lint error message:

| What used to live in comments | Its one canonical home | How it stays fresh & enforced |
| :--- | :--- | :--- |
| **Narration / tautology** | **Deleted** (use clear types & names) | Zero maintenance |
| **Domain behavior & business rules** | Oracle files (`*.oracle.test.ts`: each `oracleProperty`'s `law`, model, and calibrations) + DB `CHECK`/`UNIQUE` + Effect schemas | Executed, calibrated, and mutation-checked by `starship oracle` |
| **Architecture, wiring & vocabulary** | Root `AGENTS.md` (≤150L) · `CONTEXT-MAP.md` (≤100L) · root `GLOSSARY.md` for shared terms · co-located `GLOSSARY.md` (≤300L, nouns and scope only) in every `domain` and stateful `vendor` · on-demand `docs/adr/` | Deleting a domain deletes its `GLOSSARY.md`; `starship check` verifies line caps, live links, and a map row and `GLOSSARY.md` for every `domain` and stateful `vendor`, rejects every other Markdown file, and rejects a package glossary that redefines a root term |
| **Planned temporary scaffolding** | **`sunsets.yaml`** (schema-validated YAML + generated JSON Schema; never hot-loaded into normal prompts) | Managed via the `sunsets` skill; checked uncached in CI on every run (`semver`, `command`, `expires`, orphan check, `quarantine: true`) |
| **Unplanned friction / API traps** | **`papercuts.yaml`** (schema-validated YAML + generated JSON Schema) | Written via the `log-papercut` skill; schema-checked in CI; triaged regularly into real fixes |
| **External platform/runtime quirks** | **Test description + assertion** (or the vendor's oracle `Layer`s) | Removing a workaround immediately fails a test explaining *why* it is needed |
| **Work history / "why we changed X"** | **Git history and the PR and agent session records the host keeps** | Queried on demand; never pollutes live code |

**Modules that enforce Pillar 5:** [`@stacbuild/starship/lint`](reference/exports.md#lint) (`no-prose-comments` +
`quarantine: true` import blocker), [`@stacbuild/starship/context`](reference/exports.md#context) (starter templates,
`writing` skill for docs & chat, and `starship check` for required files, line
caps, live relative links, a map row and `GLOSSARY.md` for every `domain` and
stateful `vendor`, no stray Markdown or redefined root term, and mechanical prose linting, with `no-em-dash` over every
text file git lists), [`@stacbuild/starship/sunset`](reference/exports.md#sunset) (`sunsets.yaml` Effect Schema
+ generated JSON Schema, `sunsets` skill, uncached CI trigger/expiry/orphan
checker), [`@stacbuild/starship/papercut`](reference/exports.md#papercut) (`papercuts.yaml` Effect Schema + generated JSON
Schema, `log-papercut` skill, schema check, `triage`), and [`@stacbuild/starship/cli`](reference/exports.md#cli)
(`starship init`, `starship check`, `starship dag`, `starship explain`,
`starship typecheck`, `starship lint`, `starship oracle`, `starship oracle lock`, `starship schemas`,
and `starship papercut triage`; see the [CLI reference](reference/cli.md)).

---

## Pillar 6: high-signal, low-noise code review

### The problems we're solving

- Automated reviewers re-mine untouched files on follow-up rounds, resurrect
  previously dismissed findings, weaponize prose docs as zero-harm merge
  blockers, exhaust model quota on per-bullet validation, and pressure author
  agents into adding defensive shims and flaky race tests.

### How Starship solves it

- **Explicit ship-stopper materiality bar:** Separate wide finding from strict
  filtering. Block merges only for real ship-stoppers (money, access/privacy,
  lasting data corruption, broken live contracts, silent job/deploy failures,
  weakened checks) and explicitly exclude recurring noise classes (short
  auto-expiring leftovers, brief deploy skew, speculative multi-fault chains).
  Written docs require a verified verbatim quote *and* still obey the
  materiality bar.
- **Structural follow-up scoping:** On Round 2+, strip the full PR diff from
  both prompt and disk. Require every defect to distinguish `caused_by`
  (`file:line` in diff) from `where` (symptom) and filter new findings strictly
  on `caused_by` in the changes since the prior round, catching broken indirect
  callers without re-mining untouched files.
- **Stable defect IDs, cross-round memory, and round cap:** Assign stable IDs
  (`R1.D1`), persist dismissed/set-aside/resolved decisions across rounds and
  merges of `main`, suppress closed defects unless `caused_by` changes, and cap
  automatic fix rounds at 2.
- **Warm author authority and tamper-proof no-push dismissals:** Keep local
  pre-PR review report-only so the warm author agent triages with full context.
  Allow false positives to be dismissed without a push via structured code
  citations checked by **`main`'s copy** of a fast, zero-install judge over code
  CI reads directly from git (`git show <head>:<file>`) on cheap metered
  decision APIs, never self-validating on fallback and never failing open.
- **Because Pillars 1 to 5 enforce architecture, Effect seams, style, types, and
  domain laws mechanically**, review stays thin, cheap, and focused purely on
  real risk.

**No Starship module enforces Pillar 6 yet.** A host repository applies
these rules (materiality filter, Round 2+ `caused_by` scoping, stable defect
IDs and cross-round memory, code-grounded no-push dismissals, and
strong-model calibration audits) in its own review skill or review bot.

---

## The closed loops: how Starship keeps itself clean over time

Static rules alone decay if nothing closes the feedback loop. Starship runs five
continuous loops:

1. **The Sunset Loop (planned workarounds → guaranteed retirement)** ([`@stacbuild/starship/sunset`](reference/exports.md#sunset) + [`@stacbuild/starship/lint`](reference/exports.md#lint) + [`@stacbuild/starship/cli`](reference/exports.md#cli))
   - *Enter:* Any deliberate temporary workaround goes through the `sunsets`
     skill into schema-validated `sunsets.yaml` with `paths`, `trigger`
     (`semver`, `command`, or `state`), `expires`, `remove`, `owner`, and
     optional `quarantine: true`.
   - *Contain:* `quarantine: true` blocks any new imports of those paths in lint
     so workarounds cannot spread.
   - *Fire and hand back:* Uncached `starship check` runs on every CI verify.
     Orphaned paths fail immediately; a satisfied `semver` or `command` trigger
     or passed `expires` date fails CI and **hands the decision back to the
     human owner** (retire now using `remove`, or explicitly extend `expires`;
     agents must never silently bump `expires`). A deploy from `main` reports
     a due sunset as a warning (`--warn-due`), so a hotfix never waits on it.
   - *Exit:* Workaround and its `sunsets.yaml` entry are deleted together in the
     same PR.

2. **The Papercut Loop (unplanned friction → structural upgrade)** ([`@stacbuild/starship/papercut`](reference/exports.md#papercut) + [`@stacbuild/starship/cli`](reference/exports.md#cli))
   - *Capture:* Whenever an agent hits unexpected friction (confusing API, stale
     doc, missing guardrail, broken script), it uses the `log-papercut` skill to
     record one concise, schema-validated entry in `papercuts.yaml` and moves on
     with its task.
   - *Validate:* `starship check` enforces valid YAML, strict schema, and unique
     IDs on every PR (open papercuts never block feature PRs).
   - *Triage and upgrade:* Periodic `starship papercut triage` groups recurring
     hits by `area` and pushes the fix **up the inverted pyramid**
     (redesign the API, add a lint rule, improve a doc/template), then removes
     the resolved entries.

3. **The Refactor-First Static Loop (lint/type signal → clean code)** ([`@stacbuild/starship/lint`](reference/exports.md#lint) + [`@stacbuild/starship/effect`](reference/exports.md#effect) + [`@stacbuild/starship/dag`](reference/exports.md#dag))
   - `starship check` runs the strict typecheck with `@effect/tsgo`, the format
     check, workspace DAG checks, and `starship lint` in seconds across both production and test code. Violations trigger
     clean refactors rather than rule exceptions, keeping one uniform style that
     agents imitate on the first pass.

4. **The Verification Loop (human law → continuous proof → safe refactors)** ([`@stacbuild/starship/oracle`](reference/exports.md#oracle) + [`@stacbuild/starship/lint`](reference/exports.md#lint) + [`@stacbuild/starship/dag`](reference/exports.md#dag))
   - Human-owned oracle laws, generated campaigns, mandatory per-law
     calibrations, the `starship oracle` gap check (no surviving mutants),
     DB-constraint checks, and preview E2E proof
     verify observable behavior continuously, freeing agents
     to refactor internals aggressively without fear of silent regressions.
   - The law lock closes the loop on the laws themselves: `starship check`
     fails when an oracle file's laws differ from `oracles.lock`, and only
     `starship oracle lock`, run after a human approves the printed diff,
     rewrites it. Agents refactor code freely; a change to what the code must
     do always passes through a person.

5. **The Review Calibration Loop (low noise → no silent drift)** (the host repository's review tooling; no Starship module yet)
   - Tracking pushes/PR, send-backs/PR, and dismissals/PR alongside a periodic
     strong-model audit of accepted dismissals and dropped findings ensures low
     review noise never hides real defects; any real miss gets promoted into a
     lint rule, oracle invariant, or filter calibration.
