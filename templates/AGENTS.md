# <Project Name>

<One-paragraph summary of the system, stack, and deployment cadence.>

Start here for orientation:
- [CONTEXT-MAP.md](CONTEXT-MAP.md): 1-page repository map, package-kind DAG, and workspace index.
- [GLOSSARY.md](GLOSSARY.md): canonical domain vocabulary.
- [starship.config.ts](starship.config.ts): every workspace's kind, the Starship packs, and repository rules.
- [sunsets.yaml](sunsets.yaml): planned temporary scaffolding with retirement triggers (never hot-loaded; managed via the `sunsets` skill).
- [papercuts.yaml](papercuts.yaml): unplanned repository friction (written via the `log-papercut` skill).

Skills live in `.agents/skills` (symlinked into `.claude/skills`; `starship init` links Starship's). Use `sunsets` for planned temporary scaffolding, `log-papercut` for unexpected friction, `writing` for docs and replies, `starship-architecture` for where code lives (kinds, file names, splits), `starship-effect` for services, errors, models, and HTTP API groups, and the `oracles-*` skills for oracle work.

## Commands

- `bun run check`: full CI gate (`starship check`, then the repository's own tests and builds).
- `bunx starship check`: types and Effect diagnostics, format, lint, boundaries, dead code, ledgers, `oracles.lock`, and every oracle, over the whole workspace (`--fast` skips the oracles). No workspace needs its own `typecheck`, `lint`, or `oracle` script.
- `bunx starship typecheck`: the types of every workspace, with Effect diagnostics when `Starship.effect()` is in `packs`.
- `bunx starship lint`: Oxlint through `bun lint`, compiled automatically from [starship.config.ts](starship.config.ts).
- `bunx starship oracle`: runs every `*.oracle.test.ts` file through the gap check; it fails on a failing oracle, a surviving mutant, or a gap.
- `bunx starship explain <rule-id>`: prints why a rule exists, its fixes ranked `[safe]`, `[care]`, `[person]`, and an example.
- `bunx starship next`: prints the one next objective (a setup fix, a finding cluster, or the next adoption rung). Loop it until it exits 0, and stop at every human gate (`■ next: stop for human approval`) to ask the user.
- `bun fmt`: format all files before committing.

## Architecture, lint, and comments

- **Boundaries:** Declare every workspace's kind in [starship.config.ts](starship.config.ts), never in `package.json`, and follow the package-kind DAG in [CONTEXT-MAP.md](CONTEXT-MAP.md). Run `starship explain <rule-id>` for any finding.
- **No temporary deploy-skew shims:** Any deliberate temporary workaround requires an entry in [sunsets.yaml](sunsets.yaml) via the `sunsets` skill.
- **Refactor-first linting:** Fix lint and type errors cleanly rather than relaxing rules, adding `as`/`!`, or leaving `console.*` in prod or test code.
- **Writing (docs and chat):** Follow the `writing` skill in docs and chat: lead with the answer or decision, use plain verbs and exact names, zero em-dashes, no filler openers or closers, and answer only what was asked (`starship check` enforces mechanical prose rules).
- **Effect 4:** Read `node_modules/effect/AGENTS.md` completely before writing Effect code. The `starship-effect` skill overrides its service example.
- **Zero prose comments:** Route domain rules to oracle files (`*.oracle.test.ts`), architecture to `CONTEXT-MAP.md` / `CONTEXT.md`, workarounds to `sunsets.yaml`, friction to `papercuts.yaml`, external quirks to tests/vendor oracles, and history to git.

## Tests

Every test file names its kind: `*.oracle.test.ts` states laws over pure behavior (run by `bunx starship oracle`), `*.contract.test.ts` checks our code against a real boundary such as Postgres or HTTP (in `domain` and `vendor` packages, only under `src/repo/` and `src/http/`), and `*.e2e.test.ts` drives a running stack from the E2E workspace. Shared fixtures, models, and drivers live in `*.testkit.ts` files, which register no test and which production code never imports. Four hard bans: no change-detector mirrors/tombstones, no testing providers/Postgres/OS/SDKs, no speculative micro-races, and no `mock.module` / `vi.mock` (use Effect `Layer`s); lint also bans spies, snapshots, and DOM render tests.

`oracles.lock` holds the human-reviewed oracle laws once `Starship.oracle({ lock: {} })` turns it on, and `starship check` fails when a law differs from it. Never edit `oracles.lock` or run `bunx starship oracle lock` without explicit user approval; show the law diff to the user first.
