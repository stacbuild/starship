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
| [`src/core`](src/core/) | nothing | `starship.config.ts` schema, packs, and builders, `packLayers`, `compilePolicy`, every policy evaluator (zones, package and module patterns, tsconfig floor, kind-derived strict ownership), the test-file grammar and placement matrix, rule metadata and formatters, and the `starship next` objective model and rung ladder (`objective.ts`, `ladder.ts`) |
| [`src/dag`](src/dag/) | `core` | config loader, workspace discovery, the shared tracked-file listing, manifest edge checks, cycle search, `starship dag` output |
| [`src/lint`](src/lint/) | `core` | Oxlint layers (boundaries, bugs, style, testing, prose, packs), `toOxlintConfig`, the Starship JS plugin rules (I/O walls, test kinds, and E2E included), their refactoring steering (file anatomy, branch sites, cognitive complexity, kind-pair moves, guard notes), `evaluateAdapterLocks`, the `bun lint` runner and its JSON report decoder (`report.ts`) |
| [`src/context`](src/context/) | `core` | context-plane file checks and the prose check over every text file |
| [`src/tsconfig`](src/tsconfig/) | `core`, `dag` | tsconfig `extends` resolution and the tsconfig floor check |
| [`src/deadcode`](src/deadcode/) | `core`, `dag`, `tsconfig` | source scanning, specifier resolution, entries, the reachability graph, and the dead-code check |
| [`src/effect`](src/effect/) | nothing | Effect Oxlint rules and their workspace scope |
| [`src/oracle`](src/oracle/) | `core` | oracle runtime facade, optional peer check, Vitest config, gap runner, law lock and its static law reader (`law-calls.ts`), the `starship laws` view (`laws.ts`), oracle Oxlint rules (test-kind placement, the plain-rule check of `readability.ts`, and the package-wide call graph and law index behind `oracle/no-redundant-callee-law` and `oracle/no-sibling-law-sprawl` included) |
| [`src/papercut`](src/papercut/) | nothing | `papercuts.yaml` schema, check, and triage |
| [`src/sunset`](src/sunset/) | nothing | `sunsets.yaml` schema, trigger evaluation, lint and ownership waivers, quarantines |
| [`src/cli`](src/cli/) | every module | the `starship` binary, `init`, the pack-driven `check` and the step reports it shares with `starship next` (`check-reports.ts`), `next` (`next.ts`, with its repository signals, findings, and text format), `laws` (`laws.ts`), skill links, and command output |

`effect` and `oracle` read the workspace table from plain JSON rule options.
`effect` stays free of `core`; `oracle` imports it only for the test-file
grammar and placement matrix in `src/core/test-kinds.ts`, which lint and the
runner share. `src/core` also has its own
[tsconfig.json](src/core/tsconfig.json) without Bun types.

## Package assets

| Path | Contents |
| :--- | :--- |
| [skills/](skills/) | agent skills `starship init` links into host repositories |
| [templates/](templates/) | starter files `starship init` copies |
| [schemas/](schemas/) | JSON Schemas generated from the ledger Effect Schemas |
| [tsconfig/](tsconfig/) | the strict presets behind `@stacbuild/starship/tsconfig.json` and the `@effect/tsgo` presets behind `@stacbuild/starship/effect/tsconfig.json`, which extend them |
| [actions/](actions/) | `oracle-cache`, the step that keeps the oracle evidence cache between CI runs: `action.yml` and `github.ts` for GitHub Actions and Depot CI, `source.ts` for TanStack Source; `bun run build:action` writes the committed `bundle/` from `github.ts`; repositories use it from a release tag, not from npm |
| [docs/](docs/) | getting started, the adoption, CI, and oracle cache guides, the CLI, config, exports, and rules references (`bun run docs:rules` generates the rules page), the manifesto, and its influences |
| `dist/` | the published package `bun run build` writes from [scripts/build.ts](scripts/build.ts); gitignored |

## Verification

- `*.contract.test.ts`: `bun:test` tests against real files, processes, and
  module resolution, run by `bun run test`.
- `*.oracle.test.ts`: self-oracles in `src/core`, `src/dag`, `src/deadcode`,
  and `src/sunset`, run by `bun run oracle`. Strict ownership covers
  `src/core`; [oracles.lock](oracles.lock) records every law.
- `*.testkit.ts`: shared fixtures the tests import, such as
  `src/oracle/runner.testkit.ts`. `bun test` never runs them and
  `starship oracle` never mutates them.

## Context plane files

- [AGENTS.md](AGENTS.md): operational rules and commands.
- [CONTEXT-MAP.md](CONTEXT-MAP.md): this map.
- [GLOSSARY.md](GLOSSARY.md): canonical vocabulary.
- [sunsets.yaml](sunsets.yaml): planned temporary workarounds with retirement triggers.
- [papercuts.yaml](papercuts.yaml): unplanned repository friction.
