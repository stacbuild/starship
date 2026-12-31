# Starship context map

`@stacbuild/starship` is a single-package repository: its root `package.json`
has no `"workspaces"`, so Starship checks the root package as one `tooling`
workspace at directory `.`. [starship.config.ts](starship.config.ts) splits it
into zones, one per module under `src/`.

## Module graph

`core` is the leaf. Each module may import only the zones listed; lint
(`starship/import-zone`) rejects every other relative import between them.

| Module | May import | Owns |
| :--- | :--- | :--- |
| [`src/core`](src/core/) | nothing | `starship.config.ts` schema, packs, and builders, `packLayers`, `compilePolicy`, every policy evaluator (zones, package and module patterns, tsconfig floor, kind-derived strict ownership, and the `db` slices and `featuresFrom` sources that workspaces claim, in `workspace-claims.ts`), the test-file grammar and placement matrix, rule metadata and formatters, and the `starship next` objective model and rung ladder (`objective.ts`, `ladder.ts`) |
| [`src/dag`](src/dag/) | `core` | config loader, workspace discovery, the shared file listing (`files.ts`), which never enters `node_modules/`, manifest edge checks, cycle search, `starship dag` output |
| [`src/lint`](src/lint/) | `core` | Oxlint layers (boundaries, bugs, style, testing, prose, packs), `toOxlintConfig`, the Starship JS plugin rules (I/O walls, runtime targets with their API table in `rules/runtime-apis.ts`, test kinds, and E2E included), their refactoring steering (file anatomy, branch sites, cognitive complexity, kind-pair moves, guard notes), `evaluateAdapterLocks`, workspace discovery with the `paths` aliases of each `tsconfig.json` (`workspaces.ts`, `tsconfig-paths.ts`) and the import resolution on it (`rules/resolve.ts`), the test files `bun test` skips (`test-ignores.ts`), the search for workspace packages that re-export a database module (`database-reexporters.ts`), the `bun lint` runner and its JSON report decoder (`report.ts`), and the default config (`default/oxlint.config.ts`), which `.eslintignore` keeps out of the nested config lookup of a plain `bun lint` |
| [`src/context`](src/context/) | `core` | context-plane file checks, the Markdown files a repository may hold (`allowed-markdown.ts`), the terms each `GLOSSARY.md` defines (`glossary.ts`), and the prose check over every text file |
| [`src/tsconfig`](src/tsconfig/) | `core`, `dag` | tsconfig `extends` resolution, the tsconfig floor check, and the list of projects `starship typecheck` checks (`projects.ts`) |
| [`src/deadcode`](src/deadcode/) | `core`, `dag`, `tsconfig` | source scanning, specifier resolution, entries, the reachability graph, misnamed test files (`misnamed-tests.ts`), the search for `shared` exports with one consumer (`shared-consumers.ts`, on the logic that `movable-exports.ts` finds), and the dead-code check |
| [`src/effect`](src/effect/) | nothing | Effect Oxlint rules and their workspace scope (`scope.ts`, which also names the wiring files and the pure core: the `domain` core and `shared` packages), the `domain` wiring rule (`compose-domain-layers.ts`), the pure core rules (`domain-core-imports.ts`, `domain-mutable-state.ts`, `domain-signatures.ts`, with the fixes of all four in `domain-meta.ts`) on the bindings and mutations of `bindings.ts`, `lexical.ts`, `collections.ts`, and `escaping.ts`, and the search for errors in the success channel (`error-channel.ts` and the `error-*.ts` files it reads types and flow with) |
| [`src/oracle`](src/oracle/) | `core` | oracle runtime facade, gap runner, the Bun engine that runs the gap check ([below](#oracle-engine)), law lock, which records and sorts by `law.feature`, with its static law reader (`law-calls.ts`) and the hash of each oracle body (`law-body.ts`), the features of each package from its `GLOSSARY.md` or that of its `featuresFrom` workspace (`features.ts`, which `oracle/law-feature` and `starship laws` share), the `starship laws` view (`laws.ts` and `law-html.ts` on the model in `law-view.ts`, which groups laws by feature), the rule diff it shares with the lock check (`law-diff.ts`, printed by `law-rows.ts`), oracle Oxlint rules (test-kind placement, the plain-rule check of `readability.ts`, the authority checks of `authority.ts`, the declaration check of `declaration-only-laws.ts`, the package-wide call graph and law index behind `oracle/no-redundant-callee-law` and `oracle/no-sibling-law-sprawl`, and the sprawl limits of `sprawl.ts` and `package-sprawl.ts` included) |
| [`src/papercut`](src/papercut/) | nothing | `papercuts.yaml` schema, check, and triage |
| [`src/sunset`](src/sunset/) | nothing | `sunsets.yaml` schema, trigger evaluation, lint and ownership waivers, quarantines, and how a ledger path matches a file, becomes an Oxlint glob, and leaves out files just added (`paths.ts`) |
| [`src/testing`](src/testing/) | `core` | `it.effect` on `bun:test` (`it.ts`), the preloaded real-time guard (`guard.ts`), the `starship-test` binary (`cli.ts`, `test-run.ts`) with its process group and limits (`run-within.ts`), and `postgres/`: finding and starting the one server (`binaries.ts`, `data-folder.ts`, `start-lock.ts`, `server.ts`), runs and their locks (`run.ts`), and databases copied from templates (`database.ts`). Only `--postgres` loads `postgres/`; `samples/` holds the test files its contract tests run in a child `bun test` |
| [`src/cli`](src/cli/) | every module | the `starship` binary, `init`, the pack-driven `check` and the step reports it shares with `starship next` (`check-reports.ts`, `tool-reports.ts`), the findings and exit code of each step that `--since` and `--summary` share (`step-findings.ts`), `check --summary` (`check-summary.ts`) and `lint --summary` (`lint-summary.ts`) on the counts of `finding-summary.ts`, `check --since` (`check-since.ts`, on the temporary worktree of `baseline.ts` and the labels of `since-findings.ts`), the type check (`typecheck.ts`) and format check (`format.ts`), the packages `--package` selects (`package-scope.ts`), the tools each step runs on them (`check-tools.ts`), the check rules a sunset `waiveLint` covers (`waiver-rules.ts`) and the new files it does not (`added-files.ts`), `next` (`next.ts`, with its repository signals, findings, and text format), `laws` (`laws.ts`), `explain kinds` (`explain-kinds.ts`, which judges a sample package of each kind with `evaluateImport`), the `e2e` step (`e2e.ts`, with its targets in `e2e-targets.ts`, scanned files in `e2e-sources.ts`, and requests in `e2e-requests.ts` on the constants that `e2e-values.ts` follows), skill links, and command output |

`effect` and `oracle` read the workspace table from plain JSON rule options.
`oracle` imports `core` only for the test-file grammar and placement matrix in
`src/core/test-kinds.ts`, which lint and the runner share. `src/core` also has
its own [tsconfig.json](src/core/tsconfig.json) without Bun types.

## Oracle engine

`starship oracle` runs the gap check on a bundle that `src/oracle/engine/` builds for the user's
repository and Bun runs. [docs/reference/cli.md](docs/reference/cli.md#the-bun-engine) says what users see.

| Part | Files |
| :--- | :--- |
| Choose, find, or build the engine | `../answers.ts` takes the kept result of a package whose inputs did not change (`../package-inputs.ts`, with the used `exports` entries of each manifest from `../manifest-digest.ts`, `../kept-results.ts`, and `../prior-inputs.ts`, which names the inputs that changed since an earlier result) from the machine's folder (`../oracle-cache.ts`) or a server with Turborepo's API (`../remote-cache.ts`), and asks the engine for the others, with the kept results of the oracle files that did not change (`../file-inputs.ts`); `run.ts` asks one engine for the checks of all packages (`checks.ts`) and gives `runner.ts` each answer; `workers.ts` sets the number of workers and whether they compile in the background; `build.ts` finds the engine by its key or builds it under a lock |
| Compile it | `compile.ts` runs as its own process and wraps the PGlite class in a guard; it also puts the native binding of `oxc-parser` into the engine, so that `bundling.ts` can turn a bundle into a function by its syntax tree from any cache folder; `installed-modules.ts` lists the installed modules that oracle files load; `typescript-subset.ts` cuts the TypeScript of `@tanstack/oracles` down to its parser |
| Main thread | `main.ts` reads the list of checks and starts a thread for each package; `scheduler.ts` and `runners.ts` hand the tasks of all packages to one set of workers; `analyses.ts` starts one owners thread and one type check for all packages; `replies.ts` writes one line for each check that ends |
| Package thread | `package.ts` ends one check with the exit codes of `oracle-gaps`; `check-package.ts` runs its phases; `package-client.ts` talks to the main thread; `unmutated.ts` runs a file without a mutant and `case-table.ts` lists the histories that reach each mutant; `trials.ts` tries mutants on single histories; `judging.ts` and `authored.ts` judge mutants, an undecided one (`undecided.ts`) once more in a task that `scheduler.ts` runs alone; `kept-files.ts` puts in the results of unchanged oracle files and keeps the new ones, in the format of `kept-file-schema.ts`, and `open-bundles.ts` bundles the files that run; `free-riders.ts` finds the `owns` entries in which a law kills nothing, which `../free-riders.ts` turns into gaps; `report.ts` and `baseline-report.ts` write the report |
| Worker thread | `worker.ts` answers tasks; `copy.ts` runs one copy of an oracle file; `search.ts` and `kept-modules.ts` run single histories in modules that stay loaded; `lean-sites.ts` and `recording.ts` are the mutant switch; `package-directory.ts` gives each package its own working directory, and `file-reads.ts` reports what a copy reads; `guards.ts` (with `database-guards.ts`), `clocks.ts`, and `isolation.ts` keep a copy from reaching out of its thread or into the next copy |
| Time | `meter.ts` measures the wall and CPU time of a task and a mutant in its worker thread; `spending.ts` adds it up per oracle file and mutant, `phases.ts` times the phases, and `../timings.ts` names and prints them for `--timings` |
| Owners thread | `owners.ts` finds the owner of each function of all packages with the full TypeScript (`owners-program.ts`). `static-ownership.ts` does so in a process of its own, without the engine, for `starship oracle --ownership-only` (`../ownership-only.ts`) |

- **Refusals:** a check that the engine cannot run, such as one that imports Vitest, ends with 2, a
  reason, and a fix (`refusals.ts`, `refused-calls.ts`). A check ends with 79 when an installed module
  is not compiled in, and `run.ts` builds the engine again, once (`stale-engine.ts`).
- **The reference run:** the evidence of a report comes from a whole, in-order run of each file in
  modules loaded anew. A second run, split between workers, only finds histories to try and must
  agree with the first; when it does not, the file runs in order once more (`unmutated.ts`).
- **A rejection by a single history** must hold against the same history without the mutant
  (`search.ts`). Anything else goes to whole copies, judged by the functions of
  `@tanstack/oracles` (`judging.ts`). `starship oracle --exhaustive` sends every mutant there, so a
  verdict that differs between the two is a bug in the search.
- **One boundary for `@tanstack/oracles`:** `tanstack-oracles.d.ts` and `tanstack-judging.d.ts`
  declare the types of its untyped modules. [patches/](patches/) exports those modules, splits
  `analyze()` for the engine's threads, and adds the hooks the engine records with.
- **Two settings:** the engine compiles from `src/` in this repository and from
  `dist/oracle/engine/` in a user's. Users do not install `@tanstack/oracles`:
  [scripts/build-framework.ts](scripts/build-framework.ts) copies the patched package into
  `dist/oracle/tanstack-oracles/`, and `tanstackDirectory()` in `engine-files.ts` finds either copy.
- **Mistakes in schemas:** the runner lists them per source (`schema-mistakes.ts`,
  `schema-rewrites.ts`) in a file that the patched `schemata.mjs` reads. Its `skipFields` are the
  equivalent `{ concurrency: 1 }` options of `Effect.forEach`, `all`, `filter`, `partition`, and
  `validate`, which get no mutant. `type-rejections.ts` type checks mistakes that no oracle notices.
- **The hot path:** `lean-sites.ts`, `clocks.ts`, `copy.ts`, `histories.ts`, `kept-modules.ts`,
  `search.ts`, and `plain-data.ts` run for every mutant and history. Validate before them.

## Package assets

| Path | Contents |
| :--- | :--- |
| [skills/](skills/) | agent skills `starship init` copies into host repositories |
| [templates/](templates/) | starter files `starship init` copies |
| [schemas/](schemas/) | JSON Schemas generated from the ledger Effect Schemas |
| [tsconfig/](tsconfig/) | the strict presets behind `@stacbuild/starship/tsconfig.json` and the `@effect/tsgo` presets behind `@stacbuild/starship/effect/tsconfig.json`, which extend them |
| [actions/](actions/) | `oracle-cache`, the step that keeps the oracle engine and results between CI runs without a remote cache: `action.yml` and `github.ts` for GitHub Actions and Depot CI, `source.ts` for TanStack Source, and `caches.ts`, what both keep and when they save it; `bun run build:action` writes the committed `bundle/` from `github.ts`; repositories use it from a release tag, not from npm |
| [docs/](docs/) | getting started, the adoption, CI, and oracle cache guides, the CLI, config, exports, and rules references (`bun run docs:rules` generates the rules page), the manifesto, and its influences |
| [patches/](patches/) | the Bun patch of `@tanstack/oracles` that the oracle engine needs; the published package holds the patched copy |
| `dist/` | the published package `bun run build` writes from [scripts/build.ts](scripts/build.ts), `build-engine.ts`, and `build-framework.ts`; gitignored |

## Verification

- `*.contract.test.ts`: `bun:test` tests on real files, processes, and module resolution (`bun run test`).
- `*.oracle.test.ts`: self-oracles in `src/core`, `src/dag`, `src/deadcode`,
  and `src/sunset`, run by `bun run oracle`. Strict ownership covers
  `src/core`; [oracles.lock](oracles.lock) records every law.
- `*.testkit.ts`: shared fixtures, such as `src/oracle/runner.testkit.ts`.
  `bun test` never runs them and `starship oracle` never mutates them.

## Context plane files

- [AGENTS.md](AGENTS.md): operational rules and commands.
- [CONTEXT-MAP.md](CONTEXT-MAP.md): this map.
- [GLOSSARY.md](GLOSSARY.md): canonical vocabulary.
- [sunsets.yaml](sunsets.yaml): planned temporary workarounds with retirement triggers.
- [papercuts.yaml](papercuts.yaml): unplanned repository friction.
