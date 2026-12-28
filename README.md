# Starship

[![npm version][npm-badge]][npm] [![CI][ci-badge]][ci] [![MIT license][license-badge]][license]

Starship turns a TypeScript repository's architecture, lint policy, and test laws into checks that fail CI.
You declare each workspace's kind and the policy packs once in `starship.config.ts`, and every finding names its
rule and ranked fixes. The host keeps its runtime: Starship runs no browsers, previews, or deploys, and starts Postgres only for `starship-test --postgres`.

## Requirements

- Bun 1.5.0 or later: Starship runs its built-in `bun check`, `bun fmt`, and `bun lint`, and runs your oracles on it.
- `@effect/tsgo` 0.68.0 or later when `Starship.effect()` is in `packs`: it checks types and Effect diagnostics in one pass.
- Starship is `0.x`: a minor release can change a rule, so pin the exact version and read [CHANGELOG.md](https://github.com/stacbuild/starship/blob/main/CHANGELOG.md).

## Install

```sh
bun add --dev --exact @stacbuild/starship
bunx starship init
```

`init` writes any missing `starship.config.ts`, context docs, `CLAUDE.md`, and ledgers, and copies
the Starship skills into `.agents/skills/`, linked from `.claude/skills/`. Commit both, and run `init` again after each upgrade.

## Quick start

`init` declares every workspace as `tooling`. Give each its kind: `service`, `ui`, `domain`, `vendor`, `platform`, `shared`, or `tooling`.
`Starship.core()` turns on all seven pyramid packs (`boundaries`, `tsconfig`, `lintBugs`, `lintStyle`, `deadCode`,
`testing`, `prose`); start from `Starship.boundaries()` to [adopt them one rung at a time](docs/guides/adopt-incrementally.md).

```ts
// starship.config.ts
import { Starship } from "@stacbuild/starship";

export default Starship.define({
  workspaces: { packages: { "@acme/api": { kind: "service" }, "@acme/model": { kind: "shared" } } },
  packs: [Starship.core(), Starship.sunsets(), Starship.papercuts(), Starship.context()],
});
```

```sh
bunx starship check        # everything: setup, ledgers, DAG, tsconfig, context, prose, dead code, lock, types, format, lint, oracles
bunx starship check --fast # everything but the oracles; still finds code no oracle owns
bunx starship check --fast --summary # counts by rule and workspace instead of each finding
bunx starship typecheck    # types, and Effect diagnostics with Starship.effect(), in every workspace
bunx starship lint         # Oxlint compiled automatically from starship.config.ts
bunx starship oracle       # every *.oracle.test.ts file through the gap check
bunx starship next         # the one next objective toward Full Starship; exit 0 when none is left
bunx starship laws --diff  # the oracle laws that differ from oracles.lock, grouped for human review
```

```text
$ bunx starship lint
packages/model/src/utils.ts:1:1: error starship(no-junk-drawer-files): "utils.ts" names a grab bag, not the concept it owns. [care] Move each export to a module named after the concept it owns, such as invoice.ts, refund-policy.ts, or http-client.ts, keep each type beside the code that produces it, and delete the grab bag. (run `starship explain starship/no-junk-drawer-files`)
$ bunx starship explain starship/no-junk-drawer-files
starship/no-junk-drawer-files
  why: A module named types, helpers, utils, common, misc, shared, or stuff, or a numbered part split, says nothing about what it owns, so unrelated code collects in it and every reader has to open it to find out.
  fix:
    [care] Move each export to a module named after the concept it owns, such as invoice.ts, refund-policy.ts, or http-client.ts, keep each type beside the code that produces it, and delete the grab bag.
    [person] Ask the owner to record a sunset waiveLint entry while the exports move.
  example:
    finding: src/utils.ts exports formatPrice, retryFetch, and the Order type
    fixed: src/price.ts exports formatPrice, src/http/client.ts owns the retry, and Order lives in src/order.ts
```

## Use with a coding agent

`init` copies ten skills: `starship-architecture`, `starship-effect`, `writing`, `sunsets`, `log-papercut`, `oracles-explore`,
`oracles-design`, `oracles-review`, `oracles-evaluate-review`, and `oracles-setup`. Paste this prompt to start:

```text
Read AGENTS.md and the starship-architecture skill, then run `bunx starship next` and do what it prints: fix the
setup, cluster, or rung it names, run its verify command, and run `bunx starship next` again until it exits 0. Stop
and ask me at every human gate; once I approve the laws, run `bunx starship oracle lock` yourself. Never relax a rule or edit oracles.lock to make a check pass.
```

`starship next` ranks every finding into clusters and, once the checks pass, names the next rung of the
[adoption ladder](docs/guides/adopt-incrementally.md) with the snippet to add (see the [CLI reference](docs/reference/cli.md#next)).

## What Starship checks

| Module | What it enforces ([all 39 exports](docs/reference/exports.md)) |
| :--- | :--- |
| [`core`](docs/reference/exports.md#core) | The config schema, packs, policy evaluators, and rule metadata |
| [`dag`](docs/reference/exports.md#dag) | Declared workspaces, kind boundaries, and an acyclic dependency graph |
| [`lint`](docs/reference/exports.md#lint) | Import boundaries, zones, bug and style rules, test integrity, file size, and thin shells |
| [`tsconfig`](docs/reference/exports.md#tsconfig) | Strict tsconfig presets and the floor every workspace tsconfig keeps |
| [`deadcode`](docs/reference/exports.md#deadcode) | Source files no entry reaches and exports no module imports |
| [`effect`](docs/reference/exports.md#effect) | Effect services, typed errors, and determinism in business code |
| [`oracle`](docs/reference/exports.md#oracle) | Oracle laws, mutation gap checks, and the human-approved law lock |
| [`context`](docs/reference/exports.md#context) | Context-doc line caps, live links, em-dashes in every text file, and mechanical prose rules |
| [`sunset`](docs/reference/exports.md#sunset) | Temporary workarounds with retirement triggers and expiry dates |
| [`papercut`](docs/reference/exports.md#papercut) | A schema-checked ledger of repository friction for triage |
| [`testing`](docs/reference/exports.md#testing) | Effect tests on `bun test`, a guard against real timers, and a Postgres database per test |
| [`cli`](docs/reference/exports.md#cli) | The `starship` binary that runs every check and picks the next objective |

## Documentation

- Guides: [getting started](docs/getting-started.md), [adopting incrementally](docs/guides/adopt-incrementally.md), [CI setup](docs/guides/ci.md), [testing with Bun](docs/guides/test-with-bun.md), and [sharing oracle results](docs/guides/cache-oracles.md)
- Reference: [CLI](docs/reference/cli.md), [config](docs/reference/config.md), [exports](docs/reference/exports.md), and [rules](docs/reference/rules.md)
- Background: the [manifesto](docs/manifesto.md) and its [influences](docs/influences.md)

## Contributing

Read [CONTRIBUTING.md](https://github.com/stacbuild/starship/blob/main/CONTRIBUTING.md), and report vulnerabilities as [SECURITY.md](https://github.com/stacbuild/starship/blob/main/SECURITY.md) describes.

## License

[MIT](LICENSE)

[npm-badge]: https://img.shields.io/npm/v/@stacbuild/starship
[npm]: https://www.npmjs.com/package/@stacbuild/starship
[ci-badge]: https://github.com/stacbuild/starship/actions/workflows/ci.yml/badge.svg?branch=main
[ci]: https://github.com/stacbuild/starship/actions/workflows/ci.yml
[license-badge]: https://img.shields.io/npm/l/@stacbuild/starship
[license]: LICENSE
