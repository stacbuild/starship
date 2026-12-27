# Starship

Starship is the single npm package `@stacbuild/starship`: executable
architecture guardrails, thin-shell lint, and oracle law governance for
TypeScript repositories. It runs on Bun 1.5.0, TypeScript, and Effect 4,
builds bundled JavaScript and `.d.ts` files into `dist/`, and publishes `dist/`
to npm through Release Please and npm trusted publishing.

Start here for orientation:
- [README.md](README.md): the front door; [docs/](docs/) holds the getting-started guide, the
  adoption and CI guides, and the CLI, config, exports, and rules references.
- [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md): how changes and reports
  reach the repository.
- [CONTEXT-MAP.md](CONTEXT-MAP.md): the module map and the internal dependency graph.
- [GLOSSARY.md](GLOSSARY.md): canonical vocabulary.
- [starship.config.ts](starship.config.ts): this repository's own Starship policy (zones, packs, budgets).
- [docs/manifesto.md](docs/manifesto.md): the engineering manifesto Starship enforces.
- [sunsets.yaml](sunsets.yaml): planned temporary scaffolding with retirement triggers (use the `sunsets` skill).
- [papercuts.yaml](papercuts.yaml): unplanned repository friction (use the `log-papercut` skill).
- [oracles.lock](oracles.lock): the human-reviewed oracle laws, checked by `bun run starship:check`; never edit it or run `bun run starship oracle lock` without explicit user approval.

Skills ship in [skills/](skills/) and `starship init` copies them into host
repositories. Use `writing` for docs and PR descriptions,
`starship-architecture` for where code lives, `starship-effect` for Effect
code, and the `oracles-*` skills for oracle work.

## Commands

- `bun run check`: `starship check --fast`, tests, oracles, build, the action
  bundle check, and the rules reference check (the CI gate).
  Run it before opening a PR.
- `bun run build`: writes the publishable package to `dist/` (see
  [Dependencies and releases](#dependencies-and-releases)).
- `bun run starship:check`: `starship check --fast`, which holds the types and
  Effect diagnostics, format, lint, and every other step but the oracles.
- `bun run typecheck`, `bun run lint`, `bun run test`, `bun run oracle`: one
  step each.
- `bun run starship <command>`: the CLI from source (`dag`, `explain <rule-id>`,
  `schemas`, `papercut triage`).
- `bun run starship explain <rule-id>`: a rule's reason, its fixes ranked
  `[safe]`, `[care]`, `[person]`, and an example.
- `bun run docs:rules`: regenerates [docs/reference/rules.md](docs/reference/rules.md)
  from every rule's `RuleMeta` after a rule change; `bun run docs:rules:check`
  fails when it drifts.
- `bun run build:action`: bundles
  [actions/oracle-cache/github.ts](actions/oracle-cache/github.ts) into its committed `bundle/`
  after a change to it, to `caches.ts`, or to an `@actions/*` version; `bun run build:action:check` fails when it
  drifts.
- `bun fmt`: formats the code (`bunfig.toml` `[fmt]`). Run it before every commit.
- `bun run starship schemas`: regenerates `schemas/*.schema.json` after a
  change to the `sunsets.yaml` or `papercuts.yaml` Effect Schemas.

## Architecture

- **One package, twelve modules:** `src/<module>/` for `core`, `dag`, `lint`,
  `effect`, `oracle`, `context`, `tsconfig`, `deadcode`, `papercut`, `sunset`,
  `testing`, and `cli`. Modules import each other by relative path (`../core/index.ts`);
  the `zones` in [starship.config.ts](starship.config.ts) enforce the graph in
  [CONTEXT-MAP.md](CONTEXT-MAP.md).
- **Public surface:** every subpath in `package.json` `exports` is public API.
  Docs, skills, templates, and messages name `@stacbuild/starship` or
  `@stacbuild/starship/<subpath>`. Oracle files import
  `@stacbuild/starship/oracle`, so the lock and the oracle lint rules see them.
- **Own files by export:** code that needs a file of this package (a lint
  plugin, the default Oxlint config, the oracle engine, `package.json` for
  skills, templates, and schemas) resolves it with
  `import.meta.resolve("@stacbuild/starship/<subpath>")`, never
  `import.meta.dir`. Bundling moves code into shared chunks, so only the
  `exports` map finds the same file from `src/` and from `dist/`.
- **Single-package repositories:** a root `package.json` without
  `"workspaces"` is one workspace at directory `.`. Keep that path working in
  workspace discovery, lint scopes, the oracle runner, and the lock.
- **Oracle engine:** `starship oracle` compiles `src/oracle/engine/` into a
  Bun program and checks every package in it; [CONTEXT-MAP.md](CONTEXT-MAP.md#oracle-engine)
  maps its files. A gap that differs from `starship oracle --exhaustive`
  is a bug in the engine, and so is another result, except `killed` or `type-error` for a
  [mistake in a schema](docs/reference/cli.md#mistakes-in-schemas).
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

- Contract tests use `bun:test` (`*.contract.test.ts`), test helpers live in
  `*.testkit.ts`, and `bun run test` skips oracle and E2E files.
- Oracle files (`*.oracle.test.ts`) run only through `bun run oracle`, which
  fails on a failing oracle, a surviving mutant, or unowned code in `src/core`.
- Never use `mock.module`, `vi.mock`, test doubles, snapshots, DOM renders,
  real timers, or shared state between tests. Every test writes to its own
  temporary directory.

## Dependencies and releases

- Pin exact versions. `bunfig.toml` requires versions at least 7 days old.
- [patches/](patches/) holds one Bun patch, of `@tanstack/oracles`, which
  `bun run build` copies into `dist/`. To upgrade that package, make the patch
  again with `bun patch`, then compare `bun run oracle` with
  `bun run oracle --exhaustive`.
- PR titles follow Conventional Commits (`feat:`, `fix:`, `chore:`); the
  squash-merge title drives Release Please, which opens the release PR and
  publishes to npm with provenance on merge.
- `starship lint` runs the `bun lint` built into the Bun that runs it
  (`process.execPath`) and refuses Bun older than 1.5.0.
- The root `package.json` is private and its `exports` point at `src/`, so
  tests, lint, and oracles run on sources without a build.
  [scripts/build.ts](scripts/build.ts) runs `bun build --library --splitting
  --target=bun` over every `exports` and `bin` entry and writes `dist/` as the
  published package: JavaScript, `.d.ts` files, a generated `package.json`,
  and the skills, templates, schemas, tsconfig, and docs. CI publishes it with
  `npm publish ./dist` and `pkg-pr-new publish ./dist`; pack it locally with
  `npm pack ./dist`.
