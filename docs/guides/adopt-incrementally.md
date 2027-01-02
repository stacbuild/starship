# Adopt Starship incrementally

An existing repository can adopt Starship one rung at a time and keep its folder layout. The rungs
below follow the order `starship next` walks, from the ledgers up through architecture, static
checks, oracles, and context docs. Every step ends with `starship check` passing, so it can merge
on its own. A greenfield repository can take most rungs in its first
commit with `Starship.core()`, which turns on `boundaries`, `tsconfig`, `lintBugs`, `lintStyle`,
`deadCode`, `testing`, and `prose` at their defaults.

| # | Rung | On when | Skipped when |
| :--- | :--- | :--- | :--- |
| 1 | `sunsets` | `Starship.sunsets()` is in `packs` | never |
| 2 | `papercuts` | `Starship.papercuts()` is in `packs` | never |
| 3 | `kinds` | some workspace has a kind other than `tooling` | the repository has one workspace |
| 4 | `ui` | every `ui` workspace with server files and a UI framework declares `ui` | no `ui` workspace has both |
| 5 | `database` | `Starship.database()` is in `packs` | no workspace depends on a database client |
| 6 | `ambientEnv` | `Starship.ambientEnv()` is in `packs` | every workspace is `tooling` |
| 7 | `tsconfig` | `Starship.tsconfig()` or `Starship.core()` | never |
| 8 | `lintBugs` | `Starship.lintBugs()` or `Starship.core()` | never |
| 9 | `lintStyle` | `Starship.lintStyle()` or `Starship.core()` | never |
| 10 | `deadCode` | `Starship.deadCode()` or `Starship.core()` | never |
| 11 | `testing` | `Starship.testing()` or `Starship.core()` | never |
| 12 | `effect` | `Starship.effect()` is in `packs` | no `package.json` lists `effect` |
| 13 | `effect-transport` | `Starship.effect()` is in `packs` without `banVendorTransport: false` | no `vendor` workspace, or no Effect |
| 14 | `fileSize` | `Starship.fileSize()` is in `packs` | never |
| 15 | `thinShell` | `Starship.thinShell()` is in `packs` | no workspace is kind `service` or `ui` |
| 16 | `oracle` | `Starship.oracle()` is in `packs` | never |
| 17 | `oracle-first-law` | a workspace other than a `service` or `ui` holds a `*.oracle.test.*` file | never |
| 18 | `oracle-strict` | `strict` is non-empty, or a `shared`, `domain`, or `vendor` workspace exists | never |
| 19 | `oracle-lock` | `Starship.oracle()` is in `packs` without `lock: false` | never |
| 20 | `oracle-law-hygiene` | `Starship.oracle()` sets neither `maxStatementChars` nor `banFakeAttribution` to `false` | never |
| 21 | `e2e` | `Starship.e2e()` is in `packs` | no E2E workspace and no `service` or app `ui` workspace |
| 22 | `prose` | `Starship.prose()` or `Starship.core()` | never |
| 23 | `context` | `Starship.context()` is in `packs` | never |

`Starship.rules`, `Starship.oxlint`, `Starship.externalImports`, `zones`, and `allowedPaths` are
never rungs: they tailor the policy to the repository.

## Let `starship next` walk the ladder

Run `bunx starship next` and do what it prints, then run it again. It fixes setup first, stops at
a human gate, and ranks the failing findings into clusters, so each run names one cluster to fix.
Once every enabled step passes, it names the first missing rung in the table above, with the
comment-free snippet to add to `starship.config.ts`, the skill to read, and the command that
verifies it. The `fileSize` snippet sizes its budget from today's largest file, so that rung
passes the moment it lands. The `thinShell` snippet takes the default caps, so its findings are the
decisions that still have to leave the shells.

An agent loops `bunx starship next` until it exits 0 and stops at every `HumanGate`. The `oracle`
rung turns the lock on, so once an oracle states a law, `next` stops at the lock gate. There the
agent prints `bunx starship laws --diff` verbatim and asks for approval. Once a human approves, the
agent runs `bunx starship oracle lock` itself and resumes the loop. The [CLI reference](../reference/cli.md#next)
documents the objectives, the ranking, and `--json`.

## 1. Start with the foundation

```sh
bun add --dev --exact @stacbuild/starship
bunx starship init
```

`init` declares every workspace as `tooling` and lists the seven pyramid packs one by one beside
`Starship.sunsets()`, `Starship.papercuts()`, and `Starship.context()`. To adopt rung by rung,
keep `Starship.boundaries()` and the ledgers, delete the other pyramid packs, and add each back in
its step below. `Starship.define` requires `Starship.boundaries()` or `Starship.core()`.

A `tooling` workspace may depend on any kind, so the DAG check passes while it still proves that
every workspace is declared, every declaration names a real workspace, and the graph has no cycle.
With only the boundaries rung, `starship lint` runs the boundary rules alone and skips type
information. `starship check` also checks types and format from the first day, so before you wire it
into CI:

1. Run `bunx starship typecheck` and fix what it reports. It checks every `tsconfig.json` in a
   declared workspace.
2. Run `bun fmt` and commit the result on its own. List generated files in `ignorePatterns` of the
   `[fmt]` section in `bunfig.toml`.

On a large repository, `bunx starship check --fast --summary` prints how many findings each rule and
each workspace has instead of listing them all, so you see which rung or package to start with.

Then run `starship check` in CI, uncached (see [CI](ci.md)), and delete the `typecheck`, `lint`,
`format:check`, and `oracle` scripts and Turbo tasks it replaces.

## 2. Ledgers: sunsets and papercuts

Keep `Starship.sunsets()` before you tighten anything else. Every deliberate temporary exception
from here on goes into `sunsets.yaml` with a retirement trigger, instead of a disabled rule:

- `waiveDagEdges` downgrades an exact manifest edge to a warning while the entry is active.
- `waiveImports` lets `starship/boundary-imports` allow an exact import.
- `waiveLint` turns one rule off for exact paths. A directory or a glob covers the files that were
  there, and never [a file you just added](../reference/cli.md#new-files-under-a-waived-directory).
  For `starship/dead-file`, `starship/misnamed-test-file`, `starship/unused-export`, and
  `starship/shared-single-consumer`, it downgrades the `deadcode` finding
  to a warning. `starship/tsconfig-effect-plugin`, `starship/context`, and `starship/allowed-markdown`
  work the same way, and [the config reference](../reference/config.md#sunsets-papercuts-and-context)
  lists every check rule it covers.
- `quarantine: true` blocks new imports of the entry's paths.

`Starship.papercuts()` adds a ledger for friction your agents hit; it never blocks a PR. Use the
`sunsets` and `log-papercut` skills to write entries. Move either ledger with `{ file }`.

## 3. Declare real kinds, ui boundaries, and zones

Assign kinds from the bottom of the graph up: `shared`, then `platform`, then `vendor` and
`domain`, then `service` and `ui`. Each change can surface `starship/kind-matrix`,
`starship/domain-vendor-isolation`, or `starship/shared-browser-safe` findings. Fix each with the
first fix `starship explain` ranks, or record a sunset with `waiveDagEdges` and an `expires` date
when the fix needs its own PR. `starship dag` prints the graph as you go.

Declaring a `domain`, `vendor`, or `shared` workspace also turns on the I/O walls there:
`starship/io-imports` keeps database access in `src/repo/` and HTTP in `src/http/` (and every
I/O import out of `shared`), `starship/adapter-imports` lets only `src/index.ts`,
`src/live.ts`, and the adapters import an adapter or its types, `starship/adapter-io` requires each adapter file to reach its I/O,
and `starship/adapter-branches` caps adapter branch points at 6 per function and 12 per file.
Move the I/O, or record a sunset with `waiveLint` for the files that need their own PR.
`Starship.ioWalls({ httpPackages, adapters })` adds your HTTP client package and tunes the caps.

`starship/no-db-reexport` fails a package that re-exports an ORM or a database driver, such as
`export * from "drizzle-orm"` in `@acme/db`. Waive it in `sunsets.yaml` while the consumers move:
`starship/io-imports` still reports each import of `@acme/db` outside `src/repo/`. Import
`drizzle-orm` directly in `src/repo/`, then delete the re-export.

To clear a `starship/adapter-imports` finding, port one service at a time:

1. Declare the port in the core as `class Orders extends Context.Service<Orders, Shape>()(id) {}`,
   with no `static layer`. Move each type the core and the adapter share into the core too:
   `import type` from an adapter fails.
2. Export the live `Layer` from `src/repo/orders.ts`, and re-export it from `src/index.ts`. With
   more than one adapter, compose their Layers in `src/live.ts` with `Layer.mergeAll`, and re-export
   the composed Layer.
3. Provide that `Layer` in the `service` or `ui` that runs the package.
4. In the oracles, provide a `Layer` that keeps its state in memory. Move checks of SQL, triggers,
   and row security to `src/repo/orders.contract.test.ts`.

Then add `zones` and `allowedPaths` to the workspaces whose internal layers you want to hold
apart. A file belongs to the first zone that holds it, so declare the specific zone before the
broad one; `starship check` reports a zone path an earlier zone hides (`starship/shadowed-zone`).

A backend that deploys on its own, such as an API or a worker, is a `service`. A browser frontend
is a `ui`, and imports only `shared` packages. When it also ships a thin server, declare
`ui: { serverPaths, allowServer }`: only files under `serverPaths`, such as `src/server`, may import
the packages `allowServer` lists. Only `tooling`, such as a deploy script, may
depend on a `service` or an app `ui`.

A package of components that several apps import is a `ui` with `ui: { library: true }`. Both apps may
import it, and it imports only `shared` packages and other libraries. See
[UI libraries](../reference/config.md#ui-libraries).

## 4. Database and ambient configuration

`Starship.database({ package })` is the next rung once any workspace depends on a database
client: one `platform` package owns the database and each `domain` or stateful `vendor` owns a
`db` slice. `Starship.ambientEnv()` keeps `process.env` reads in the workspaces `allow` selects,
such as `allow: [{ kind: ["service", "ui", "tooling"] }]`.

## 5. The tsconfig floor

`Starship.tsconfig()` checks every tracked `tsconfig.json` and `tsconfig.*.json` in a declared
workspace. Each must resolve through its `extends` chain and keep `strict`,
`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`,
`isolatedModules`, `noImplicitOverride`, and `noFallthroughCasesInSwitch` on, and every workspace
that holds a TypeScript file needs its own `tsconfig.json`. Extend `@stacbuild/starship/tsconfig.json`, or with Effect extend
`@stacbuild/starship/effect/tsconfig.json` (`@stacbuild/starship/effect/tsconfig.hybrid.json` for
`ui` and `tooling` workspaces).

While a workspace cannot meet a flag yet, list the flag in `Starship.tsconfig({ relax })` and
record a sunset that removes it. `strict` and its sub-flags never relax. `exclude` skips a
generated or vendored tsconfig.

## 6. Lint: bugs, then style

`Starship.lintBugs()` adds the bug rules: correctness, unsafe `any` and casts, `==`, floating
promises, and the React hook rules in UI files. On a large codebase:

1. Run `starship lint` and group the findings by rule id.
2. Fix the mechanical ones first, such as `==`, casts, and unused variables.
3. Record a sunset with `waiveLint` for each path you cannot fix in this PR; `starship lint` reads
   the declared `Starship.sunsets()` ledger automatically (see
   [getting started](../getting-started.md#lint-configuration-in-starshipconfigts)).

`Starship.lintBugs({ typeAware: false })` keeps every bug rule that needs no types and skips the
ones that do, for a repository whose type information is too slow or not yet sound. Turn it back
on before you add a type-aware rule through `Starship.oxlint`.

Then add `Starship.lintStyle()`: junk-drawer file names, `type` over `interface`, `node:` import
prefixes, and the `unicorn/prefer-*` opinions. Many of them fix themselves with
`starship lint --fix`.

## 7. Dead code

`Starship.deadCode()` turns on the `deadcode` step: `starship/dead-file` for a workspace source
file no entry reaches, `starship/misnamed-test-file` for a test file without a canonical test
suffix, `starship/unused-export` for an export no reached module imports, and
`starship/shared-single-consumer` for logic in a `shared` package that one `domain`, `vendor`,
`shared`, or `ui` package alone uses.
Entries are package `exports`, `main`, `module`, `types`, `browser`, `bin`, and `imports`
targets, the files root and workspace `scripts` name, `scripts/*`, `*.config.*` files and
`alchemy.run.ts`, TanStack Start and Router files, tests, `.d.ts` files, and files a tool loads by
path. Stage it:

1. `Starship.deadCode({ exports: false })` reports dead files and misnamed test files only.
2. Rename each misnamed test file, such as `login.e2e.ts` to `login.e2e.test.ts`. Do not delete it.
   While you migrate many files, add their paths to `entry`.
3. Delete each dead file, or add the path a tool loads to `entry`; `ignore` skips templates and
   fixtures.
4. Drop `exports: false` and remove each unused export. Most fixes are `[safe]`: drop the `export`
   keyword when the file still uses the name.

`types: false` leaves type-only exports out. In a package with `"private": true`, the step also
reports the exports of its entry files that no workspace imports. Set `packageExports: "public"` to
leave those out while you clean up.

## 8. Testing

`Starship.testing()` adds the test-integrity rules to test files and `*.testkit.*` modules: no
module mocks, no real timers, no source reads, no inline lint disables, no spies or mock
functions, no snapshots, and no DOM render tests; and in test files, no focused or skipped tests
and an assertion in every test. It also rejects Vitest imports in every file (`starship/no-vitest`). `testBlocks` names the repository's own test helpers, such as `it.prop`, beside the
Effect blocks `it.effect`, `it.scoped`, and `it.live`.

`it.effect` from `@stacbuild/starship/testing` runs Effect tests on `bun test`; see
[Test Effect code with bun test](test-with-bun.md).

## 9. Effect

Add `Starship.effect()` to `packs` once business code uses Effect services; `starship lint` loads
the Effect plugin automatically, and `starship typecheck` moves from `bun check` to `effect-tsgo tsrs`,
which also reports the Effect diagnostics. Install it with `bun add --dev --exact @effect/tsgo`. Name the packages that run Effects or own the runtime in `hosts`,
and extend `@stacbuild/starship/effect/tsconfig.json` (or
`@stacbuild/starship/effect/tsconfig.hybrid.json` in `ui` and `tooling` workspaces). A repository without Effect skips this step.

Three rules keep the core of each `domain` package and all production code of each `shared` package
pure: `starship-effect/domain-core-imports`, `no-domain-mutable-state`, and
`immutable-domain-signatures`. A fourth, `compose-domain-layers`, reads `domain` packages only. In an
existing package, move retries, caches, configuration, and vendor types to the `service` or `platform`
that runs them, turn an SDK's Promise into an Effect in the adapter that calls it, and record a sunset
with `waiveLint` for each file that has to wait. See
[Domain core](../reference/config.md#domain-core).

Vendor clients depend on `HttpClient.HttpClient` instead of a transport package
(`starship-effect/no-vendor-transport`). While existing clients move, set
`Starship.effect({ banVendorTransport: false })`.

## 10. fileSize and thinShell

`Starship.fileSize()` caps lines of code per file: 350 in `service` and `ui` workspaces, 50 in their
`src/index.ts`, and 500 in every other workspace. For files over their cap, add a budget with
`Starship.fileSize({ budgets })` just above today's largest file, then lower it as you split. The
last budget whose paths match a file wins, so list a general budget first and its exceptions after
it.

`Starship.thinShell()` needs no option. In every `service` and `ui` workspace it caps each
function's cognitive complexity, nesting depth, and length. It also rejects pure modules in a
`service` and under `ui.serverPaths`, which belong in a package an oracle can own. Record a sunset
with `waiveLint` for the files that need their own PR, or raise a cap for a path with `budgets` while
you extract its decisions.

## 11. Oracles and E2E

Add `Starship.oracle()` to `packs` (`starship lint` loads the oracle plugin automatically), then
follow the `oracles-setup` skill for one package. For its first law, start an `/oracles-explore`
session to choose the spot and the laws with an agent, or let the agent write them with
`oracles-design` and approve them once at the lock. `starship oracle --allow-gaps` explores; only a
run with no gaps closes the work.

`starship/oracle-purity` fails an oracle whose imports reach a database, at any depth. Give the
code a port and the oracle an in-memory `Layer`. List a package in `allowEmbeddedSqlite` only when
its product is a client-side SQLite store.

The pack also turns on two rules that reach past oracle files:

- `oracle/require-oracle-tests`: every test file names its kind (`*.oracle.test.*`,
  `*.contract.test.*`, or `*.e2e.test.*`), contract tests sit at the boundary (under `src/repo/`
  and `src/http/` in `domain` and `vendor` packages) or beside the browser files of a `ui`,
  `service` and `ui` workspaces hold no oracle test, and shared fixtures move into
  `*.testkit.*` files. Rename what you can in the same PR, and record a sunset whose `waiveLint`
  lists `oracle/require-oracle-tests` once for each file still waiting, by its exact path. A directory
  or a glob fails setup (`starship/broad-oracle-test-waiver`).
- Kind-derived strict ownership: every `shared`, `domain`, and `vendor` package fails
  `starship oracle` on code no oracle owns, apart from the adapter files that pass the I/O walls.
  Record a sunset whose `waiveOwnership` lists each package or path that has no oracles yet, and
  shrink it as oracles land.

Then tighten in this order:

1. `strict` rules for the `platform` and `tooling` packages whose code every oracle must own.
2. The first lock. The agent finishes the oracles first, shows you `starship laws --diff` with
   examples, and runs `starship oracle lock` once you approve. Until then, `lock: false` keeps the
   `lock` step out of `starship check`.
3. The law rules, if you turned them off to adopt the pack: remove `maxStatementChars: false` and
   `banFakeAttribution: false`, so new laws stay short and honest.
4. `Starship.e2e({ workspaces })` once an E2E workspace exists, first with `coverage: false`, then
   with the API and route targets it must reach.

## 12. Prose and context docs

`Starship.prose()` turns on the `prose` step and `starship/no-prose-comments` in lint. The `prose`
step reads every text file git lists and reports each em-dash; it skips binary files, symlinks,
lockfiles, `dist`, `build`, `coverage`, `.agents/skills`, `.claude/skills`, and `.codex/skills`. In `.md` and `.mdx`
files it also reports chat residue, placeholders, and the other mechanical prose tells. Write a
data literal that must render the character as the escape `"\u2014"` or `&mdash;`. `exclude`
takes a whole content tree, such as `changes/**`, out of both the step and `no-prose-comments`,
and `comments: false` leaves `no-prose-comments` off.

`Starship.context()` checks that `AGENTS.md` (150 lines), `CONTEXT-MAP.md` (100 lines), and
`GLOSSARY.md` exist, that every `domain` and stateful `vendor` has its own `GLOSSARY.md` (300 lines,
with a warning from 270) and a map row, and that relative links in those files, `README.md`, and
`docs/**/*.md` resolve. Raise a cap with `agentsMaxLines`, `contextMapMaxLines`, or `domainGlossaryMaxLines` while you trim, then
lower it again.

In a repository with many legacy packages, waive their missing `GLOSSARY.md` files and map rows with
`waiveLint: [{ rule: starship/context, path: contexts/** }]` in a `sunsets.yaml` entry. New packages
outside `contexts/` still need both.

Two rules run in the same step. `starship/allowed-markdown` rejects every Markdown file outside the
[allowed paths](../reference/config.md#allowed-markdown-files), such as `packages/orders/README.md`.
`starship/glossary-redefinition` rejects a package `GLOSSARY.md` that defines a term the root
`GLOSSARY.md` already defines. To move an existing `CONTEXT.md` or package `README.md`:

1. Define its nouns in the package's `GLOSSARY.md`. `bunx starship init` writes a starter file for
   each `domain` and stateful `vendor` that has none.
2. State its behavioral rules as laws in `*.oracle.test.ts` files.
3. Move its architecture to `CONTEXT-MAP.md` or `docs/`, and delete the file.

While many files move, list them in a `sunsets.yaml` entry with
`waiveLint: [{ rule: starship/allowed-markdown, path: packages/*/README.md }]`. The findings become
warnings until the entry expires.

## 13. Custom rules and core

`Starship.rules([...])` adds the repository's own deny rules at any rung.

Once every rung is on, you may replace the seven pyramid packs with `Starship.core()`. It turns on
every rung at its defaults, including rungs a later Starship version adds, and an explicit
pyramid pack beside it replaces only that rung's defaults. The
[config reference](../reference/config.md) lists every option.
