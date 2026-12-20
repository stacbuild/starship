# <Project Name> context map

A 1-page orientation map of the repository: how workspace packages declare
their kind in the root `starship.config.ts`, what may depend on what, and what
each package owns.

## Package kinds and dependency DAG

[starship.config.ts](starship.config.ts) declares every workspace's kind
(exact names under `packages`, directories under `globs`); no `package.json`
carries a `"starship"` block. In a monorepo the workspaces are the packages the
root `package.json` lists under `"workspaces"`. A single-package repository has
one workspace, the root package at directory `.`, and splits it internally with
`zones` and `allowedPaths`. `@stacbuild/starship/core` judges every edge in
`starship check` and in lint, and `starship explain <rule-id>` explains any
finding:

| Kind | May depend on | Must never import |
| :--- | :--- | :--- |
| `app` | `domain`, `vendor`, `platform`, `shared` | Other `app`s, ORM queries outside tests; UI browser files import only `shared` |
| `domain` | `platform` (its own `db` slice only), `shared` | Other `domain`s, `vendor`s, `app`, `Effect.run*`, HTTP/worker/UI, raw `fetch` |
| `vendor` | `platform`, `shared` | `domain`, other `vendor`s, `app`, the database package without a `db` slice |
| `platform` | `platform`, `shared` | `domain`, `vendor`, `app` |
| `shared` | `shared` | `node:*` and `bun:*` outside tests, every other kind |
| `tooling` | Anything needed for build, test, and ops | Never imported by production packages outside `devDependencies` and tests |

A stateful `vendor` (one with `db`) owns its slice like a domain: it has a
`CONTEXT.md` and passes the Deletion Test (deleting it removes its tables and
nothing else).

## Workspace index

| Workspace | Kind | Owns |
| :--- | :--- | :--- |
| `<workspace directory, or . for a single package>` | `<kind>` | <What this workspace owns> |

## Context plane files

- [starship.config.ts](starship.config.ts): every workspace's kind, the packs, and repository rules.
- [oxlint.config.ts](oxlint.config.ts): the lint config compiled from `starship.config.ts`.
- [AGENTS.md](AGENTS.md): concise operational rules, commands, testing bans, and comment routing.
- [CONTEXT-MAP.md](CONTEXT-MAP.md): this 1-page repository map.
- [GLOSSARY.md](GLOSSARY.md): canonical ubiquitous-language definitions.
- [sunsets.yaml](sunsets.yaml): planned temporary workarounds with retirement triggers.
- [papercuts.yaml](papercuts.yaml): unplanned repository friction for structural triage.
