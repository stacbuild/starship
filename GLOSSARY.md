# Starship glossary

Canonical vocabulary for Starship's code, docs, skills, and rule messages.

## Architecture

- **Workspace:** a package Starship checks. In a repository with
  `"workspaces"`, every matched package; in a single-package repository, the
  root package at directory `.`.
- **Kind:** a workspace's role: `service`, `ui`, `domain`, `vendor`,
  `platform`, `shared`, or `tooling`. `starship.config.ts` declares it; the kind matrix
  decides which kinds may depend on which.
- **Shell:** a `service` or `ui` workspace: a composition root that wires I/O
  and holds no oracle tests, so pure logic lives in the packages it calls.
- **UI library:** a `ui` workspace that declares `ui: { library: true }`:
  components and hooks that several apps share. It depends only on `shared`
  packages and other ui libraries, and only `ui` and `tooling` depend on it. It has no
  server boundary and no page of its own for an E2E test to drive.
- **App ui:** a `ui` workspace that is not a ui library, such as a web or a mobile app.
  Only `tooling` depends on it.
- **Service-only platform:** a `platform` workspace that declares
  `platform: { serviceOnly: true }`, such as an error reporter or a worker
  runtime. Only `service`, `tooling`, other service-only platforms, and the
  server paths of a `ui` that lists it in `ui.allowServer` depend on it.
- **Cognitive complexity:** the SonarSource score of a function, where control
  flow costs more the deeper it nests. `thinShell` caps it.
- **Pack:** a plain-data block in `starship.config.ts` that switches on a
  group of checks (`core`, the pyramid packs, `database`, `effect`,
  `ambientEnv`, `oracle`, `ioWalls`, `e2e`, `sunsets`, `papercuts`, `context`,
  `fileSize`, `thinShell`, `rules`, `oxlint`, `externalImports`).
- **Adapter:** a thin production module under `src/repo/` or `src/http/` of a
  `domain` or `vendor` workspace that translates between domain types and a
  database or HTTP boundary.
- **Real-time guard:** the module `starship-test` preloads into `bun test`. It
  fails a test whose fired timers asked for more than 100 ms in all.
- **Database template:** a PostgreSQL database that
  `@stacbuild/starship/testing/postgres` sets up once and copies for each test.
- **I/O wall:** the two-way rule pair on `domain`, `vendor`, and `shared`
  workspaces: Lock A keeps database and HTTP I/O inside `src/repo/` and
  `src/http/` (and out of `shared`), while Lock B requires every file there to
  import real I/O and stay within branch caps. Only the wiring files and the
  adapters import an adapter; the core imports ports.
- **Wiring file:** `src/index.ts` or `src/live.ts` of a `domain` or `vendor`
  package. `src/live.ts` composes the live Layers of the adapters, and
  `src/index.ts` exports the result.
- **Domain core:** the production files of a `domain` package outside its
  adapters and wiring files. It is pure: no state that outlives a call, no
  runtime service, and no mutable collection in a signature.
  `immutable-domain-signatures` and `no-domain-mutable-state` also read both
  wiring files, and `domain-core-imports` also reads `src/index.*`.
- **Runtime target:** a runtime (`node`, `workerd`, `browser`, or `hermes`) that
  a `shared` or `ui` workspace declares in `targets`. Its code uses only the
  APIs every declared target has.
- **Port:** an abstract `Context.Service<Port, Shape>()(id)` that the core of a
  `domain` or `vendor` package declares and an adapter implements with a live
  `Layer`. An oracle provides an in-memory `Layer` for it.
- **Pyramid pack:** one of the seven rungs of the policy, each owning a
  disjoint set of lint rules or one check step: `boundaries`, `tsconfig`,
  `lintBugs`, `lintStyle`, `deadCode`, `testing`, and `prose`. `core` stands
  for all seven at their defaults.
- **Rung:** the part of the policy one pyramid pack owns; a repository adopts
  Starship one rung at a time.
- **Policy:** the result of `compilePolicy`: declared workspaces matched to
  discovered ones, which every check reads.
- **Zone:** a named set of paths inside one workspace with `allowZones` or
  `denyZones` for relative imports between zones.
- **Allowed paths:** the only paths a workspace's non-test files may live in.
- **Shadowed zone path:** a zone path an earlier zone already holds entirely,
  so the later zone never applies to its files.
- **Package pattern:** an exact package name, a `*` glob that stops at `/`
  (`@vitest/*`), or a `node:` or `bun:` module, matched against the package
  name of an import specifier as written.
- **Tsconfig floor:** the strict compiler flags every workspace tsconfig keeps
  after its `extends` chain resolves.
- **Module:** one directory under `src/` of this package, published as a
  subpath export.

## Findings

- **Finding:** one rule violation with its rule id, file, and detail.
- **Rule metadata:** a rule's reason, fixes ranked `[safe]`, `[care]`, and
  `[person]`, and an example, printed by `starship explain`.
- **Entry:** a file the dead-code check starts from: a package export, bin,
  script, config, test, or a file a tool loads by path.
- **Dead file:** a workspace source file no chain of imports reaches from an
  entry.
- **Misnamed test file:** a test file no entry reaches because its name lacks a
  canonical suffix, such as `login.e2e.ts` for `login.e2e.test.ts`. Rename it;
  it is not a dead file.
- **Unused export:** an export of a reached, non-public module that no reached
  module imports.
- **Single-consumer export:** logic that a `shared` package exports and one
  `domain`, `vendor`, or `shared` package alone uses. It belongs in that package.
- **Retired rule:** a lint rule Starship removed; `starship check` flags a
  config or sunset that still names it.

## Oracles and tests

- **Test kind:** one of the three test file names Starship accepts:
  `*.oracle.test.*` (law and model checks), `*.contract.test.*` (boundary
  tests, and presentation tests in a `ui`), or `*.e2e.test.*` (real-runtime flows in an E2E workspace).
- **Contract test:** a `*.contract.test.*` file that tests code against a real
  database, HTTP, process, or filesystem boundary rather than a unit mock, or the
  formatting, copy, and visual tokens in the browser files of a `ui`.
- **Testkit:** a `*.testkit.*` helper module shared by tests; never discovered
  as a test, never mutated as production code, and never imported by non-tooling
  production code.
- **Oracle file:** a `*.oracle.test.ts` file of `oracleProperty` calls that
  check code against an independent model.
- **Law:** an oracle property's human-readable statement, with optional
  `limits`.
- **Owns:** the `owns` entries of an oracle property: the files or
  `file#function` pairs whose mutants it must kill.
- **Gap:** a mutant of owned code that every oracle file survives, or a free rider.
- **Free rider:** an `owns` entry in which its law kills no mutant.
- **Strict ownership:** a mode where a mutant in code no oracle owns also
  fails the run.
- **Engine:** the compiled program with which Bun runs the gap check for
  `starship oracle`.
- **Refusal:** the end of a check that the engine cannot run, such as one that
  imports Vitest. It exits with 2 and prints a fix.
- **Kept result:** the saved report of a package that passed, which
  `starship oracle` uses again until something it depends on changes. When the
  package changed, the results of its unchanged oracle files still count.
- **Remote cache:** a server with Turborepo's Remote Cache API, where CI puts
  engines and kept results for every machine of the team.
- **Copy:** one run of an oracle file with one mutant switched on, or with
  none.
- **Single history:** one history of one test, which the engine runs with a
  mutant switched on before it runs a whole copy.
- **Oracle lock:** `oracles.lock`, the reviewed copy of every law that
  `starship check` compares against the oracle files.

## Ledgers

- **Sunset:** a `sunsets.yaml` entry for planned temporary scaffolding with a
  retirement trigger and, for `state` and `command` triggers, an `expires`
  date.
- **Broad waiver:** a sunset `waiveLint` whose path is a directory or a glob. It
  never covers a file you just added.
- **Papercut:** a `papercuts.yaml` entry for unplanned friction met during a
  task, kept for periodic triage.
