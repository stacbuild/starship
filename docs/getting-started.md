# Getting started

This guide takes a repository from no Starship to a passing `starship check` and `starship lint`,
then fixes a first finding. It covers single-package repositories and monorepos; the steps differ
only in how you declare workspaces.

## Requirements

- Bun 1.5.0 or later. `starship lint` runs the `bun lint` built into Bun.
- Node 22.15.0 or later, only for the oracle checks and replays that `starship oracle` runs
  [on Node](reference/cli.md#the-bun-engine).
- `@tanstack/oracles`, `vitest`, `fast-check`, and `esbuild`, only for `Starship.oracle()`
  (see [Oracles](#oracles)).
- `@effect/tsgo`, only when a tsconfig extends `@stacbuild/starship/effect/tsconfig.json`.

## Install and scaffold

```sh
bun add --dev --exact @stacbuild/starship
bunx starship init
```

`init` writes each file that does not exist yet and skips the rest (`--force` overwrites):

| File | Contents |
| :--- | :--- |
| `starship.config.ts` | Every discovered workspace, declared as kind `tooling`; the seven pyramid packs (`boundaries`, `tsconfig`, `lintBugs`, `lintStyle`, `deadCode`, `testing`, `prose`); and the `sunsets`, `papercuts`, and `context` packs |
| `AGENTS.md`, `CONTEXT-MAP.md`, `GLOSSARY.md` | Context-plane starters that `Starship.context()` checks |
| `sunsets.yaml`, `papercuts.yaml` | Empty ledgers with their schema comments |

It also links the ten Starship skills into `.agents/skills/` and `.claude/skills/`. The links point
into the installed package, so agents read the skills of the version you installed. Keep both
directories out of `.gitignore` so every checkout has the links.

Add the commands to `package.json`:

```json
{
  "scripts": {
    "lint": "starship lint",
    "oracle": "starship oracle",
    "starship:check": "starship check"
  }
}
```

## starship.config.ts

`init` declares every workspace as `tooling`, a kind that may depend on any other, so the DAG
check enforces only coverage and acyclicity. Give each workspace its real kind:

| Kind | Holds |
| :--- | :--- |
| `service` | Deployable backend composition roots: APIs, workers, jobs |
| `ui` | Browser frontends, with an optional thin server under `ui.serverPaths` |
| `domain` | Transport-neutral business services, with an optional `db` slice |
| `vendor` | External API clients and live adapters; with a `db` slice, a stateful vendor |
| `platform` | Runtime server foundations: database, HTTP, mail, observability |
| `shared` | Browser-safe pure values, schemas, and wire contracts |
| `tooling` | Dev, test, lint, CI, and release tooling that never ships |

### Monorepo

A root `package.json` with a `"workspaces"` field is a monorepo. Declare each workspace by package
name under `packages`, or by directory glob under `globs`:

```ts
import { Starship } from "@stacbuild/starship";

export default Starship.define({
  workspaces: {
    packages: {
      "@acme/api": { kind: "service" },
      "@acme/orders": { kind: "domain" },
      "@acme/model": { kind: "shared" },
    },
    globs: { "tooling/*": { kind: "tooling" } },
  },
  packs: [Starship.core(), Starship.sunsets(), Starship.papercuts(), Starship.context()],
});
```

Every discovered workspace must match one declaration, and every declaration must match a
workspace, so a renamed or deleted package fails `starship check` until the config follows.

`Starship.core()` turns on all seven pyramid packs at their defaults. The config `init` writes
lists them one by one instead, so you can drop a rung you are not ready for and add it back
later; the [adoption guide](guides/adopt-incrementally.md) walks the rungs in order.

### Single-package repository

A root `package.json` without `"workspaces"` is one workspace at directory `.`. Declare it by its
package name, and split it internally with `zones` (which layer may import which) and
`allowedPaths` (where non-test files may live):

```ts
import { Starship } from "@stacbuild/starship";

export default Starship.define({
  workspaces: {
    packages: {
      "acme-api": {
        kind: "service",
        allowedPaths: ["src", "*.config.ts"],
        zones: [
          { name: "http", paths: ["src/http"], allowZones: ["orders"] },
          { name: "orders", paths: ["src/orders"], allowZones: [] },
        ],
      },
    },
  },
  packs: [Starship.core(), Starship.sunsets(), Starship.papercuts(), Starship.context()],
});
```

Here `src/http` may import `src/orders`, and `src/orders` imports no other zone. The
[config reference](reference/config.md) lists every pack and option.

## Lint configuration in starship.config.ts

Starship compiles its Oxlint config internally from `starship.config.ts` into
`node_modules/.starship/` (auto-wiring `sunsets.yaml` waivers and quarantine plus the Effect and
oracle plugins whenever their packs are declared). No `oxlint.config.ts` file is needed. The
`boundaries`, `lintBugs`, `lintStyle`, `testing`, and `prose` packs choose which rule sets the
config holds, and `lintBugs` turns on type information.

To add ignore patterns, file overrides, or external package bans, add `Starship.oxlint(...)` and
`Starship.externalImports(...)` to `packs`:

```ts
import { Starship } from "@stacbuild/starship";

export default Starship.define({
  workspaces: {
    packages: {
      "@acme/api": { kind: "service" },
      "@acme/orders": { kind: "domain" },
      "@acme/model": { kind: "shared" },
    },
  },
  packs: [
    Starship.core(),
    Starship.effect(),
    Starship.oracle(),
    Starship.sunsets(),
    Starship.oxlint({
      ignorePatterns: ["**/routeTree.gen.ts"],
      overrides: [
        {
          files: ["apps/api/src/index.ts"],
          rules: { "typescript/consistent-type-definitions": "off" },
        },
      ],
    }),
    Starship.externalImports([
      { packages: ["hono"], from: { kind: ["domain", "shared"] }, why: "HTTP routing belongs in services." },
    ]),
  ],
});
```

Run `bunx starship lint --print-config <file>` to inspect the compiled Oxlint config for any file.

## First passing check

Replace the starter `<...>` placeholders in `AGENTS.md`, `CONTEXT-MAP.md`, and `GLOSSARY.md`.
Give each workspace that holds TypeScript a `tsconfig.json` that extends
`@stacbuild/starship/tsconfig.json` (or `@stacbuild/starship/effect/tsconfig.json`) and lists its
runtime `types` (for example `"types": ["bun"]`), then run:

```sh
bunx starship check
```

A clean `starship check` verifies Starship setup and runs every enabled check end to end:

```text
✓ setup: valid
✓ sunsets.yaml: 0 active, none due
✓ papercuts.yaml: 0 open, schema valid
✓ dag: 2 workspace(s), 1 production edge(s), acyclic
✓ tsconfig: 2 file(s) meet the floor
✓ context: 3 file(s) valid
✓ prose: clean across 12 file(s) (3 markdown)
✓ deadcode: 6 file(s) reachable, 0 unused export(s)
```

## Fix a finding

Declaring real kinds usually surfaces the first finding. Here `@acme/model` (`shared`) depends on
`@acme/db` (`platform`):

```text
✗ dag starship/kind-matrix: @acme/model (shared) must not use @acme/db (platform); dependencies point down service -> domain | vendor -> platform -> shared and ui -> shared, and only tooling depends on a service or ui package
    file: packages/model/package.json
    why: Dependencies point down service -> domain | vendor -> platform -> shared and ui -> shared, and only tooling depends on a service or ui package, so a change to a lower layer never has to know about the layers above it.
    fix:
      [care] Keep @acme/model (shared) pure: move the values it needs from @acme/db (platform) into @acme/model (shared), and make @acme/db (platform) depend on @acme/model (shared) instead.
      [care] Move the code both packages need into a package of a lower kind.
      [care] Invert the dependency: the lower package declares a port and the service wires it.
      [person] Ask the owner whether the package has the right kind.
    example:
      finding: @acme/model (shared) depends on @acme/db (platform)
      fixed: @acme/db depends on @acme/model, and @acme/model keeps only pure values.
    explain: starship explain starship/kind-matrix
```

A kind boundary finding puts the move for its exact pair of kinds first, as the `shared` to
`platform` fix above shows. Lint findings print the first fix inline and end with the same
pointer, such as ``(run `starship explain starship/kind-matrix`)``. Findings for file size, thin
shells, adapter branches, grab-bag names, and boundary imports then say what guards the code
(oracles, tests, or both), so a clean refactor gets checked. Run `starship explain <rule-id>` and
work down the fixes: a `[safe]` fix is small and local, a `[care]` fix changes structure and needs
review, and a `[person]` fix needs a human decision. Never turn a rule off to pass.

## Oracles

`Starship.oracle()` turns on the oracle rules, and `starship oracle` runs the `*.oracle.test.ts`
files through the gap check. It also turns on `oracle/require-oracle-tests`: every test file names
its kind (`*.oracle.test.ts`, `*.contract.test.ts`, or `*.e2e.test.ts`, with shared fixtures in
`*.testkit.ts`) and sits where its workspace kind allows it, and every `shared`, `domain`, and
`vendor` package becomes strict-owned. Rename the test files in the same PR, and stage the rest
with a sunset (see the [config reference](reference/config.md#test-kinds)). Keep oracle and E2E
files out of the ordinary test run with
`bun test --path-ignore-patterns='**/*.oracle.test.*' --path-ignore-patterns='**/*.e2e.test.*'`. The oracle toolchain, `@tanstack/oracles`, `vitest`, `fast-check`,
and `esbuild`, is an optional peer dependency of `@stacbuild/starship`: a repository without
oracles never installs it, and `starship check`, `lint`, `dag`, `explain`, and `init` run without
it. After you add `Starship.oracle()` to `packs`, run `starship oracle`:

```sh
bunx starship oracle
```

While a peer is missing, it exits 2 and prints the `bun add --dev --exact` command that installs
all four in the versions Starship is tested with. Run that command in each `package.json` that
declares `@stacbuild/starship`. The first run then builds [the Bun engine](reference/cli.md#the-bun-engine)
that runs the oracles, once for your lockfile. The `oracles-setup` skill walks through the rest of
the setup.

## Starship and the host repository

| Concern | Starship owns | The host repository owns |
| :--- | :--- | :--- |
| Layout and boundaries | The config schema and packs, the DAG check, `starship dag`, `starship explain`, per-kind lint rules, and zones | The directory layout and the kinds it declares |
| Tests and oracles | The test-kind grammar and placement, test-integrity and anti-tautology lint rules, the I/O walls, the oracle runtime and `oracle/*` rules, `starship oracle`, and the oracle lock | Running `bun test`, test databases, and writing the oracle and contract tests |
| E2E and post-deploy checks | The E2E lint rules and coverage check of `Starship.e2e()`, and the verification layers and bans in the [manifesto](manifesto.md) | E2E suites, PR previews, and post-deploy canaries |
| TypeScript and dead code | The strict tsconfig presets, the tsconfig floor check, and the dead-code check | Its tsconfigs beyond the floor, entry points, and the code it deletes |
| Context, prose, and ledgers | Context checks, the prose check, ledger schemas, starter templates, and skills | Its docs, vocabulary, active sunsets, and papercuts |

## Troubleshooting

- **Lint results differ from CI.** Run `starship lint` (or `bun run lint` with the script above),
  never raw `bun lint` without a `lint` script. Raw `bun lint` runs without `--type-aware` and
  `--no-inline-config`, and skips the `--doctor` and unlinted test file checks.
- **`starship check` reports `starship/stale-oxlint-config`.** Delete the standalone
  `oxlint.config.*` or `.oxlintrc.*` file after moving any `ignorePatterns`, `overrides`, or
  `externalImports` into `starship.config.ts`.
- **`starship lint` exits 2 after a clean lint.** `--doctor` found a rule that does not run or a
  file Oxlint cannot lint, or a test file is outside the lint. Fix the config or the file name it
  prints.
- **`starship check` fails on `starship/config`.** `starship.config.ts` is missing or fails its
  schema; the message names the field.
- **`starship check` reports `starship/retired-lint-rule`.** `Starship.oxlint` or a sunset
  `waiveLint` still names `starship/no-em-dash`. Delete the entry; the `prose` step reports
  em-dashes, and `Starship.prose({ exclude })` takes whole content trees out of it.
- **`starship check` reports `starship/dead-file` for a file a tool loads by name.** Add its path
  to `Starship.deadCode({ entry })`.

Next: [adopt modules one at a time](guides/adopt-incrementally.md), [set up CI](guides/ci.md), and
[cache oracle runs in CI](guides/cache-oracles.md).
