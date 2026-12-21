# CLI reference

The `starship` binary runs from the repository root or any directory below it. `check`, `dag`,
`explain`, `oracle lock`, and `papercut triage` find the root by walking up to the first directory
that holds `.git`, `starship.config.ts`, `sunsets.yaml`, or `papercuts.yaml`. `init` writes into
the working directory, and `lint` and `oracle` start from it.

```text
starship <command> [options]
```

| Command | Purpose |
| :--- | :--- |
| [`check`](#check) | Verify the config, the workspace DAG, and what the packs declare |
| [`dag`](#dag) | Print the workspace dependency graph |
| [`explain`](#explain) | Explain a rule, or list every rule |
| [`lint`](#lint) | Run Oxlint with the Starship policy |
| [`oracle`](#oracle) | Run oracle files through the gap check |
| [`oracle lock`](#oracle-lock) | Write every oracle law into the lock file |
| [`init`](#init) | Scaffold the config, docs, ledgers, and skill links |
| [`schemas`](#schemas) | Generate or verify the ledger JSON Schemas |
| [`papercut triage`](#papercut-triage) | Group open papercuts by area |

| Global option | Effect |
| :--- | :--- |
| `-h`, `--help` | Print the usage and exit 0. `starship` with no command does the same. |
| `-V`, `--version` | Print the installed `@stacbuild/starship` version. |

An unknown command or flag prints the usage and exits 1.

## check

```text
starship check [--only <steps> | --fast] [--skip-commands] [--warn-due]
```

Verifies Starship setup first (valid `starship.config.ts`, Bun >= 1.5.0 when linting, oracle peer
dependencies when running oracles, no stale standalone Oxlint configs, no `[lint]` section in
`bunfig.toml`, linked Starship skills, resolved ledger schema headers, and no retired lint rule
such as `starship/no-em-dash` in `Starship.oxlint` or a sunset `waiveLint`), then runs every
enabled step in order:

| Step | Enabled by | Checks |
| :--- | :--- | :--- |
| `ledgers` | `Starship.sunsets()`, `Starship.papercuts()` | The sunsets and papercuts ledgers |
| `dag` | `Starship.boundaries()` or `Starship.core()` | The workspace DAG, custom rules on manifest edges, and shadowed zones |
| `tsconfig` | `Starship.tsconfig()` or `Starship.core()` | Every tracked `tsconfig.json` and `tsconfig.*.json` in a declared workspace resolves and meets the strict floor |
| `context` | `Starship.context()` | Context-plane files, line caps, links, and template placeholders |
| `prose` | `Starship.prose()` or `Starship.core()` | Em-dashes in every text file git lists, and the markdown prose rules in `.md` and `.mdx` files |
| `deadcode` | `Starship.deadCode()` or `Starship.core()` | Workspace source files no entry reaches, and exports no reached module imports |
| `e2e` | `Starship.e2e()` | No retry flag in an E2E workspace's `package.json` scripts, and, with `coverage`, an E2E test for every API endpoint, file route, and opted-in union tag |
| `lock` | `Starship.oracle({ lock })` | The oracle laws against the lock file |
| `lint` | always | `starship lint` |
| `oracle` | `Starship.oracle()` | `starship oracle` |

`tsconfig`, `prose`, `deadcode`, and `e2e` share one listing of the files git tracks (or, outside a
git repository, a walk of the tree). The `context` step does not run the prose rules:
`--only=context` runs the context step alone, and `--only=prose` runs the prose step alone. An active sunset whose
`waiveLint` names `starship/dead-file` or `starship/unused-export` for a path downgrades that
`deadcode` finding to a `!` warning.

It prints one `✓`, `!`, or `✗` line per section or finding. The exit code is the highest across
all selected steps: `0` when everything passed, `1` on findings or usage errors, `2` on blocking
setup or lint/oracle refusal errors, and `3` on an internal oracle gap-check error. A blocking
config failure skips the remaining steps and exits `2`; Bun-version or oracle-peer failures skip
only `lint` or `oracle` respectively while still running unaffected steps.

| Option | Effect |
| :--- | :--- |
| `--fast` | Run only the fast repo-wide steps (`setup`, `ledgers`, `dag`, `tsconfig`, `context`, `prose`, `deadcode`, `e2e`, `lock`) and skip `lint` and `oracle` (for CI pipelines that split `lint` and `oracle` per workspace). |
| `--only <steps>` | Run `setup` plus the named comma-separated steps (`setup`, `ledgers`, `dag`, `tsconfig`, `context`, `prose`, `deadcode`, `e2e`, `lock`, `lint`, `oracle`). Exits 1 if a named step is disabled by `starship.config.ts`. Cannot be combined with `--fast`. |
| `--skip-commands` | Do not run the `command` triggers in the sunsets ledger. |
| `--warn-due` | Report a satisfied `semver` or `command` trigger, or a passed `expires` date, as a warning instead of a failure. Schema errors, orphaned paths, and failing commands still fail. |

`starship check` also behaves as if `--warn-due` were passed when `STARSHIP_WARN_DUE_SUNSETS=1`,
or when `GITHUB_REF` is `refs/heads/main` and `GITHUB_EVENT_NAME` is `push` or
`workflow_dispatch`, so a sunset that falls due never blocks a hotfix deploy from `main`.

## dag

```text
starship dag [--json | --mermaid]
```

Prints the workspace graph grouped by kind, with every production edge. `--json` prints the report
as JSON and `--mermaid` prints a Mermaid `graph TD`; pass at most one. Findings go to stderr, and
the command exits 1 when one fails.

## explain

```text
starship explain [rule-id]
```

With a rule id, prints the rule's reason, its fixes ranked `[safe]`, `[care]`, and `[person]`, and
an example; an unknown id exits 1. Without one, lists every rule by module, including the custom
rules `Starship.rules([...])` declares. The [rules reference](rules.md) holds the same text.

```text
$ starship explain starship/kind-matrix
starship/kind-matrix
  why: Dependencies point down app -> domain | vendor -> platform -> shared, so a change to a lower layer never has to know about the layers above it.
  fix:
    [safe] Move the code both packages need into a package of a lower kind.
    [care] Invert the dependency: the lower package declares a port and the app wires it.
    [person] Ask the owner whether the package has the right kind.
  example:
    finding: @acme/model (shared) depends on @acme/db (platform)
    fixed: @acme/db depends on @acme/model, and @acme/model keeps only pure values.
```

## lint

```text
starship lint [bun lint arguments...]
```

Runs the `bun lint` built into the Bun that runs Starship, with
`--no-script --flavor=oxlint --type-aware --no-inline-config --all` and the given arguments. When
the config compiled from `starship.config.ts` skips type information (no `Starship.lintBugs()`
layer, or `Starship.lintBugs({ typeAware: false })`), it passes `--no-type-aware` instead, and the
bug layer leaves out the rules that need types. An explicit `-c` config and the legacy and
default configs keep `--type-aware`. When
`starship.config.ts` exists and neither `-c` nor `--config` is passed, Starship compiles a JSON
Oxlint config into `node_modules/.starship/`, auto-wiring `sunsets.yaml` waivers and the Effect and
oracle plugins from the declared packs. Otherwise it uses the first legacy `oxlint.config.*` or
`.oxlintrc.json{,c}` found up to the repository root, or a relocated JSON fallback built from
Starship's default preset. It refuses Bun older than 1.5.0 with exit code 2. Pass
`--print-config <file>` to inspect the resolved config.

Two checks run beside the lint:

- `bun lint --doctor` must report an Oxlint config that is not ignored, no `bunfig.toml` `[lint]`
  override, no file it cannot lint, and no configured rule that does not run.
- Every test file `bun test` would run under the targets must appear in `bun lint --list-files`.

When either check finds a problem, `starship lint` prints it and exits 2 even if the lint passed.
`--no-inline-config` makes Oxlint ignore every `oxlint-disable` comment: turn a rule off only
through `Starship.oxlint({ overrides })` in `starship.config.ts` or a sunset `waiveLint` entry.

The `starship-lint` binary runs the same command.

## oracle

```text
starship oracle [package...] [options]
```

Runs every `*.oracle.test.ts` file of each package through `oracle-gaps`, the gap check of
`@tanstack/oracles`. A package is a directory or a package name. Without one, it checks the package
that holds the working directory, or every workspace package from the workspace root. It needs
Node 22.15.0 or later, and the optional peer dependencies `@tanstack/oracles`, `vitest`,
`fast-check`, and `esbuild`. Once `starship.config.ts` declares `Starship.oracle()` or a package
holds an oracle file, a missing peer refuses the run with the `bun add` command that installs all
four.

| Option | Effect |
| :--- | :--- |
| `--allow-gaps` | Report gaps without failing. For exploration only. |
| `--strict-ownership` | Also fail on any mutant in a function no oracle owns, in every package. Without it, only strict packages fail on unowned code (see below). |
| `--daemon` | Reuse a warm per-package `oracle-gaps` daemon for local loops. CI runs cold. |
| `--stop-daemon` | Stop each package's warm daemon, then exit. |
| `--json` | Print one JSON report instead of the `oracle-gaps` stream. |
| `--authored <dir>` | Add authored mutants (`oracle-gaps --mutants`). |
| `--only <id,id>` | Run only these mutants: a partial run. |
| `--seed <n>` | The campaign seed (default 1). |
| `--contexts <n>` | Warm Vitest contexts per check. |
| `--test-timeout <ms>` | Vitest's per-test limit for the baseline and every mutant. |
| `--env-prefix <name>` | The replay variables' prefix, as `configureOracles` sets it (default `ORACLE`). |
| `--source <a,b>` | Files to mutate, relative to the package (default: every production file under `src/` and every file an `owns` entry names). |
| `--config <file>` | A Vitest config, relative to the package (default: generated). |
| `--out <dir>` | The directory for the `oracle-gaps` reports (default: a new temporary directory). |
| `--docs` | Print the directory of the `@tanstack/oracles` reference docs. |
| `-h`, `--help` | Print the oracle usage. |

With `Starship.oracle()` in `packs`, every `shared`, `domain`, and `vendor` package is strict, and
so is each `platform`, `app`, or `tooling` package a `Starship.oracle({ strict })` rule selects: a
mutant in code no oracle owns fails the run. Each run leaves out of ownership the selecting rules'
`exclude` paths, every production file under `src/repo/**` or `src/http/**` of a `domain` or
`vendor` package that passes Lock B1 and Lock B2 (`evaluateAdapterLocks`, the predicate behind
`starship/adapter-io` and `starship/adapter-branches`), and the `waiveOwnership` paths of the
sunsets ledger. An adapter that fails either lock is owned, even when lint has not run. See
[Strict ownership](config.md#strict-ownership).

Exit codes: 0 when every oracle file loads and runs a law, every law passes, every calibration
rejects its wrong answer, every declared state is entered, and no gap is left (or the package has
no oracle files); 1 on any failure or gap; 2 when the run is refused; 3 on an internal error of the
gap check; 130 or 143 when stopped by `SIGINT` or `SIGTERM`.

## oracle lock

```text
starship oracle lock
```

Writes every law (`id`, package, `statement`, and `limits`) of every oracle file into the file
`Starship.oracle({ lock })` names, default `oracles.lock`, and prints how many it locked. It fails
when the config sets no `lock`, or when an oracle file cannot be read. Run it only with explicit
human approval: `starship check` compares the oracle files with this file, so a lock run approves
every law change since the last one. See [CI](../guides/ci.md#the-oracle-lock).

## init

```text
starship init [--force]
```

Writes each missing file: `sunsets.yaml`, `papercuts.yaml`, `starship.config.ts` (declaring every
discovered workspace as kind `tooling`, with the seven pyramid packs listed one by one beside
`sunsets`, `papercuts`, and `context`), `AGENTS.md`, `CONTEXT-MAP.md`, and `GLOSSARY.md`. Then it
links each Starship skill into `.agents/skills/<name>` and `.claude/skills/<name>`. It skips files
and links that exist; `--force` overwrites the files and relinks the skills. It never replaces a real directory with a link. When it creates a file, it
ends by reminding you to run your formatter (for example `bun fmt`), since the templates follow
Starship's format rather than the repository's formatter config.

## schemas

```text
starship schemas [--check]
```

Writes `schemas/sunsets.schema.json` and `schemas/papercuts.schema.json` inside the installed
package from the ledger Effect Schemas. `--check` writes nothing and exits 1 when a file differs.
The ledgers `init` writes point their `yaml-language-server` comment at these files.

## papercut triage

```text
starship papercut triage
```

Prints the open papercuts grouped by `area`, each with its id, date, location, what went wrong,
and the suggested fix. It reads the file `Starship.papercuts({ file })` names and exits 1 when the
ledger fails its schema.
