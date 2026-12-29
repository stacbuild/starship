# <Project Name>

<One-paragraph summary of the system, stack, and deployment cadence.>

Start here for orientation:
- [CONTEXT-MAP.md](CONTEXT-MAP.md): 1-page repository map, package-kind DAG, and workspace index.
- [GLOSSARY.md](GLOSSARY.md): canonical domain vocabulary. Each `domain` and stateful `vendor` package adds its own nouns in its `GLOSSARY.md`, and never redefines a root term.
- [starship.config.ts](starship.config.ts): every workspace's kind, the Starship packs, and repository rules.
- [sunsets.yaml](sunsets.yaml): planned temporary scaffolding with retirement triggers (never hot-loaded; managed via the `sunsets` skill).
- [papercuts.yaml](papercuts.yaml): unplanned repository friction (written via the `log-papercut` skill).

Skills live in `.agents/skills`, with links in `.claude/skills`. Commit both. `bunx starship init` copies Starship's skills there; run it after every `@stacbuild/starship` upgrade, and never edit a copy. Use `sunsets` for planned temporary scaffolding, `log-papercut` for unexpected friction, `writing` for docs and replies, `starship-architecture` for where code lives (kinds, file names, splits), `starship-effect` for services, errors, models, and HTTP API groups, and the `oracles-*` skills for oracle work.

## Commands

- `bun run check`: full CI gate (`starship check`, then the repository's own tests and builds).
- `bunx starship check`: types and Effect diagnostics, format, lint, boundaries, dead code, ledgers, `oracles.lock`, and every oracle, over the whole workspace (`--fast` skips the oracles, and still fails on code no oracle owns in a strict package). No workspace needs its own `typecheck`, `lint`, or `oracle` script.
- `bunx starship check --fast --since <commit>`: labels each finding `[new]` or `[inherited]` from that commit, and exits 0 when none is new. Branch parallel agents from a passing commit whenever possible, and give them this command when it still has findings.
- `bunx starship typecheck`: the types of every workspace, with Effect diagnostics when `Starship.effect()` is in `packs`.
- `bunx starship lint`: Oxlint through `bun lint`, compiled automatically from [starship.config.ts](starship.config.ts).
- `bunx starship oracle`: runs every `*.oracle.test.ts` file through the gap check; it fails on a failing oracle, a surviving mutant, or a gap.
- `bunx starship explain <rule-id>`: prints why a rule exists, its fixes ranked `[safe]`, `[care]`, `[person]`, and an example.
- `bunx starship next`: prints the one next objective (a setup fix, a finding cluster, or the next adoption rung). Loop it until it exits 0, and stop at every human gate (`■ next: stop for human approval`) to ask the user. During a feature, use `bunx starship check --keep-going` instead: `next` stops at the `oracles.lock` gate first, and a plain `check` skips the oracles while `lock` fails.
- `bun fmt`: format all files before committing.

## Architecture, lint, and comments

- **Boundaries:** Declare every workspace's kind in [starship.config.ts](starship.config.ts), never in `package.json`, and follow the package-kind DAG in [CONTEXT-MAP.md](CONTEXT-MAP.md). Run `starship explain <rule-id>` for any finding.
- **Log friction:** When `starship check` or another tool fails and you work around it, or a rule, doc, or skill misleads you, add an entry to [papercuts.yaml](papercuts.yaml) with the `log-papercut` skill before you finish.
- **No temporary deploy-skew shims:** Any deliberate temporary workaround requires an entry in [sunsets.yaml](sunsets.yaml) via the `sunsets` skill.
- **Markdown files:** Write no `README.md`, `CONTEXT.md`, or other Markdown inside a package except the `GLOSSARY.md` of a `domain` or stateful `vendor`. `starship/allowed-markdown` rejects the rest.
- **Refactor-first linting:** Fix lint and type errors cleanly rather than relaxing rules, adding `as`/`!`, or leaving `console.*` in prod or test code.
- **Writing (docs and chat):** Follow the `writing` skill in docs and chat: lead with the answer or decision, use plain verbs and exact names, zero em-dashes, no filler openers or closers, and answer only what was asked (`starship check` enforces mechanical prose rules).
- **Effect 4:** Read `node_modules/effect/AGENTS.md` completely before writing Effect code. The `starship-effect` skill overrides its service example.
- **Zero prose comments:** Route domain rules to oracle files (`*.oracle.test.ts`), domain nouns to `GLOSSARY.md`, architecture to `CONTEXT-MAP.md` or `docs/`, workarounds to `sunsets.yaml`, friction to `papercuts.yaml`, external quirks to tests/vendor oracles, and history to git.

## Tests

Every test file names its kind: `*.oracle.test.ts` states laws over pure behavior (run by `bunx starship oracle`), `*.contract.test.ts` checks our code against a real boundary such as Postgres or HTTP (in `domain` and `vendor` packages, only under `src/repo/` and `src/http/`), and `*.e2e.test.ts` drives a running stack from the E2E workspace. Shared fixtures, models, and drivers live in `*.testkit.ts` files, which register no test and which production code never imports. Four hard bans: no change-detector mirrors/tombstones, no testing providers/Postgres/OS/SDKs, no speculative micro-races, and no `mock.module` / `vi.mock` (use Effect `Layer`s); lint also bans spies, snapshots, and DOM render tests.

`oracles.lock` holds the human-reviewed oracle laws once `Starship.oracle()` is in `starship.config.ts`, and `starship check` fails when a law differs from it. It is the single human gate for oracle work:

1. Do not stop mid-feature for law approval. Implement the feature, write the `*.oracle.test.ts` files with the laws you propose, close every gap `bunx starship oracle` reports, and get tests, build, and the rest of `bunx starship check --keep-going` green. Leave only `oracles.lock` untouched.
2. Then stop once. Print `bunx starship laws --diff` verbatim, add concrete input and output examples for each subtle or lossy rule, and ask for approval.
3. Once the user approves, run `bunx starship oracle lock` yourself, never ask them to, and finish the pull request. If they want a law changed, change the law, the oracle, and the code, then print the new diff.

Never edit `oracles.lock` by hand or lock without that approval.
