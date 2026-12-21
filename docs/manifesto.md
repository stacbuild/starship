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
keeps its own folder layout and runtime tools (test runner, Postgres/Neon
harness, E2E browser/device runner, preview deploys, and CI platform).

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
  background workers cannot reuse them and apps start exporting internal files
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
kind: "app"       Deployable composition roots and UI ONLY (ui: { serverPaths, allowServer } on browser apps)
kind: "domain"    Transport-neutral server domains (Effect services + oracle files + CONTEXT.md, optional db slice)
kind: "vendor"    External API clients + live adapters (optional db slice: a stateful vendor)
kind: "platform"  Runtime server foundations ONLY (database connection and schema slices, HTTP, mail, observability)
kind: "shared"    Strictly browser-safe pure values, schemas, and wire contracts
kind: "tooling"   Dev, test, lint, CI, infrastructure, and release tooling ONLY
```

Packs add policy as plain data: `Starship.core()` (the kind matrix,
acyclicity, domain and vendor isolation, shared browser safety, the raw
`fetch` ban in domains, zero prose comments, and test integrity),
`Starship.database({ package, schemaPrefix, runtimeSubpath, allowedSubpaths,
banOrmInApps })`, `Starship.effect({ hosts, banVendorTransport,
deterministicKinds })`, `Starship.ambientEnv({ envModules, allow })`,
`Starship.oracle({ testHarnesses, strict, lock, maxStatementChars,
banFakeAttribution })`, `Starship.sunsets({ file })`,
`Starship.papercuts({ file })`, `Starship.context()`,
`Starship.fileSize({ budgets })` for per-path line budgets,
`Starship.thinShell({ budgets: [{ maxBranches, paths }] })` for per-function
branch budgets in I/O shells, and `Starship.rules([...])` for the repository's
own deny rules by package name or `{ kind: [...] }`. The
[config reference](reference/config.md) gives every option.

- **One policy engine, zero manual allowlists:** `@stacbuild/starship/core` compiles the
  config into one plain-JSON policy and judges every manifest edge
  (`@stacbuild/starship/dag` in `starship check`) and every import (`@stacbuild/starship/lint`,
  through `toOxlintConfig`) with the same evaluators. Every finding carries
  its rule's metadata; `starship explain <rule-id>` prints why the rule
  exists, its fixes ranked `[safe]`, `[care]`, and `[person]`, and an example.
  `starship dag` prints the live graph:
  - Dependencies point down: `app` -> `domain` | `vendor` -> `platform` ->
    `shared`. `platform` and `shared` may use their own kind; `tooling` serves
    every kind from `devDependencies` and tests and never ships.
  - `shared` stays browser-safe: no `node:*` or `bun:*` outside tests.
  - `platform` holds runtime server foundations only. The database pack names
    one platform package that owns one connection, one `migrations/` history,
    and one schema subpath per `db` slice, so foreign keys stay cycle-free
    while each slice owner imports only its own slice. Only apps, Effect hosts,
    tooling, and tests open connections. Test harnesses stay in `tooling`.
  - `vendor` is the *only* kind allowed to call external HTTP APIs or
    third-party SDKs.
  - `domain` and `vendor` packages never use each other: only an app composes
    them, through ports the calling package declares. A **stateful vendor**
    (a `vendor` with `db`) owns its slice like a domain: it gets a
    `CONTEXT.md` and the determinism rules, and passes the **Deletion Test**:
    deleting the package removes its tables and nothing else.
  - `domain` holds transport-neutral services shared cleanly by every app.
    Lint bans transport execution (`Effect.run*`), HTTP/worker/UI imports, raw
    `fetch`/vendor SDKs, and other slices' database schemas.
  - `app` holds strictly thin composition roots and UI. Lint bans ORM imports
    in apps outside tests so business logic cannot be smuggled out of `domain`
    packages. A UI app's browser files import `shared` packages only; its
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
of apps).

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
  at the edge (`kind: "app"`), so `domain` packages stay pure and
  transport-neutral, `mock.module` is never needed, and swapping a live vendor
  adapter for a stateful vendor oracle is a single `Layer` replacement.
- **Concrete services infer, ports declare:** A concrete service builds itself,
  so it lets Effect infer its shape from `make`
  (`class X extends Context.Service<X>()(id, { make })` with
  `static readonly layer = Layer.effect(this, this.make)`), and each method
  signature lives once, beside its code. An abstract port that the app or
  another package implements writes its shape
  (`Context.Service<Port, Shape>()(id)`) and holds no layer in its class. The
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
builders outside apps, tooling, the effect pack's `hosts`, and tests;
`no-ambient-time-or-random` for ambient `Date`, `Math.random`, and `crypto`
randomness; `no-schema-class`; `no-service-constructor-imports`;
`prefer-effect-match`; the manual `_tag` rules; `prefer-inferred-service`;
`one-http-api-group`; and the opt-in `no-vendor-transport`) wired into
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
    property randomness.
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
    numbered part splits, and `file-size` holds each path to the line budget
    the `fileSize` pack gives it, counting only lines that hold code. The
    `starship-architecture` skill shows where the split goes: by domain noun,
    or pure logic apart from I/O adapters.
  - **Thin shells:** `starship/thin-shell` caps the branch points (`if`, `?:`,
    a `case` with a test, loops, `&&`, and `||`; never `??`) of each function
    under the paths a `Starship.thinShell({ budgets: [{ maxBranches, paths }] })`
    budget names. Shells such as `src/http/` and `src/repo/` sit outside strict
    oracle ownership, so a decision there is one no oracle checks; the rule
    pushes it into a pure module an oracle owns.
  - **Effect hygiene, per-kind boundaries, sunset quarantine, and zero prose
    comments** enforced in the same fast pass; the `prose` check step bans
    em-dashes in every text file git lists, code included.
  - **A strict tsconfig floor and no dead code:** `starship check` holds every
    workspace tsconfig to the strict flags and reports files no entry reaches
    and exports no module imports.

**Modules that enforce Pillar 3:** [`@stacbuild/starship/lint`](reference/exports.md#lint) (Oxlint type-aware runner
with `--doctor`, the bug, style, and test-integrity layers,
`no-prose-comments`, `no-junk-drawer-files`, `file-size`, `thin-shell`, and
sunset quarantine) together with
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
- **Blurring business-logic tests, real E2E, and production smoke breaks all
  three.** Putting domain rules into browser tests swells E2E into hundreds of
  slow, flaky runs; skipping real E2E lets broken SSR, auth cookies, routing,
  Worker bindings, and UI interactions ship; hitting live third parties on
  every PR turns external hiccups into merge blockers.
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

Separate verification cleanly into **three distinct layers**, where each host
repository runs its own stack/tools and Starship governs the contracts, schemas,
and lint rules:

1. **Oracles (`*.oracle.test.ts` files beside the code they own, in `domain`,
   `vendor`, `shared` model packages, and complex interactive UI state
   machines), written with `@stacbuild/starship/oracle`:**
   - **Laws:** each `oracleProperty` states one human-approved law (its `law`:
     a "For every ..." statement, the authority behind it, and its limits) and
     the production code it `owns`. Agents propose laws; only a human adopts or
     changes one. `Starship.oracle({ maxStatementChars })` turns on
     `oracle/law-concise`, which keeps each statement short enough to review
     at a glance, and `Starship.oracle({ banFakeAttribution: true })` turns on
     `oracle/no-fake-attribution`, which rejects a person's approval stamp
     (`Decision by <name> (GitHub <login>)`) in `authority`, since an agent
     cannot prove who approved a law.
   - **The law lock:** with `Starship.oracle({ lock: {} })`, `oracles.lock`
     holds the reviewed copy of every law (`id`, package, `statement`, and
     `limits`). `starship check` fails with a word diff whenever an oracle
     file's laws differ from it. Only `starship oracle lock`, run with a
     human's explicit approval of that diff, rewrites the lock, so every
     change to what the code must do reaches a person.
   - **Independent model:** a pure function, reference structure, transition
     table, or step function computes the expected observation from the plan
     alone. It never imports or mirrors production's machinery, and lint
     (`oracle/pure-model`) bans ambient time, randomness, and timers in it.
   - **Histories, driver, and check:** fast-check (`fc`) generates legal
     histories, including call sequences and data-driven schedules
     (`scheduleFrom`) on a controlled clock (`useOracleClock`). Constructed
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
   - **Strict ownership:** a `Starship.oracle({ strict })` rule, or
     `--strict-ownership`, also fails the run on code no oracle owns. A rule
     selects packages by `kind` or name, and its `exclude` paths hold only
     thin I/O adapters (`src/repo/`, `src/http/`) that map data; Starship
     still judges every mutant an oracle reaches there. Business decisions
     stay in pure modules an oracle owns, and `oracles-review` reports a
     widened `exclude` or logic moved into an excluded path.
   - **Five skills** hold agents to the discipline: `oracles-explore` (probe
     real code, propose laws, build the first oracle), `oracles-design` (law,
     model, histories, driver, check, evidence, and gap closure, oracle first),
     `oracles-review`, `oracles-evaluate-review` (a lossless ledger of review
     findings), and `oracles-setup`.
2. **Real-runtime E2E (a `tooling` workspace, e.g. `tooling/e2e`):**
   - Runs a real browser or device (`e2e`, Playwright, `agent-device`) against a
     **real deployed PR preview** (or a single-command local stack during
     development) to prove real user journeys across UI, HTTP API, background
     workers, and migrated DB branches.
   - **PR lane (vendor-isolated, `Proven` gate):** seeds synthetic DB fixtures
     directly so no external third-party seller is reached, enforces `retries:
     0`, bans arbitrary sleeps, uses semantic locators, and captures trace +
     video + screenshots for every run.
   - **Live vendor lane (targeted runs):** same harness hitting real
     third-party sandboxes when explicitly testing external integrations.
   - Because Oracles prove domain rules and pure UI state machines in seconds,
     E2E stays focused on real assembled user journeys and rendered DOM/device
     behavior (like dark-mode toggles, focus return, hydration, drag-and-drop,
     and cross-app flows) without asserting brittle CSS tokens.
3. **Post-deploy production smoke (the infrastructure workspace or a production E2E config):**
   - Tiny live canary hitting production URLs right after release to prove
     edge routing, DNS, secrets, DB bindings, and queues came up healthy.
- **Four hard bans across every permanent test suite:** no change-detector
  mirrors or tombstones (keep only structural/security *tripwires* that catch
  accidental mistakes); no testing providers/Postgres/OS/SDKs; no speculative
  multi-fault micro-races; no `mock.module` (Effect `Layer`s only). One-off
  migration backfills and large case matrices run on the PR and are never
  committed. A flaky test is a fault to fix or delete, never retry around.

**Modules that enforce Pillar 4:** [`@stacbuild/starship/oracle`](reference/exports.md#oracle) (the oracle runtime
facade over `@tanstack/oracles`, the `starship oracle` gap check, the `oracle/*`
lint rules, the law lock that `starship check` compares with `oracles.lock` and
only `starship oracle lock` rewrites, and the five oracle skills) and
[`@stacbuild/starship/lint`](reference/exports.md#lint) (the four hard test bans). Each host
repository owns its actual test, Postgres, E2E, and smoke runtimes.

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
| **Architecture, wiring & vocabulary** | Root `AGENTS.md` (≤150L) · `CONTEXT-MAP.md` (≤100L) · single `GLOSSARY.md` · co-located `CONTEXT.md` (≤300L) in every `domain` and stateful `vendor` · on-demand `docs/adr/` | Deleting a domain deletes its `CONTEXT.md`; `starship check` verifies line caps, live links, and a map row and `CONTEXT.md` for every `domain` and stateful `vendor` |
| **Planned temporary scaffolding** | **`sunsets.yaml`** (schema-validated YAML + generated JSON Schema; never hot-loaded into normal prompts) | Managed via the `sunsets` skill; checked uncached in CI on every run (`semver`, `command`, `expires`, orphan check, `quarantine: true`) |
| **Unplanned friction / API traps** | **`papercuts.yaml`** (schema-validated YAML + generated JSON Schema) | Written via the `log-papercut` skill; schema-checked in CI; triaged regularly into real fixes |
| **External platform/runtime quirks** | **Test description + assertion** (or the vendor's oracle `Layer`s) | Removing a workaround immediately fails a test explaining *why* it is needed |
| **Work history / "why we changed X"** | **Git history and the PR and agent session records the host keeps** | Queried on demand; never pollutes live code |

**Modules that enforce Pillar 5:** [`@stacbuild/starship/lint`](reference/exports.md#lint) (`no-prose-comments` +
`quarantine: true` import blocker), [`@stacbuild/starship/context`](reference/exports.md#context) (starter templates,
`writing` skill for docs & chat, and `starship check` for required files, line
caps, live relative links, a map row and `CONTEXT.md` for every `domain` and
stateful `vendor`, and mechanical prose linting, with `no-em-dash` over every
text file git lists), [`@stacbuild/starship/sunset`](reference/exports.md#sunset) (`sunsets.yaml` Effect Schema
+ generated JSON Schema, `sunsets` skill, uncached CI trigger/expiry/orphan
checker), [`@stacbuild/starship/papercut`](reference/exports.md#papercut) (`papercuts.yaml` Effect Schema + generated JSON
Schema, `log-papercut` skill, schema check, `triage`), and [`@stacbuild/starship/cli`](reference/exports.md#cli)
(`starship init`, `starship check`, `starship dag`, `starship explain`,
`starship lint`, `starship oracle`, `starship oracle lock`, `starship schemas`,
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
   - Strict typecheck, `@effect/tsgo`, workspace DAG checks, and `starship lint`
     run in seconds across both production and test code. Violations trigger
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
