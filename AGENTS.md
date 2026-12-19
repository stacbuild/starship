# Starship

Starship is the single npm package `@stacbuild/starship`: executable
architecture guardrails, thin-shell lint, and oracle law governance for
TypeScript repositories. It runs on Bun 1.4.4, TypeScript, and Effect 4, ships
TypeScript sources (no build step), and publishes to npm through Release
Please and npm trusted publishing.

Start here for orientation:
- [README.md](README.md): what each module does and how a repository adopts it.
- [CONTEXT-MAP.md](CONTEXT-MAP.md): the module map and the internal dependency graph.
- [GLOSSARY.md](GLOSSARY.md): canonical vocabulary.
- [starship.config.ts](starship.config.ts): this repository's own Starship policy (zones, packs, budgets).
- [docs/manifesto.md](docs/manifesto.md): the engineering manifesto Starship enforces.
- [sunsets.yaml](sunsets.yaml): planned temporary scaffolding with retirement triggers (use the `sunsets` skill).
- [papercuts.yaml](papercuts.yaml): unplanned repository friction (use the `log-papercut` skill).
- [oracles.lock](oracles.lock): the human-reviewed oracle laws, checked by `bun run starship:check`; never edit it or run `bun run starship oracle lock` without explicit user approval.

Skills ship in [skills/](skills/) and `starship init` links them into host
repositories. Use `writing` for docs and PR descriptions,
`starship-architecture` for where code lives, `starship-effect` for Effect
code, and the `oracles-*` skills for oracle work.

## Commands

- `bun run check`: typecheck, Effect diagnostics, lint, tests, oracles, format
  check, and `starship check` (the CI gate). Run it before opening a PR.
- `bun run typecheck`, `bun run effect`, `bun run lint`, `bun run test`,
  `bun run oracle`, `bun run starship:check`: one step each.
- `bun run starship <command>`: the CLI from source (`dag`, `explain <rule-id>`,
  `schemas`, `papercut triage`).
- `bun run starship explain <rule-id>`: a rule's reason, its fixes ranked
  `[safe]`, `[care]`, `[person]`, and an example.
- `bun fmt`: formats the code (`bunfig.toml` `[fmt]`). Run it before every commit.
- `bun run starship schemas`: regenerates `schemas/*.schema.json` after a
  change to the `sunsets.yaml` or `papercuts.yaml` Effect Schemas.

## Architecture

- **One package, nine modules:** `src/<module>/` for `core`, `dag`, `lint`,
  `effect`, `oracle`, `context`, `papercut`, `sunset`, and `cli`. Modules
  import each other by relative path (`../core/index.ts`); the `zones` in
  [starship.config.ts](starship.config.ts) enforce the graph in
  [CONTEXT-MAP.md](CONTEXT-MAP.md).
- **Public surface:** every subpath in `package.json` `exports` is public API.
  Docs, skills, templates, and messages name `@stacbuild/starship` or
  `@stacbuild/starship/<subpath>`. Oracle files import
  `@stacbuild/starship/oracle`, so the lock and the oracle lint rules see them.
- **Single-package repositories:** a root `package.json` without
  `"workspaces"` is one workspace at directory `.`. Keep that path working in
  workspace discovery, lint scopes, the oracle runner, and the lock.
- **Core stays Bun-free:** `src/core/tsconfig.json` typechecks it without Bun
  types, and its oracles own every function under strict ownership.

## Lint, comments, and writing

- **Refactor-first linting:** treat lint and type errors as signals to
  refactor. Do not relax rules, add `as`/`!`, or leave `console.*` in code.
- **Zero prose comments:** route domain rules to oracle files and Effect
  schemas, architecture to `CONTEXT-MAP.md` and `docs/`, temporary scaffolding
  to `sunsets.yaml`, and history to git.
- **Writing:** follow the `writing` skill in docs, PR descriptions, and chat:
  lead with the answer, plain verbs, exact names, zero em-dashes, no filler.
  `starship check` enforces the mechanical prose rules.
- **Effect 4:** read `node_modules/effect/AGENTS.md` completely before writing
  Effect code. The `starship-effect` skill overrides its service example.

## Tests

- Unit tests use `bun:test` (`*.test.ts`); `bun run test` skips oracle files.
- Oracle files (`*.oracle.test.ts`) run only through `bun run oracle`, which
  fails on a failing oracle, a surviving mutant, or unowned code in `src/core`.
- Never use `mock.module` or `vi.mock`, real timers, or shared state between
  tests. Every test writes to its own temporary directory.

## Dependencies and releases

- Pin exact versions. `bunfig.toml` requires versions at least 7 days old.
- PR titles follow Conventional Commits (`feat:`, `fix:`, `chore:`); the
  squash-merge title drives Release Please, which opens the release PR and
  publishes to npm with provenance on merge.
- The `bun-lint-*` optional dependencies pin the Bun canary build behind
  `starship lint`; `src/lint/runner.ts` maps each platform to one.
