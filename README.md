# Starship

Executable architecture guardrails, thin-shell lint, and oracle law governance
for TypeScript repositories, published as one package: `@stacbuild/starship`.

Starship owns **rules, schemas, boundaries, linting, skills, structural
checks, and the oracle gap check**. It does not run Postgres servers, browsers,
preview stacks, or deployment pipelines. Each host repository brings its own
runtime tools (`bun test`, a Postgres harness, `e2e`/Playwright, PR previews, CI
runners) while Starship enforces consistent standards across all of them.

Read [docs/manifesto.md](docs/manifesto.md) for the six pillars and five closed
loops, and [docs/influences.md](docs/influences.md) for the primary sources and
ideas behind it.

## Install

Starship runs on Bun 1.5.0 or later, which has `bun lint` built in. The
package ships bundled JavaScript with `.d.ts` types.

```sh
bun add --dev --exact @stacbuild/starship
bunx starship init
```

`starship init` scaffolds any missing root files (`starship.config.ts`,
`oxlint.config.ts`, `AGENTS.md`, `CONTEXT-MAP.md`, `GLOSSARY.md`,
`sunsets.yaml`, `papercuts.yaml`) and links every Starship skill into
`.agents/skills/` and `.claude/skills/`. The generated `starship.config.ts`
declares every workspace it discovers (in a single-package repository, the root
package) as kind `tooling`, so `bunx starship check` passes on the first run;
change each kind to the real one next. `starship --version` prints the
installed version.

A repository declares its architecture once, in a root `starship.config.ts`:

```ts
import { Starship } from "@stacbuild/starship";

export default Starship.define({
  workspaces: {
    packages: { "@acme/orders": { kind: "domain" } },
    globs: { "tooling/**": { kind: "tooling" } },
  },
  packs: [Starship.core(), Starship.sunsets(), Starship.papercuts(), Starship.context()],
});
```

Every workspace has a kind (`app`, `domain`, `vendor`, `platform`, `shared`,
`tooling`), by package name under `packages` or by directory under `globs`.
Packs are composable plain data: `core`, `database`, `effect`, `ambientEnv`,
`oracle`, `sunsets`, `papercuts`, `context`, `fileSize`, `thinShell`, and
`rules` for the repository's own deny rules. No `package.json` carries a
`"starship"` block. `starship check` runs the sunsets check only when `packs`
includes `Starship.sunsets()`, the papercuts check only with
`Starship.papercuts()`, and the context and prose checks only with
`Starship.context()`. `Starship.sunsets({ file })` and
`Starship.papercuts({ file })` move a ledger to another repository-relative
path. When `starship.config.ts` is missing or invalid, `starship check` fails
on `starship/config` and still runs all four with the default files.

A repository whose root `package.json` has no `"workspaces"` field is a
single-package repository: Starship treats the root package as its one
workspace (directory `.`), and `zones` and `allowedPaths` split it internally.
This repository checks itself that way; see [starship.config.ts](starship.config.ts).

## Modules and subpath exports

Each module lives in `src/<module>/` and is published as a subpath export.
`core` is the leaf: it imports no other module. `dag`, `lint`, and `context`
import only `core`; `effect`, `oracle`, `papercut`, and `sunset` import no
other module and receive the workspace table as plain JSON rule options. Only
`cli` composes the modules. Lint enforces this graph through `zones` in
[starship.config.ts](starship.config.ts).

| Export | Pillar | Failure mode it solves | How it enforces the fix |
| :--- | :--- | :--- | :--- |
| [`@stacbuild/starship`, `/core`](src/core/) | [1 · Declared architecture](docs/manifesto.md#pillar-1-declared-architecture-starshipconfigts-as-dependency-law) | The same architecture parsed three ways, rules that drift between the DAG check and lint, findings that name a problem without a fix | The pure, Bun-free policy engine: the `starship.config.ts` Effect Schema and `Starship` builders, the six kinds, plain-data packs, `compilePolicy`, the dependency, import, zone, allowed-path, and workspace-coverage evaluators every reader calls, and `RuleMeta` (why, ranked fixes, example) with the compact Oxlint and full CLI formatters, proven by self-oracles. |
| [`/dag`](src/dag/) | [1 · Declared architecture](docs/manifesto.md#pillar-1-declared-architecture-starshipconfigts-as-dependency-law) | Undeclared workspaces, cross-domain table snooping, browser/server bundle leaks, circular deps, manual glob allowlists | The `starship.config.ts` loader, workspace discovery (a root package without `"workspaces"` is the one workspace), `ui.serverPaths` checks, every manifest edge judged by `core`, acyclicity inside `starship check`, and the `starship dag [--json \| --mermaid]` graph printer, over Johnson's cycle search and workspace dependency-spec resolution proven by self-oracles. |
| [`/effect`](src/effect/) | [2 · Effect-native design](docs/manifesto.md#pillar-2-effect-native-design-explicit-dependencies-typed-failures-and-determinism) | Hidden global I/O forcing `mock.module`, untyped exceptions, ambient `Date`/`Math.random`, Effect misuse | The `@effect/tsgo` base tsconfig (`@stacbuild/starship/effect/tsconfig.json`), the `starship-effect` skill, and Effect lint rules (`no-effect-run`, opt-in `no-vendor-transport`, `no-ambient-time-or-random`, `no-schema-class`, `no-service-constructor-imports`, `prefer-effect-match`, the manual `_tag` rules, `prefer-inferred-service`, and `one-http-api-group`). |
| [`/lint`](src/lint/) | [3 · Strict static checking](docs/manifesto.md#pillar-3-strict-refactor-first-static-checking) | Slow ESLint stacks, relaxed test rules, `as`/`!` casts, `console.*` leaks, weakened unit/E2E tests, inline prose comment walls | The native `bun lint --flavor=oxlint --type-aware` runner with `--doctor` verification, the strict `@cloudflare/oxlint-config` preset, `toOxlintConfig` (compiles `starship.config.ts` once and passes the workspace table to every kind-aware rule), and the Starship JS plugin (`boundary-imports`, `import-zones`, `allowed-paths`, `no-prose-comments`, `no-em-dash`, test integrity, sunset quarantine, `validator-not-function`, `external-imports`, `no-ambient-env`, `no-junk-drawer-files`, `file-size`, and `thin-shell`), plus the `starship-architecture` skill. |
| [`/oracle`](src/oracle/) | [4 · Executable specs and oracles](docs/manifesto.md#pillar-4-executable-specs-oracles-and-honest-verification) | Stale prose business rules, green example tests that miss boundary inputs and interleavings, uncalibrated checks, unreplayable seeds, and code changes no test notices | The runtime facade over `@tanstack/oracles` (and fast-check as `fc`), a generated Vitest config, the `starship oracle` gap check (mutation testing over owned code and its call tree) with optional strict ownership, the oracle law lock (`oracles.lock`), the `oracle/*` Oxlint rules, and five skills (`oracles-explore`, `oracles-design`, `oracles-review`, `oracles-evaluate-review`, `oracles-setup`). |
| [`/context`](src/context/) | [5 · Context plane](docs/manifesto.md#pillar-5-zero-prose-comments-and-the-5-surface-context-plane) | Bloated hot-loaded prompts, dead links in docs, undocumented `domain` packages drifting out of the repo map, AI-slop prose and em-dashes | Starter templates, the `writing` skill, and CI checks for required files, line caps (150 / 100 / 300), live relative links in the context files, `README.md`, and `docs/**/*.md`, a `CONTEXT.md` and a map row for every `domain` and stateful `vendor`, and mechanical prose tells. |
| [`/sunset`](src/sunset/) | [5 · Context plane](docs/manifesto.md#pillar-5-zero-prose-comments-and-the-5-surface-context-plane) | Inline `// temporary` excuse comments that spread and workarounds that live forever | The `sunsets.yaml` Effect Schema and generated JSON Schema, the `sunsets` skill, lint waivers and quarantines, exact `waiveDagEdges`, and an uncached CI check that fails on orphaned paths, satisfied triggers, or passed `expires` dates, over an `evaluateSunsets` core proven by self-oracles. |
| [`/papercut`](src/papercut/) | [5 · Context plane](docs/manifesto.md#pillar-5-zero-prose-comments-and-the-5-surface-context-plane) | Unplanned API, doc, and tooling friction hacked around instead of fixed structurally | The `papercuts.yaml` Effect Schema and generated JSON Schema, the `log-papercut` skill, a strict schema and ID check (stale entries warn), and `triage` grouping by area. |
| [`/cli`](src/cli/) | [All pillars and loops](docs/manifesto.md#the-closed-loops-how-starship-keeps-itself-clean-over-time) | Fragmented scripts and manual setup across repositories | The `starship` binary: `init`, `check`, `dag`, `explain`, `lint`, `oracle`, `oracle lock`, `schemas`, `papercut triage`, and `--version`. |

Other exports: `/lint/config`, `/lint/plugin`, `/lint/runner`,
`/lint/test-files`, `/lint/default-config`, `/effect/plugin`,
`/effect/tsconfig.json`, `/effect/tsconfig.base.json`, `/oracle/route`,
`/oracle/vitest`, `/oracle/runner`, `/oracle/lock`, `/oracle/lint`,
`/oracle/plugin`, `/oracle/files`, `/oracle/node-path-hook`, and
`/package.json`. The `starship-lint` binary runs the lint runner alone.

Every finding names its rule id, and `starship explain <rule-id>` prints the
rule's reason, its fixes ranked `[safe]`, `[care]`, and `[person]`, and an
example. [docs/reference/rules.md](docs/reference/rules.md) lists every rule
with the same text. No module enforces
[Pillar 6](docs/manifesto.md#pillar-6-high-signal-low-noise-code-review) yet;
a host repository applies its review rules in its own review tooling.

## Wire it into a repository

The host's `oxlint.config.ts` compiles the policy and adds the Effect and
oracle plugins:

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
});
```

`starship init` writes the minimal form,
`toOxlintConfig(config, { root: import.meta.dir })`. When
`Starship.sunsets({ file })` names a ledger other than `sunsets.yaml`, pass
that path as the second argument of `sunsetImportWaivers`, `quarantinedPaths`,
and `sunsetLintOverrides`.

Then run these in CI:

- `starship check`: `starship.config.ts` and the workspace DAG, plus what the
  packs declare: sunset triggers and expiry dates, the papercuts ledger, prose
  rules, context-plane caps and links, and the oracle lock. Run it uncached;
  pass `--warn-due` (or set `STARSHIP_WARN_DUE_SUNSETS=1`) on `main` deploys
  so expired sunsets warn instead of blocking hotfixes.
- `starship lint`: Oxlint through the built-in `bun lint`, failing when
  `--doctor` reports a rule or file the config cannot run.
- `starship oracle`: every `*.oracle.test.ts` file through the gap check.
  Oracle files import `@stacbuild/starship/oracle`; the package pins
  `@tanstack/oracles`, fast-check, and Vitest.

Run `starship papercut triage` periodically to turn recurring friction into
structural fixes.

## Starship vs. host repository

| Concern | Starship owns (governance and enforcement) | Host repository owns (runtime) |
| :--- | :--- | :--- |
| **Layout and boundaries** | `starship.config.ts` schema and packs, DAG check, `starship dag`, `starship explain`, per-kind lint rules, zones | Directory layout and the kinds it declares |
| **Tests and oracles** | Lint rules (ban `mock.module`, real timers, `.only`/`.skip`, inline disables), the oracle runtime and `oracle/*` rules, `starship oracle`, and the oracle lock | Running `bun test`, test databases, and writing the oracle files themselves |
| **E2E and production smoke** | The verification layers and bans in the manifesto | Running E2E suites, PR previews, and post-deploy smoke checks |
| **Context, prose, and ledgers** | Context checks, prose linter, `sunsets.yaml` and `papercuts.yaml` schemas, starter templates, skills | Repo-specific docs, vocabulary, active sunsets, and papercuts |

## Adopting incrementally

Greenfield Effect 4 repositories adopt the full stack from the first commit.
Existing repositories can keep their folder layout and adopt individual
modules (`sunset`, `papercut`, `context`, `dag`, `lint`, `oracle`) without the
`effect` rules.

## Develop

```sh
bun install
bun run check
```

`bun run check` runs typecheck, Effect diagnostics, lint, tests, the oracle gap
check, the build, the format check, the rules reference check, and
`starship check` against this repository. See
[AGENTS.md](AGENTS.md) and [CONTEXT-MAP.md](CONTEXT-MAP.md).

## License

[MIT](LICENSE)
