# Getting started

This guide takes a repository from no Starship to a passing `starship check` and `starship lint`,
then fixes a first finding. It covers single-package repositories and monorepos; the steps differ
only in how you declare workspaces.

## Requirements

- Bun 1.5.0 or later. Starship runs the `bun check`, `bun fmt`, and `bun lint` built into Bun, and
  `starship oracle` runs your oracles on Bun.
- `@effect/tsgo` 0.68.0 or later in the root `devDependencies`, only with `Starship.effect()`.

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
| `CLAUDE.md` | The line `@AGENTS.md`, so Claude Code loads `AGENTS.md` |
| `sunsets.yaml`, `papercuts.yaml` | Empty ledgers with their schema comments |

It also copies the ten Starship skills into `.agents/skills/` and links each one from
`.claude/skills/`. Commit both directories, so agents find the skills in a fresh worktree before
`bun install` runs. `starship check` fails when a copy differs from the installed version: after
each upgrade of `@stacbuild/starship`, run `bunx starship init` again and commit the result.

The format step skips both directories. Unless `bunfig.toml` already ignores their Markdown, `init`
also lists them in `.prettierignore`, so a plain `bun fmt` leaves the copies alone.

### Upgrade from symlinked skills

Starship 0.9.1 and earlier linked the skills into `node_modules`, and `starship check` now reports
each of those links as `starship/skill-copies`. Run `bunx starship init` once, without `--force`:
it replaces each link with a copy, adds `CLAUDE.md` when it is missing, and keeps every file you
already have. Then commit `.agents/skills`, `.claude/skills`, and `CLAUDE.md`.

Run `bun fmt` once: `starship check` fails on an unformatted file. To leave files out, list them in
`ignorePatterns` of the `[fmt]` section in `bunfig.toml`.

Add one script to the root `package.json`, next to the tasks only your repository has:

```json
{
  "scripts": {
    "check": "starship check && turbo run test build"
  }
}
```

`starship check` runs the types, format, lint, boundaries, and oracles of every workspace. A
workspace needs no `typecheck`, `lint`, `format:check`, or `oracle` script of its own.

## starship.config.ts

`init` declares every workspace as `tooling`, a kind that may depend on any other, so the DAG
check enforces only coverage and acyclicity. Give each workspace its real kind:

| Kind | Holds |
| :--- | :--- |
| `service` | Deployable backend composition roots: APIs, workers, jobs |
| `ui` | Web and mobile frontends, with an optional thin server under `ui.serverPaths`, and component libraries they share (`ui: { library: true }`) |
| `domain` | Transport-neutral business services, with an optional `db` slice |
| `vendor` | External API clients and live adapters; with a `db` slice, a stateful vendor |
| `platform` | Runtime server foundations: database, HTTP, mail, observability |
| `shared` | Browser-safe and mobile-safe pure values, schemas, and wire contracts |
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
      ignorePatterns: ["apps/api/src/generated.ts"],
      overrides: [{ files: ["apps/api/src/legacy.ts"], rules: { "no-console": "off" } }],
    }),
    Starship.externalImports([
      { packages: ["moment"], from: { kind: ["domain", "shared"] }, why: "Effect DateTime owns dates." },
    ]),
  ],
});
```

Run `bunx starship lint --print-config <file>` to inspect the compiled Oxlint config for any file.

## First passing check

Replace the starter `<...>` placeholders in `AGENTS.md`, `CONTEXT-MAP.md`, and `GLOSSARY.md`.
Give each workspace that holds TypeScript a `tsconfig.json` that extends
`@stacbuild/starship/tsconfig.json` (or `@stacbuild/starship/effect/tsconfig.json` with Effect,
and `@stacbuild/starship/effect/tsconfig.hybrid.json` for `ui` and `tooling` workspaces) and lists its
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
✓ typecheck: 2 project(s) pass bun check
✓ format: every file is formatted

$ starship lint

✓ check: passed
```

## Fix a finding

Declaring real kinds usually surfaces the first finding. Here `@acme/model` (`shared`) depends on
`@acme/db` (`platform`):

```text
✗ dag starship/kind-matrix: @acme/model (shared) must not use @acme/db (platform); dependencies point down service -> domain | vendor -> platform -> shared and ui -> ui library -> shared, and only tooling depends on a service or an app ui package
    file: packages/model/package.json
    why: Dependencies point down service -> domain | vendor -> platform -> shared and ui -> ui library -> shared, and only tooling depends on a service or an app ui package, so a change to a lower layer never has to know about the layers above it. A platform package that declares platform: { serviceOnly: true } serves only service packages, ui server paths, tooling, and other serviceOnly platform packages, so retries and error reporting stay out of domain code.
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
files out of the ordinary test run: [`starship-test`](guides/test-with-bun.md) does, and so does
`bun test --path-ignore-patterns='**/*.oracle.test.*' --path-ignore-patterns='**/*.e2e.test.*'`.
Oracles need no other package. After you add `Starship.oracle()` to `packs`, run `starship oracle`:

```sh
bunx starship oracle
```

The first run builds [the Bun engine](reference/cli.md#the-bun-engine) that runs the oracles, once
for your lockfile. The `oracles-setup` skill walks through the rest of the setup.

## Starship and the host repository

| Concern | Starship owns | The host repository owns |
| :--- | :--- | :--- |
| Layout and boundaries | The config schema and packs, the DAG check, `starship dag`, `starship explain`, per-kind lint rules, and zones | The directory layout and the kinds it declares |
| Tests and oracles | The test-kind grammar and placement, test-integrity and anti-tautology lint rules, the I/O walls, the oracle runtime and `oracle/*` rules, `starship oracle`, the oracle lock, and the [Bun test harness](guides/test-with-bun.md) with its optional test databases | Choosing its test command, installing PostgreSQL, and writing the oracle and contract tests |
| E2E and post-deploy checks | The E2E lint rules and coverage check of `Starship.e2e()`, and the verification layers and bans in the [manifesto](manifesto.md) | E2E suites, PR previews, and post-deploy canaries |
| TypeScript, format, and dead code | The strict tsconfig presets, the tsconfig floor check, the type check, the format check, and the dead-code check | Its tsconfigs beyond the floor, its `[fmt]` settings, entry points, and the code it deletes |
| Context, prose, and ledgers | Context checks, the prose check, ledger schemas, starter templates, and skills | Its docs, vocabulary, active sunsets, and papercuts |

## Troubleshooting

- **Lint results differ from CI.** Run `starship lint`, never raw `bun lint`. Raw `bun lint` runs without `--type-aware` and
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
- **`starship check` reports `starship/unhonored-waiver`.** A sunset `waiveLint` names a `starship/`
  rule that no waiver can switch off, such as `starship/tsconfig-floor`. The finding lists the check
  rules `waiveLint` covers. Correct the rule ID, or delete the entry and fix the finding.
- **`starship check` reports `starship/broad-oracle-test-waiver`.** A sunset `waiveLint` for
  `oracle/require-oracle-tests` names a directory or a glob. List each test file that still waits by
  its exact path.
- **A new file fails a rule that its directory waives.** A `waiveLint` for a directory or a glob
  never covers [a file you just added](reference/cli.md#new-files-under-a-waived-directory). Fix the
  finding in the new file.
- **`starship check` reports `starship/unused-export` in the entry file of a private package.** No
  other package imports the export, so delete it. When the package is published, set
  `Starship.deadCode({ packageExports: "public" })`.
- **`starship check` reports `starship/dead-file` for a file a tool loads by name.** Add its path
  to `Starship.deadCode({ entry })`.

Next: [adopt modules one at a time](guides/adopt-incrementally.md), [set up CI](guides/ci.md), and
[share oracle results](guides/cache-oracles.md).
