# Getting started

This guide takes a repository from no Starship to a passing `starship check` and `starship lint`,
then fixes a first finding. It covers single-package repositories and monorepos; the steps differ
only in how you declare workspaces.

## Requirements

- Bun 1.5.0 or later. `starship lint` runs the `bun lint` built into Bun.
- Node 22.15.0 or later, only for `starship oracle`.
- `@tanstack/oracles`, `vitest`, `fast-check`, and `esbuild`, only for `Starship.oracle()`
  (see [Oracles](#oracles)).
- `@types/bun` and a `tsconfig.json` that includes `oxlint.config.ts`, so type-aware lint can
  type `import.meta.dir`.
- `@effect/tsgo`, only when a tsconfig extends `@stacbuild/starship/effect/tsconfig.json`.

## Install and scaffold

```sh
bun add --dev --exact @stacbuild/starship
bunx starship init
```

`init` writes each file that does not exist yet and skips the rest (`--force` overwrites):

| File | Contents |
| :--- | :--- |
| `starship.config.ts` | Every discovered workspace, declared as kind `tooling`, and the `core`, `sunsets`, `papercuts`, and `context` packs |
| `oxlint.config.ts` | `toOxlintConfig(config, { root: import.meta.dir })` |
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
| `app` | Deployable composition roots and UI |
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
      "@acme/api": { kind: "app" },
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
        kind: "app",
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

## oxlint.config.ts

The minimal config `init` writes compiles the policy once and lints every workspace by its kind:

```ts
import { toOxlintConfig } from "@stacbuild/starship/lint";
import config from "./starship.config.ts";

export default toOxlintConfig(config, { root: import.meta.dir });
```

A full config adds the sunset waivers, the Effect and oracle plugins, external import bans, and
extra rules:

```ts
import { createEffectJsPlugin } from "@stacbuild/starship/effect";
import { toOxlintConfig } from "@stacbuild/starship/lint";
import { createOracleJsPlugin } from "@stacbuild/starship/oracle/lint";
import {
  quarantinedPaths,
  sunsetImportWaivers,
  sunsetLintOverrides,
} from "@stacbuild/starship/sunset";
import config from "./starship.config.ts";

const root = import.meta.dir;

export default toOxlintConfig(config, {
  root,
  waivers: sunsetImportWaivers(root),
  quarantinePaths: quarantinedPaths(root),
  lintOverrides: sunsetLintOverrides(root),
  jsPlugins: [createEffectJsPlugin(), createOracleJsPlugin()],
  externalImports: [
    { packages: ["hono"], from: { kind: ["domain", "shared"] }, why: "HTTP routing belongs in apps." },
  ],
  extraRules: {
    "oracle/require-oracle-tests": ["error", { frozen: [] }],
  },
});
```

- `waivers`, `quarantinePaths`, and `lintOverrides` read `sunsets.yaml`, so an active sunset can
  allow an exact import, block new imports of its paths, or turn a rule off for its paths. Pass
  the ledger path as the second argument when `Starship.sunsets({ file })` moves it.
- The `starship-effect/*` rules need both `createEffectJsPlugin()` and `Starship.effect()` in
  `packs`; the `oracle/*` rules need both `createOracleJsPlugin()` and `Starship.oracle()`.
- `externalImports` bans external packages from the workspaces `from` selects.
- `extraRules` sets rule entries last. Starship adds the workspace table to the kind-aware rules,
  such as `oracle/require-oracle-tests`.

## First passing check

```sh
bunx starship check
bunx starship lint
```

A clean `starship check` prints one line per section:

```text
✓ sunsets.yaml: 0 active, none due
✓ papercuts.yaml: 0 open, schema valid
✓ dag: 2 workspace(s), 1 production edge(s), acyclic
✓ context: 3 file(s) valid
✓ prose: clean across 12 file(s) (3 markdown)
```

## Fix a finding

Declaring real kinds usually surfaces the first finding. Here `@acme/model` (`shared`) depends on
`@acme/db` (`platform`):

```text
✗ dag starship/kind-matrix: @acme/model (shared) must not use @acme/db (platform); dependencies point down app -> domain | vendor -> platform -> shared
    file: packages/model/package.json
    why: Dependencies point down app -> domain | vendor -> platform -> shared, so a change to a lower layer never has to know about the layers above it.
    fix:
      [safe] Move the code both packages need into a package of a lower kind.
      [care] Invert the dependency: the lower package declares a port and the app wires it.
      [person] Ask the owner whether the package has the right kind.
    example:
      finding: @acme/model (shared) depends on @acme/db (platform)
      fixed: @acme/db depends on @acme/model, and @acme/model keeps only pure values.
    explain: starship explain starship/kind-matrix
```

Lint findings print the first fix inline and end with the same pointer, such as
``(run `starship explain starship/kind-matrix`)``. Run `starship explain <rule-id>` and work down
the fixes: a `[safe]` fix is small and local, a `[care]` fix changes structure and needs review,
and a `[person]` fix needs a human decision. Never turn a rule off to pass.

## Oracles

`Starship.oracle()` turns on the oracle rules, and `starship oracle` runs the `*.oracle.test.ts`
files through the gap check. The oracle toolchain, `@tanstack/oracles`, `vitest`, `fast-check`,
and `esbuild`, is an optional peer dependency of `@stacbuild/starship`: a repository without
oracles never installs it, and `starship check`, `lint`, `dag`, `explain`, and `init` run without
it. After you add `Starship.oracle()` to `packs`, run `starship oracle`:

```sh
bunx starship oracle
```

While a peer is missing, it exits 2 and prints the `bun add --dev --exact` command that installs
all four in the versions Starship is tested with. Run that command in each `package.json` that
declares `@stacbuild/starship`. The `oracles-setup` skill walks through the rest of the setup.

## Starship and the host repository

| Concern | Starship owns | The host repository owns |
| :--- | :--- | :--- |
| Layout and boundaries | The config schema and packs, the DAG check, `starship dag`, `starship explain`, per-kind lint rules, and zones | The directory layout and the kinds it declares |
| Tests and oracles | Test-integrity lint rules, the oracle runtime and `oracle/*` rules, `starship oracle`, and the oracle lock | Running `bun test`, test databases, and writing the oracle files |
| E2E and smoke checks | The verification layers and bans in the [manifesto](manifesto.md) | E2E suites, PR previews, and post-deploy smoke checks |
| Context, prose, and ledgers | Context checks, the prose linter, ledger schemas, starter templates, and skills | Its docs, vocabulary, active sunsets, and papercuts |

## Troubleshooting

- **Lint results differ from CI.** Run `starship lint` (or `bun run lint` with the script above),
  never raw `bun lint` without a `lint` script. Raw `bun lint` runs without `--type-aware` and
  `--no-inline-config`, and skips the `--doctor` and unlinted test file checks.
- **`typescript(no-unsafe-assignment)` on `import.meta.dir` in `oxlint.config.ts`.** Install
  `@types/bun` and include `oxlint.config.ts` in a `tsconfig.json` with `"types": ["bun"]`.
- **`starship lint` exits 2 after a clean lint.** `--doctor` found a rule that does not run or a
  file Oxlint cannot lint, or a test file is outside the lint. Fix the config or the file name it
  prints.
- **`starship check` fails on `starship/config`.** `starship.config.ts` is missing or fails its
  schema; the message names the field.

Next: [adopt modules one at a time](guides/adopt-incrementally.md) and [set up CI](guides/ci.md).
