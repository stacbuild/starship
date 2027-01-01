# CLI reference

The `starship` binary runs from the repository root or any directory below it. `check`, `typecheck`, `next`,
`dag`, `explain`, `laws`, `oracle lock`, and `papercut triage` find the root by walking up to the first
directory that holds `.git`, `starship.config.ts`, `sunsets.yaml`, or `papercuts.yaml`. `init` writes into
the working directory, and `lint` and `oracle` start from it.

```text
starship <command> [options]
```

| Command | Purpose |
| :--- | :--- |
| [`check`](#check) | Run every check: types, format, lint, oracles, and what the packs declare |
| [`next`](#next) | Print the one next objective toward Full Starship |
| [`dag`](#dag) | Print the workspace dependency graph |
| [`explain`](#explain) | Explain a rule, list every rule, or print the kind matrix |
| [`typecheck`](#typecheck) | Check the types, and the Effect diagnostics, of every workspace |
| [`lint`](#lint) | Run Oxlint with the Starship policy |
| [`oracle`](#oracle) | Run oracle files through the gap check |
| [`oracle lock`](#oracle-lock) | Write every oracle law into the lock file |
| [`laws`](#laws) | Print every oracle law by layer and package, with its lock status |
| [`init`](#init) | Scaffold the config, docs, ledgers, and skill copies |
| [`schemas`](#schemas) | Generate or verify the ledger JSON Schemas |
| [`papercut triage`](#papercut-triage) | Group open papercuts by area |

| Global option | Effect |
| :--- | :--- |
| `-h`, `--help` | Print the usage and exit 0. After a command, print the usage of that command. `starship` with no command prints the full usage. |
| `-V`, `--version` | Print the installed `@stacbuild/starship` version. |

An unknown command or flag prints the usage and exits 1; `next` exits 2.

## check

```text
starship check [--only <steps> | --fast] [--package <name>]... [--since <commit>] [--summary] [--keep-going] [--skip-commands] [--warn-due]
```

Verifies Starship setup first (valid `starship.config.ts`, Bun >= 1.5.0 for the steps that run Bun's tools, no
stale standalone Oxlint configs, no `[lint]` section in `bunfig.toml`, linked Starship skills, resolved ledger schema headers, no retired lint rule
such as `starship/no-em-dash` in `Starship.oxlint` or a sunset `waiveLint`, no `starship/` rule in `waiveLint`
that neither lint nor a check reads from it, no directory or glob in a `waiveLint` for
`oracle/require-oracle-tests`, and a `strict` rule for each
`platform` or `tooling` package that holds oracle files), then runs every
enabled step in order:

| Step | Enabled by | Checks |
| :--- | :--- | :--- |
| `ledgers` | `Starship.sunsets()`, `Starship.papercuts()` | The sunsets and papercuts ledgers |
| `dag` | `Starship.boundaries()` or `Starship.core()` | The workspace DAG, custom rules on manifest edges, and shadowed zones |
| `tsconfig` | `Starship.tsconfig()` or `Starship.core()` | Every tracked `tsconfig.json` and `tsconfig.*.json` in a declared workspace resolves and meets the strict floor |
| `context` | `Starship.context()` | Context-plane files, line caps (with a warning from 90% of the package `GLOSSARY.md` cap), links, template placeholders, Markdown files outside the [allowed paths](config.md#allowed-markdown-files), and package glossaries that redefine a root term |
| `prose` | `Starship.prose()` or `Starship.core()` | Em-dashes in every text file git lists, and the markdown prose rules in `.md` and `.mdx` files |
| `deadcode` | `Starship.deadCode()` or `Starship.core()` | Workspace source files no entry reaches, test files without a canonical test suffix, exports no reached module imports, and `shared` exports that a single package uses |
| `e2e` | `Starship.e2e()` | No retry flag in an E2E workspace's `package.json` scripts, and, with `coverage`, an E2E test for every API endpoint, file route, and opted-in union tag. It reads the files and runs no browser, so it prints `declared, not run`. It warns when no CI workflow runs the E2E tests |
| `lock` | `Starship.oracle()` without `lock: false` | The oracle laws against the lock file |
| `typecheck` | always | [`starship typecheck`](#typecheck) |
| `format` | always | `bun fmt --check` over the repository, with the `[fmt]` settings of `bunfig.toml`; it skips `.agents/skills`, `.claude/skills`, and `.codex/skills` |
| `lint` | always | `starship lint` |
| `ownership` | `Starship.oracle()` | [`starship oracle --ownership-only`](#ownership-only): no production function or file of a strict package without an owning oracle. It runs no test, so it takes seconds |
| `oracle` | `Starship.oracle()` | `starship oracle` |

`tsconfig`, `context`, `prose`, `deadcode`, and `e2e` share one listing of the files git tracks (or, outside a
git repository, a walk of the tree). The `context` step does not run the prose rules:
`--only=context` runs the context step alone, and `--only=prose` runs the prose step alone. An active sunset whose
`waiveLint` names `starship/dead-file`, `starship/misnamed-test-file`, `starship/unused-export`, or
`starship/shared-single-consumer`
for a path downgrades that `deadcode` finding to a `!` warning. One that names
`starship/tsconfig-effect-plugin` does the same for that `tsconfig` finding, and one that names
`starship/allowed-markdown` or `starship/context` for that `context` finding: see
[sunsets](config.md#sunsets-papercuts-and-context). A directory or glob waiver
[never covers a file you just added](#new-files-under-a-waived-directory).

It prints one `✓`, `!`, or `✗` line per section or finding. The exit code is the highest across
all selected steps: `0` when everything passed, `1` on findings or usage errors, `2` on blocking
setup errors, on a refusal by `typecheck`, `lint`, `ownership`, or `oracle`, and on a file `bun fmt` cannot parse, and `3` on an internal oracle gap-check error. A blocking
config failure skips the remaining steps and exits `2`; a Bun-version failure skips `lint`,
`ownership`, and `oracle`, fails `typecheck` and `format`, and still runs the other steps.

`oracle` is the slowest step, so it runs last and only when every selected step before it passed. After a
failure, such as an oracle law that differs from the lock file, `starship check` names the failed steps:

```text
- skipped oracle (lock, lint failed; pass --keep-going to run it anyway)
```

| Option | Effect |
| :--- | :--- |
| `--fast` | Run every step but `oracle`, with `ownership` in it, for a pre-push hook or a CI pipeline that runs `starship oracle` in its own job. |
| `--only <steps>` | Run `setup` plus the named comma-separated steps (`setup`, `ledgers`, `dag`, `tsconfig`, `context`, `prose`, `deadcode`, `e2e`, `lock`, `typecheck`, `format`, `lint`, `ownership`, `oracle`). Exits 1 if a named step is disabled by `starship.config.ts`. Cannot be combined with `--fast`. |
| `--package <name>` | Check one package in the steps that work per package: see [One package](#one-package). |
| `--since <commit>` | Label each finding `[new]` or `[inherited]` by the findings of this commit: see [New and inherited findings](#new-and-inherited-findings). |
| `--summary` | Print counts by rule and by workspace instead of each finding, with the same steps and exit codes: see [Counts by rule and workspace](#counts-by-rule-and-workspace). |
| `--keep-going` | Run the `oracle` step even when an earlier step failed. |
| `--skip-commands` | Do not run the `command` triggers in the sunsets ledger. |
| `--warn-due` | Report a satisfied `semver` or `command` trigger, or a passed `expires` date, as a warning instead of a failure. Schema errors, orphaned paths, and failing commands still fail. |

`starship check` also behaves as if `--warn-due` were passed when `STARSHIP_WARN_DUE_SUNSETS=1`,
or when `GITHUB_REF` is `refs/heads/main` and `GITHUB_EVENT_NAME` is `push` or
`workflow_dispatch`, so a sunset that falls due never blocks a hotfix deploy from `main`.

### One package

`starship check --package <name>` checks the package you work on:

```text
starship check --fast --package @acme/orders
starship check --only=lint,typecheck --package packages/orders,packages/model
```

Name a package in full (`@acme/orders`), by the part after its scope (`orders`), or by its directory from the
repository root (`packages/orders`). Repeat the flag or separate names with commas. A name that no
workspace matches exits `1`.

| Steps | With `--package` |
| :--- | :--- |
| `tsconfig`, `prose`, `typecheck`, `format`, `lint`, `ownership`, `oracle` | Only the files, `tsconfig.json` projects, and oracles under the directories of the named packages |
| `context` | Only the `GLOSSARY.md`, the `CONTEXT-MAP.md` row, and the Markdown files of the named packages |
| `deadcode` | Only the findings in files of the named packages. The step still reads the whole repository, so an export that another package imports counts as used |
| `setup`, `ledgers`, `dag`, `e2e`, `lock` | The whole repository, since a change in one package can break these for another |

`typecheck` still reports an error in a file of another package that a named package imports. `--package`
works with `--fast`, `--only`, `--summary`, and `--since`. Run `starship check` without it before you open a
pull request.

### New files under a waived directory

A sunset `waiveLint` entry for a directory or a glob, such as `packages/orders/**`, covers the files that were there
before you started. It does not cover a file you add, in `starship lint` and in each check step
that reads waivers. A file counts as added in either case:

- `git status` lists it as untracked or added. A file that git reports as renamed is not added.
- You pass `--since <commit>`, and the file does not exist in that commit.

Once the file is committed, a check without `--since` cannot tell it from an old one, and Starship never
guesses a base commit. To catch such files in CI, run
`starship check --since "$(git merge-base origin/<target branch> HEAD)"`. For `starship/context`, a workspace is
new when its `package.json` is.

An entry whose `path` is the file itself, such as `packages/orders/src/refund.ts`, waives it also when it is
new. `oracle/require-oracle-tests` accepts only such entries: a directory or a glob there fails setup
and `starship lint` with `starship/broad-oracle-test-waiver`. A path such as `src/[id].test.ts` counts as a file
when that file exists.

### Counts by rule and workspace

`starship check --summary` prints how many findings each rule and each workspace has, for a repository
where the full list is too long to read:

```text
$ starship check --fast --summary
✓ setup: valid
✓ dag: 22 workspace(s), 55 production edge(s), acyclic
✗ typecheck: 3 finding(s)
  2  TS2322  packages/orders/src/refund.ts:12, packages/model/src/card.ts:4
  1  TS2740  apps/web/src/cart.tsx:40
✗ lint: 69 finding(s)
  43  starship/no-pure-modules-in-shell  apps/api/src/address.ts:1, apps/web/src/settled.ts:26, apps/web/src/form.ts:54
  26  starship/adapter-imports  packages/orders/src/orders.ts:2, packages/orders/src/payees.ts:3, packages/market/src/fees.ts:4

Workspaces with findings: 5 of 22
  43  @acme/web (apps/web)
  20  @acme/orders (packages/orders)
   7  @acme/market (packages/market)
   1  @acme/api (apps/api)
   1  @acme/model (packages/model)

Run the same command without --summary for every finding, and `starship explain <rule-id>` for the fix of a rule.

✗ check: failed with 72 finding(s) (exit 1)
```

- **Rules** come with the highest count first and up to three places, from different files when the rule
  fails in more than one. Type errors count by TypeScript code, such as `TS2322`.
- **Workspaces** come with the highest count first. The table lists 20, adds up the rest in one row, and
  counts files that belong to no workspace, such as `starship.config.ts`, in a last row.
- **Warnings and notes** of a step stop after three lines, and one more line counts the others. Lint
  warnings count by rule, below the errors.
- **With `--since`**, each step, rule, and workspace shows both counts, such as `3 new, 340 inherited`, and
  the rules and workspaces with the most new findings come first.

### New and inherited findings

`starship check --since <commit>` compares the working tree, uncommitted files included, with a
commit. A finding the commit already has is `[inherited]`, and every other finding is `[new]`:

```text
$ starship check --fast --since 1a2b3c4
Comparing with 1a2b3c4 feat: share the order card
✓ setup: valid
✗ lint: 1 new, 2 inherited
  [new] packages/orders/src/refund.ts:12 (typescript/no-explicit-any): Unexpected `any`. ...
  [inherited] packages/model/src/card.ts:4 (typescript/no-explicit-any): Unexpected `any`. ...
  [inherited] packages/model/src/card.ts:9 (typescript/no-explicit-any): Unexpected `any`. ...
- deadcode: 0 new, 1 inherited
  [inherited] packages/model/src/card.ts (starship/unused-export): ...

✗ check: 1 new, 3 inherited since 1a2b3c4 (exit 1)
```

Pass the commit you branched from. When the base branch has moved on, that is
`$(git merge-base origin/main HEAD)`.

| Exit | Meaning |
| :--- | :--- |
| `0` | No finding is new. Inherited findings remain, and `starship check` without `--since` still fails on them, so CI runs it without `--since`. |
| `1` | At least one finding is new. An unknown argument exits `1` too. |
| `2` | The commit does not resolve or cannot be checked out, setup fails, or a step did not finish in the working tree, so its findings are incomplete. |

- **The commit's own check.** When a step has findings, Starship checks the commit in a temporary git
  worktree and runs only the steps that have findings. It never touches your working tree, and it
  removes the worktree when the check ends, fails, or gets `SIGINT` or `SIGTERM`.
- **Packages.** The worktree links to your installed packages, and its workspace packages point at its
  own sources. When `bun.lock` or `patches/` differs from the commit, `bun install --frozen-lockfile
  --ignore-scripts` installs the commit's packages there instead. When that install fails, the check
  says so and uses your installed packages.
- **What makes a finding the same.** The step, rule, file, and message agree, apart from line numbers and
  counts, and the text of its line exists in the commit's version of the file. A moved or indented line
  stays inherited. A finding on a line you edited, or in a file you renamed, is new.
- **The config of each side.** The commit is checked with its own `starship.config.ts`, so the findings of
  a rule you turned on since then are new. When the setup of the commit fails, every finding is new.
- **The `oracle` step** runs when no earlier finding is new, or with `--keep-going`.

A lead agent that splits work across parallel agents branches them from a commit where
`starship check` passes whenever it can. When that commit still has findings, each agent runs
`starship check --fast --since <commit>` and fixes only its `[new]` findings.

## next

```text
starship next [--json]
```

Prints one objective: the single next thing that moves the repository toward Full Starship. An
agent loops `bunx starship next` until it exits 0, fixes each objective, and stops at a human gate.
`next` reads the repository and runs `starship typecheck`, `bun fmt --check`, `starship lint`, and
`starship oracle`; it never writes
`starship.config.ts` or `oracles.lock`.

| Exit | Meaning |
| :--- | :--- |
| `0` | `Done`: every applicable rung is on and every enabled step passes. |
| `1` | Work remains: a `Setup`, `HumanGate`, `Cluster`, or `Rung` objective. A setup failure exits `1` here, while `starship check` exits `2` for it. |
| `2` | An unknown argument, an unreadable lint or oracle JSON report, or an internal error. With `--json`, stdout still carries `{ "version": 1, "status": "error", "error": "..." }`. |

| Option | Effect |
| :--- | :--- |
| `--json` | Print one `NextOutput` JSON report instead of text. |
| `-h`, `--help` | Print the usage and exit 0. |

`next` evaluates in stages and stops at the first stage that yields an objective, so the slow
steps run only once the earlier layers are clean:

1. **Setup:** the same setup checks as `starship check`, with lint and oracle on. The finding that
   blocks most (`all`, `lint`, `oracle`, `none`) wins and comes with its commands: `bun add --dev
   --exact @stacbuild/starship@<version>` and `bunx starship init` for a missing config, and
   `bun upgrade` for an old Bun.
2. **Lock gate:** when `Starship.oracle({ lock })` is set and the oracle laws differ from the lock
   file, `next` stops at a `HumanGate` that lists the added, changed, and removed law ids. A lock
   file that cannot be read is an `inputs` cluster instead.
3. **Pack steps:** `ledgers`, `dag`, `tsconfig`, `context`, `prose`, `deadcode`, and `e2e`. An `inputs` or `architecture` cluster stops here, before
   the steps below run.
4. **Types, format, and lint:** each type error is a blocking `starship/type-error`, a checker that
   cannot start is `starship/typecheck-run`, and each file `bun fmt` would change is
   `starship/unformatted`. `starship lint` runs with a JSON report. Only `error` diagnostics count. A lint run that
   fails without an error diagnostic becomes a blocking `starship/lint-run` cluster. Any cluster
   in `inputs`, `architecture`, `static`, or `specs` stops here, before the oracle step.
5. **Oracle:** `starship oracle --json` when `Starship.oracle()` is declared. A failing package
   yields `oracle/failure`, `oracle/problem`, `oracle/gap`, and `oracle/unowned` clusters.
6. **Rung:** with every step clean, the first missing rung of the
   [adoption ladder](../guides/adopt-incrementally.md), with a comment-free `starship.config.ts`
   snippet. The `fileSize` snippet sizes its budget from today's largest file, so that rung passes
   the moment it lands.

Findings group into clusters by rule and scope: a DAG edge (`from->to`) or file for `dag`, the
owning workspace for lint and dead code, the package for oracle findings, the file for
`tsconfig`, `context`, and `prose`, and the entry id for a sunset. A cluster lists at most 5
files (most findings first) and 10 samples, and counts the rest as omitted. Clusters rank by
pyramid layer (`inputs`, `architecture`, `static`, `specs`, `context`), then fix class
(`blocking`, `structural`, `local`, `cosmetic`), then workspace kind from the bottom up (`shared`,
`platform`, `domain` and `vendor`, `service` and `ui`, `tooling`), then more findings, rule id, and key.

The top cluster's objective names its first `[safe]` or `[care]` fix from `starship explain`, the
refactoring guard note the lint message carries, and a verify command:

| Cluster from | Verify |
| :--- | :--- |
| `ledgers`, `dag`, `tsconfig`, `context`, `prose`, `deadcode`, `e2e`, `lock`, `typecheck`, `format` | `starship check --only <step>` |
| lint | `starship lint <up to 5 files>` |
| oracle | `starship oracle <package>` |

When every fix for the top cluster's rule is `[person]`, which only a custom rule can declare,
`next` stops at a `person-only` `HumanGate` instead. That gate only sees the stages that ran, so a
person-only lint finding never preempts a cluster the fast steps found first.

```text
$ starship next
✗ next: 1 cluster to fix (static, structural)
  rule:    starship/file-size  (run `starship explain starship/file-size`)
  scope:   @acme/orders (domain): 2 files, 2 findings
  files:   packages/orders/src/orders.ts:501  packages/orders/src/orders.ts has 612 lines of code, over its 500-line budget. ...
           packages/orders/src/refunds.ts:512  packages/orders/src/refunds.ts has 540 lines of code, over its 500-line budget. ...
  fix:     [care] Move I/O out of the file: database queries to src/repo/, HTTP calls to src/http/, ...
  guard:   Oracles and tests guard this module: split or extract cleanly and re-run `starship check`.
  verify:  starship lint packages/orders/src/orders.ts packages/orders/src/refunds.ts
  then:    starship next   (4 more clusters, 17 findings evaluated)
```

The other objectives open with `✗ next: fix setup (<rule>)`, `■ next: stop for human approval
(<gate>)`, `→ next rung: <rung> (<layer>)`, or `✓ Full Starship: every applicable rung is on and
starship check passes.` Every objective except `Done` ends with `starship next`, the command that
resumes the loop.

## dag

```text
starship dag [--json | --mermaid | --rules]
```

Prints the workspace graph grouped by kind, with every production edge. `--json` prints the report
as JSON and `--mermaid` prints a Mermaid `graph TD`; pass at most one flag. Findings go to
stderr, and the command exits 1 when one fails. `--rules` prints what
[`starship explain kinds`](#explain-kinds) prints instead of the graph, judges no edge, and exits 0.

## explain

```text
starship explain [rule-id | kinds]
```

With a rule id, prints the rule's reason, its fixes ranked `[safe]`, `[care]`, and `[person]`, and
an example. An unknown id exits 1 and names the closest rules: `starship explain starship/max-file-lines`
suggests `starship/file-size`. Without an id, lists every rule by module, including the custom
rules `Starship.rules([...])` declares. The [rules reference](rules.md) holds the same text.

```text
$ starship explain starship/kind-matrix
starship/kind-matrix
  why: Dependencies point down service -> domain | vendor -> platform -> shared and ui -> ui library -> shared, and only tooling depends on a service or an app ui package, so a change to a lower layer never has to know about the layers above it. A platform package that declares platform: { serviceOnly: true } serves only service packages, ui server paths, tooling, and other serviceOnly platform packages, so retries and error reporting stay out of domain code.
  fix:
    [care] Move the code both packages need into a package of a lower kind.
    [care] Invert the dependency: the lower package declares a port and the service wires it.
    [person] Ask the owner whether the package has the right kind.
  example:
    finding: @acme/model (shared) depends on @acme/db (platform)
    fixed: @acme/db depends on @acme/model, and @acme/model keeps only pure values.
```

### explain kinds

`starship explain kinds` prints, for each kind and modifier, which kinds it may use and which use it.
Starship judges each pair with the evaluator that `starship lint` runs on imports. The rows are
`shared`, `wire`, `platform`, `platform (serviceOnly)`, `vendor`, `domain`, `service`, `ui (app)`,
`ui (library)`, `e2e`, and `tooling`:

```text
$ starship explain kinds
Kind dependency matrix
  [server]  only from files under ui.serverPaths, and only a package that ui.allowServer lists
  [dev]     only from devDependencies and test files
...
platform (serviceOnly): { kind: "platform", platform: { serviceOnly: true } }
  may use:  shared, platform, platform (serviceOnly), e2e [dev], tooling [dev]
  used by:  platform (serviceOnly), service, ui (app) [server], e2e, tooling
```

After the matrix it lists the packs, the packages with their modifiers, and the rules that
`starship.config.ts` adds: custom rules, the database package, `externalImports`, and the
`allowImports` of `Starship.e2e`. When the config is missing or invalid, it prints the matrix, names
the problem on stderr, and exits 0.

## typecheck

```text
starship typecheck
```

Checks the types of every declared workspace from the repository root, up to four projects at a time.
A project is each tracked `tsconfig.json` in a declared workspace, nested ones included, and each
tsconfig its `references` name. `Starship.tsconfig({ exclude })` leaves a tsconfig out, and
`node_modules/` is always out, even when `.gitignore` does not list it. A solution
tsconfig (`"files": []`) adds only its references.

| `packs` | Checker |
| :--- | :--- |
| With `Starship.effect()` | `effect-tsgo tsrs --noEmit` from the installed `@effect/tsgo`: TypeScript errors and Effect diagnostics in one pass |
| Without it | `bun check` |

A project whose tsconfig loads no `@effect/language-service` plugin gets the TypeScript errors
alone, so a workspace without Effect needs no setting. `@effect/tsgo` ships the checker in its platform
package: the first run downloads nothing. It has no build for Linux on musl, such as Alpine.

An error in a file that several projects import prints once.

A `check` or `fmt` script in `package.json` never replaces the checker or the formatter.

Exit codes: 0 when every project passes; 1 on a type error or an Effect diagnostic that fails the
compiler; 2 when `starship.config.ts` does not load, `@effect/tsgo` is missing with
`Starship.effect()`, or a checker stops without a diagnostic.

## lint

```text
starship lint [--package <name>]... [--summary] [bun lint arguments...]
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

`starship lint` runs Oxlint rules only: run [`starship check --fast --package <name>`](#one-package) to also check
`deadcode` (`starship/unused-export`, `starship/shared-single-consumer`), `context`, `tsconfig`, `typecheck`,
and `format` for a package.

Two checks run beside the lint. When the generated config is over 256 KiB, they run one after the
other, so at most two `bun lint` processes hold it at once:

- `bun lint --doctor` must report an Oxlint config that is not ignored, no `bunfig.toml` `[lint]`
  override, no file it cannot lint, and no configured rule that does not run.
- Every test file `bun test` would run under the targets must appear in `bun lint --list-files`.
  `pathIgnorePatterns` of the `[test]` section in `bunfig.toml` name the files it does not run.

When either check finds a problem, `starship lint` prints it and exits 2 even if the lint passed.
A passing run ends with `✓ starship lint: 345 file(s) linted, no errors`. A run with a machine format,
such as `--format=json`, or with a flag that prints information, such as `--list-files`, leaves that line out.
`--no-inline-config` makes Oxlint ignore every `oxlint-disable` comment: turn a rule off only
through `Starship.oxlint({ overrides })` in `starship.config.ts` or a sunset `waiveLint` entry.

`starship lint --package <name>` lints the directory of a package, from any directory in the repository. It takes
the names that [`starship check --package`](#one-package) takes, and it adds the directory to any files you also
pass. A package without a file to lint passes.

`starship lint --summary` prints the errors as counts by rule and by workspace, in the form
[`starship check --summary`](#counts-by-rule-and-workspace) uses, and exits with the code of a run without it.
Files and other flags still go to `bun lint`. `--summary` exits 1 beside `--format`, `--output-file`, or a flag
that prints information, such as `--list-files`.

The `starship-lint` binary runs the same command.

## oracle

```text
starship oracle [package...] [options]
```

Runs every `*.oracle.test.ts` file of each package through the gap check of `@tanstack/oracles`, on
[the Bun engine](#the-bun-engine). A package is a directory or a package name. Without one, it checks
the package that holds the working directory, or every workspace package from the workspace root. It
needs nothing but Bun and Starship: the package holds its own copy of `@tanstack/oracles`.

| Option | Effect |
| :--- | :--- |
| `--allow-gaps` | Report gaps without failing. For exploration only. |
| `--strict-ownership` | Also fail on any mutant in a function no oracle owns, in every package. Without it, only strict packages fail on unowned code (see below). |
| `--ownership-only` | Only find the functions no oracle owns in each strict package, without a test or mutant run: see [Ownership only](#ownership-only). Takes packages, `--json`, and `--strict-ownership`, and no other option. |
| `--json` | Print one JSON report instead of the `oracle-gaps` stream. |
| `--authored <dir>` | Add authored mutants (`oracle-gaps --mutants`). |
| `--only <id,id>` | Run only these mutants, with only the oracle files that own their code: a partial run. |
| `--seed <n>` | The campaign seed (default 1). `starship oracle` takes it only from this option. A direct `bun test` run takes it from `ORACLE_SEED`, as in `ORACLE_SEED=<n> bun test ./<file>.oracle.test.ts`, and draws a random seed without it. Neither reads `STARSHIP_SEED`: `starship oracle` prints a warning when it is set. |
| `--baseline-seeds <n>` | How many seeds each oracle file must pass on before any mutant is judged (default 5, or 1 with `--only`). The first is `--seed`, and the others are made from it, so every run uses the same ones. Mutants are judged on `--seed` alone. A failure on another seed fails the package, judges none of its mutants, and prints the `ORACLE_SEED=<seed> bun test ./<file>` line that replays it. |
| `--contexts <n>` | Worker threads, shared by all packages (default: one per CPU core, from 2 to 16). |
| `--test-timeout <ms>` | The time limit of each test, for the baseline and every mutant (default 65000). |
| `--env-prefix <name>` | The prefix of the replay variables, as `configureOracles` sets it (default `ORACLE`): `ORACLE_SEED`, `ORACLE_PATH`, `ORACLE_PROPERTY`, and `ORACLE_UNIT`. When `configureOracles` sets `APP`, pass `--env-prefix APP`, and a direct `bun test` run reads `APP_SEED`. The `Replay:` line of a failure sets the ones it needs. |
| `--source <a,b>` | Files to mutate, relative to the package (default: every production file under `src/` and every file an `owns` entry names). Only the oracle files that own code in these files run, including those that reach it through calls. |
| `--out <dir>` | The directory for the `oracle-gaps` reports (default: a new temporary directory). |
| `--exhaustive` | Judge every mutant by whole runs of its tests, without the shortcuts of [Single histories first](#single-histories-first). It checks the engine and takes about 10 to 20 times as long. |
| `--no-cache` | Judge every package, also one that [did not change](#results-kept-between-runs) since it last passed. |
| `--timings` | Also report where the time went: phases, oracle files, and the slowest mutants and tests. See [Timings](#timings). |
| `--docs` | Print the directory of the `@tanstack/oracles` reference docs. |
| `-h`, `--help` | Print the oracle usage. |

With `Starship.oracle()` in `packs`, every `shared`, `domain`, and `vendor` package is strict, and
so is each `platform` or `tooling` package a `Starship.oracle({ strict })` rule selects: a
mutant in code no oracle owns fails the run. Each run leaves out of ownership the selecting rules'
`exclude` paths, every production file under `src/repo/**` or `src/http/**` of a `domain` or
`vendor` package that passes Lock B1 and Lock B2 (`evaluateAdapterLocks`, the predicate behind
`starship/adapter-io` and `starship/adapter-branches`), and the `waiveOwnership` paths of the
sunsets ledger. An adapter that fails either lock is owned, even when lint has not run. An owned
function can call code in an excluded file: a mutant there that no law kills counts under
`more in excluded files` and is no gap, unless an `owns` entry names its code or it is an authored
mutant. In any other file, such a mutant is a gap. See
[Strict ownership](config.md#strict-ownership).

Exit codes: 0 when every oracle file loads and runs a law, every law passes, every calibration
rejects its wrong answer, every declared state is entered, and no gap is left (or the package has
no oracle files); 1 on any failure or gap; 2 when the run is refused; 3 on an internal error of the
gap check; 130 or 143 when stopped by `SIGINT` or `SIGTERM`.

### Ownership only

`starship oracle --ownership-only` answers one question from the source: which functions of each
strict package does no oracle own? It reads the `owns` lists, follows the calls of each owned
function with the TypeScript type checker, lists the mutants, and names each function whose mutants
have no owner. It loads no oracle file and builds no engine, and it checks all packages with one
TypeScript program.

```text
✗ starship oracle @acme/orders: failed, 5 oracle file(s), 12 source file(s), 3 unowned; strict ownership; ownership only, no test or mutant ran
    strict ownership (Starship.oracle strict in starship.config.ts): 3 mutant(s) in functions no oracle owns: src/refunds.ts#refundable. Own each with an owns entry, remove the dead code, or add its file to the waiveOwnership of a temporary sunsets.yaml entry (a shared, domain, or vendor package takes no exclude)
```

It uses the ownership analysis of the full run, with the same exclusions, declarative schemas, and
waivers, so both name the same functions. A package that is not strict is left out, unless
`--strict-ownership` makes every package strict. An `owns` entry that names no function, or a
missing file, exits with 2, as in a full run. The `ownership` step of `starship check` runs it, also with `--fast`.

### Timings

`starship oracle --timings` prints, below the verdict of each package, where its time went:

```text
    timings on 2 worker thread(s); phases overlap, so they do not add up to the total

     wall  phase
    0.01s  planning
    0.19s  owners
    0.06s  typecheck
    0.01s  bundling
    0.20s  unmutated baselines
    0.38s  mutant trials
    0.00s  typecheck of schema mistakes
    0.41s  total

    baseline cpu   wall  mutants cpu   wall  oracle file
           0.20s  0.21s        0.25s  0.26s  src/clamp.oracle.test.ts
           0.05s  0.05s        0.00s  0.00s  src/adult.oracle.test.ts

      cpu   wall  mutant
    0.19s  0.20s  clamp.ts:M3 L2 survived: < -> <=
    0.00s  0.00s  adult.ts:M1 L2 killed: age >= 18 -> undefined

     wall  unmutated test
    0.01s  src/clamp.oracle.test.ts > clamp-range > fixed seed 1: generated
    0.01s  src/clamp.oracle.test.ts > clamp-range > random seed: generated
```

| Table | What it holds |
| :--- | :--- |
| Phases | The elapsed time of each phase in the engine, from the start of the package's check. The build of the engine and the search for kept results come before it. `owners` is 0 for a package whose functions need no TypeScript program to name. |
| Oracle files | The time that runs of the file held worker threads, added up over all threads: runs without a mutant (`baseline`) and runs that judge mutants. The 10 slowest files; `summary.md` and the JSON list all. |
| Mutants | The 10 mutants with the most worker time, with the outcome of each. `--only <id>` runs one again. |
| Tests | The 10 slowest tests without a mutant, each by the faster of its two runs. A slow `generated` test has an expensive generator, driver, or model. |

CPU time far below wall time means that a run waited, or that more threads ran than the machine has
cores. All packages share the worker threads and the owner and type checks, so name one package for
its own numbers. A run that the engine had to stop, such as an endless loop, counts all its time as
CPU time.

`--json` holds the same numbers in seconds as `timings` of each package, and `results.json` and a
`## Timings` section in `summary.md` repeat them. A package whose
[kept result](#results-kept-between-runs) still counts ran nothing, so its `timings` are `null`: pass
`--no-cache` to measure it. A run without `--timings` writes none of this.

### Undecided mutants

Two kinds of gap come from a mutant that no law judged:

| Gap | Cause |
| :--- | :--- |
| `gap timeout` | A time limit ended the run of its tests: 10 seconds, or 5 times the unmutated run of a slow oracle file |
| `gap indeterminate` | Only tests whose values vary between runs reached it, or its run ended at a call count that the clock can move |

A busy machine can cause both. So `starship oracle` judges each such mutant once more after all
others, with no other mutant or test running, and reports a gap only when the second run does not
decide it either. When the tests of an oracle file varied, the file first runs three times alone,
and all three runs must agree. The result of a package with such a file is not
[kept](#results-kept-between-runs).

A mutant is also killed, by `bounded work`, when it makes more than 100 times the calls of the
busiest unmutated test, or when its tests together make more than 10 times the calls they make
without it. Both limits are at least 100,000 calls.

### Entries that a law does not earn

A law must kill a mutant in each source file that its `owns` names. An entry where it kills none is a gap,
also when other laws kill every mutant there:

```text
free-rider owns: law "refund-rules" in src/refund.oracle.test.ts claims src/ledger.ts but reaches 0 mutants in it. Remove src/ledger.ts from its owns, or add a history whose observations depend on it
```

`--json` lists such an entry in `gaps` with the outcome `free-rider`.

### Mistakes in schemas

In a schema of `effect`, a mutant is a schema that is slightly wrong. `@tanstack/oracles` alone
replaces each call with `undefined`, which only stops the module from loading.

| Schema | Mutants |
| :--- | :--- |
| `Schema.isPattern(/^\d{4}$/)` | The pattern without its `^`, and without its `$` |
| `Schema.isGreaterThan(0)`, `Schema.isMinLength(2)` | The limit moved by one: `isGreaterThanOrEqualTo(0)`, `isMinLength(1)` |
| Another check, such as `Schema.isUUID()` | The check gone |
| `Schema.optionalKey(X)`, `Schema.NullOr(X)` | `X` |
| `Schema.Literals(["a", "b"])`, `Schema.Union([A, B])` | The last member gone |
| `Schema.Literal("a")` | `Schema.String` |
| `Schema.Array(X)`, `Schema.Record(K, X)`, `Schema.Tuple([K, X])` | `Schema.Unknown` in place of `X` |
| `Schema.NonEmptyArray(X)`, `Schema.UniqueArray(X)` | `Schema.Array(X)` |
| `X.pipe(A, B)` | The last step that changes a value gone |
| `Schema.Struct({ a: A, b: B })` | Each field gone |

A call that runs a schema, such as `Schema.decodeUnknownSync(X)`, still becomes `undefined`.

When no oracle notices such a mutant, `bun check` runs on a copy of the workspace that holds it. A
mutant with a type error that the workspace does not have is no gap, because the type check stops
that mistake. The verdict counts these beside the kills, and `--json` counts them as `typeErrors`:

```text
✓ starship oracle @acme/cards: passed, 3 oracle file(s), 412 mutant(s), 390 killed, 22 rejected by TypeScript, 0 gap(s), 0 unowned
```

The type check runs on a mutant that passes the first 252 histories of each test file. A mutant that
TypeScript rejects runs no more histories, so one that only a later history notices counts as
rejected here and as killed with `--exhaustive`. The gaps are the same.

The check uses the package's `tsconfig.json`. Without one, or for a name that the mutant leaves
unused, nothing is rejected.

### The Bun engine

`starship oracle` checks all packages at once in one bundled program, the engine, which your `bun`
runs with its full JIT enabled. It reads, plans, judges, and reports with the modules of `@tanstack/oracles`, and runs the
tests itself, without Node, Vite, or Vitest. The packages share its worker threads, and one type
check covers the oracle files of all of them. The engine prints a package's lines when that package
is done.

Each worker thread compiles its own code when the threads fill the machine. When `--contexts` gives
each worker at least three CPUs, JavaScriptCore also compiles in background threads. The setting
changes only the speed: verdicts and gaps are the same.

The installed packages that your oracles load are bundled into the engine, so `starship oracle`
builds it for your repository, in `~/.cache/starship/oracle/engine/`. All worktrees with the same
resolved oracle dependencies use the same engine. It builds again when Bun, Starship, a dependency
of Starship's engine, an installed package that an oracle loads (or one of its transitive
dependencies or matching patches in `patchedDependencies`) changes, or when an oracle starts to load
another installed package. Unrelated edits to `bun.lock` do not rebuild the engine. A build takes
under a second, and CI can [share it](../guides/cache-oracles.md).

A run ends with exit code 3 when the engine does not build, or stops before it answers, for example
when the machine runs out of memory. The line that starts with `starship oracle:` gives the reason.

The engine refuses a package with exit code 2, a reason, and a `fix:` line when one of its oracles
needs something that would make a verdict depend on more than the code:

| The oracle, or a module it loads | Do this instead |
| :--- | :--- |
| Starts a child process, a worker thread, a server, or a network connection, opens a file stream or a file watcher, or looks up a name in DNS | Give the driver a fake, such as a Layer, and test the real call in a `*.contract.test.ts` file |
| Opens a database: `Bun.SQL`, `Bun.sql`, `Bun.redis`, or PGlite; or `bun:sqlite`, `node:sqlite`, or `Bun.SQL` with SQLite in a package that `allowEmbeddedSqlite` does not list | Give the driver a fake Layer that keeps its state in memory, and test the real database in a `*.contract.test.ts` file |
| Imports `vitest` or `vite`, or reads `import.meta.env` or `import.meta.glob` | Import everything from `@stacbuild/starship/oracle`, and read `process.env` or pass the value in |
| Calls `useOracleClock` of `@tanstack/oracles` | Run the code with `runOracleEffect`, whose `TestClock` moves only when the oracle moves it, or give the code a clock |

An oracle sees only these environment variables, so that a verdict does not depend on the machine:

- `CI`, `GITHUB_ACTIONS`, `DEBUG`, `NODE_ENV`, `TZ`, and the variables for the path, home, user,
  shell, locale, terminal colors, and temporary directory;
- names that start with `ORACLE_` or the `--env-prefix`.

#### Results kept between runs

When a package passes with no gaps, `starship oracle` keeps its result. The next run uses it again
when nothing that the result depends on changed, and says so:

```text
✓ starship oracle @acme/cards: passed, 3 oracle file(s), 412 mutant(s), 390 killed, 22 rejected by TypeScript, 0 gap(s), 0 unowned; unchanged since an earlier run
```

Any change to one of these makes the package run again:

- a file in the package's TypeScript program: its sources, tests, and oracle files, and every file
  of another workspace package that they import, for a value or only for a type;
- a `tsconfig.json` beside or above those files, a config that one of them extends, or the root
  `bunfig.toml`;
- a resolution field of a `package.json` beside or above those files, such as `main`, `types`, or
  `imports`. Of `exports`, only the entries for the subpaths that those files import count, with
  every pattern that matches one, such as `"./*"`;
- a file that an oracle loads or reads while it runs through `node:fs` or `Bun.file`, or looks for
  and does not find;
- an installed package that the package's types, runtime imports, or extended configs resolve to
  (including its transitive dependencies, its `bun.lock` integrity, and any matching patch in
  `patchedDependencies`), Bun, or Starship (including Starship's own engine dependencies);
- an option that can change a verdict, such as `--seed` or `allowEmbeddedSqlite`, or a variable an oracle sees, except those
  that describe the machine, such as `PATH`, `HOME`, `LANG`, and `CI`.

A package that runs again still uses the results of its unchanged oracle files, and runs only the others.
The result of an oracle file depends on the sources it owns, everything that these and the file itself
import, and the files that it reads. Totals and gaps equal those of a run without the cache, and the
verdict ends with the number of files it took over, such as `2 oracle file(s) unchanged since an earlier
run`.

When a package misses the cache, `starship oracle` prints a one-line reason on stderr (such as
`cache miss for @acme/cards: sources changed`, `dependencies changed`, `config changed`,
`read files changed`, or `no prior cached result`). Unrelated changes to `bun.lock` or root
`package.json` scripts do not invalidate unaffected packages.
[Why a package missed](../guides/cache-oracles.md#why-a-package-missed) lists the reasons.

A new `exports` entry that no file of the package's program imports keeps the result. Every entry
counts when Starship cannot read from the source which subpaths the package loads: a file that runs
calls `import()`, `require()`, or `import.meta.resolve()` with a name that is not a literal string or
uses `createRequire`, a specifier is built from parts, or an installed package depends on the
workspace package.

The operating system and the CPU architecture are not on this list, so a result from Linux in CI also
counts on a Mac. An oracle that only fails on one of them can then pass on the other. Give code that
depends on the machine its platform or time zone as a value, so that one run tests every case.

A change to `starship.config.ts` alone needs no new run, unless the package's `tsconfig.json` includes
that file. Starship applies the config to the kept result, so a package that becomes strict still
fails on its unowned code.

Nothing is kept in these cases, so the next run judges the package again:

- the package fails or has a gap;
- a test gives another value when it runs again;
- the package has no `tsconfig.json`, or its `tsconfig.json` leaves out an oracle file or a file to
  mutate;
- an oracle lists files with `Bun.Glob`, or reads or copies a directory with everything in it;
- the run uses `--only`, `--authored`, or `--exhaustive`, which also never use a kept result.

A run cannot see that an oracle depends on today's date, or on a file that it opens as a SQLite
database. Give such code a clock or its data, or pass `--no-cache`.

The results are in `~/.cache/starship/oracle/results/`, for all worktrees of the machine. With a remote
cache, every machine also uses the results of CI: [Share oracle results](../guides/cache-oracles.md).

#### Replays

A failing law prints a `replay:` line. It runs that one test with `bun test`, outside the engine:

```text
replay: cd /repo/packages/age && bun test ./src/adult.oracle.test.ts -t '^adult-at-eighteen(?: | > )fixed seed 1: first adult year$'
```

`bun test` runs a whole oracle file the same way. It checks the laws and not the mutants, so only
`starship oracle` tells you whether an oracle is done.

#### Single histories first

A mutant needs one history that rejects it. The engine records which histories of the unmutated
tests a mutant changes a value in, and tries those one at a time, in modules that stay loaded. In
kept modules, a rejection counts only when the same history passes without the mutant right after
and rejects again on a second mutated run. When a mutant falls back to its own freshly loaded
modules, a rejection counts only when the same history passes without the mutant, and, if other
histories already ran in those modules, rejects again in modules loaded anew. Every other mutant is
judged as `@tanstack/oracles` judges it, by whole runs of the test files that reach it:

- a mutant that no single history rejects, which includes every survivor;
- a mutant whose tries end unclear, such as one that loops without end.

A mutant that changes no value in any test passes every test as the unmutated code does, so it
survives without a run. `@tanstack/oracles` does the same.

No law, history, seed, or mutant is left out, and no limit is shorter. `--exhaustive` checks this:
whole runs judge every mutant, also after a first rejection and also when it changes no value.

## oracle lock

```text
starship oracle lock
```

Writes every law (`id`, package, `statement`, `limits`, and `bodyHash`) of every oracle file into the file
`Starship.oracle({ lock })` names, default `oracles.lock`, and prints how many it locked. It fails
when the config has no `Starship.oracle()` or sets `lock: false`, or when an oracle file cannot be read. Run it only with explicit
human approval. An agent runs it itself once that approval is given: `starship check` compares the oracle files with this file, so a lock run approves
every law change since the last one. See [CI](../guides/ci.md#the-oracle-lock).

### Oracle body changes

`bodyHash` identifies the body of an oracle: its model, assertions, and fixed examples. It covers
the `oracleProperty` call and every declaration the call reaches in the oracle file and in the
`*.testkit.ts` files of the same package. It leaves out the `law`, `id`, and `owns` of the call, types,
comments, and layout, and it never follows an import into production code.

When a law keeps its text and its body differs from the stored hash, the `lock` step prints a notice:

```text
✓ oracles.lock: 205 law(s) locked
! lock [packages/orders/src/refund.oracle.test.ts:12]: law refund-cap: the oracle body (its model, assertions, or fixed examples) changed since the lock, without a law-text diff
```

`starship laws --diff` lists the same laws, as text, in the `--html` page, and as `bodyDrift` in
`--json`. The notice never fails a check. The next approved `starship oracle lock` clears it.

`bodyHash` is optional. A lock without it stays valid and prints no notice; the next
`starship oracle lock` adds it. Starship 0.10.1 and older reject a lock that has it, so upgrade every
checkout before you lock.

## laws

```text
starship laws [--diff] [--brief | --full | --json] [--color | --no-color] [--package <name>]...
starship laws --diff --html [--out <file>] [--package <name>]...
```

Prints every oracle law grouped by layer (`DOMAIN`, `VENDOR`, `SHARED`, `PLATFORM`, `APP`,
`TOOLING`, then `UNDECLARED` for a package `starship.config.ts` does not declare), then by package,
then by [feature](#laws-by-feature), or by oracle file (its name without `.oracle.test.<ext>`) in a
package whose laws name no feature. It reads the laws statically, as
`starship oracle lock` does, so it runs no oracle. A locked law prints its id without the
`<package>-` prefix, its owns count, and its full `statement` wrapped at 96 columns.

A pending law prints its full id, `[NEW]`, `[CHANGED]`, or `[REMOVED]`, its length against
`maxStatementChars`, its numbered rules, its `limits`, and its current `owns` entries and
`file:line`. A rule is a bullet, a sentence, or a clause that ends in `;`. A removed law prints
under `(no longer in an oracle file)`. When a law is pending, the output ends with the lock
directive.

```text
      refund-rules  [CHANGED]  114/1600 chars (+23)
      rules: 1 new, 1 moved, 1 edited, 2 same
       1         A refund fails when:
       2         • the order has no payment yet.
       3 edit  - • the card network refuses it 3 times.
                                               ^
               + • the card network refuses it 5 times. (was rule 2)
                                               ^
       4 new   + • the month is closed.
```

In a changed law, each rule of the new text pairs with the locked rule it came from:

| Label | Meaning |
| :--- | :--- |
| none | The words are the same. `(now a bullet)` marks a sentence that became a bullet. |
| `new`, `gone` | No rule of the other text is close enough to pair with it. |
| `moved` | The rule has the same words in another place. `(was rule <N>)` gives its old number, on an edited rule too. |
| `edit` | The rule adds, moves, or swaps words. |
| `trim` | The rule drops only words it repeats, or changes fillers such as `the`. A dropped limiting word such as `only` or `never`, a number, or a comparison sign makes it an `edit`. |

Text without color puts `^` under each added or dropped word and `~` under each moved word or
filler. Colored text shows the same words in bold red or green, and underlines moved words and
fillers. Control characters in a law print as `\u{1B}`.

### Laws by feature

`law.feature` holds the slug of a feature. When a law of a package has one, `starship laws` groups that
package by feature slug, in the text and in the `--html` page:

```text
  @acme/identity
    Bio verification (bio-verification, 3 laws)
      A person proves that they own a profile by placing a code in its bio.
```

The name and the summary come from the `## Features` section of the package's `GLOSSARY.md`, or of the
workspace its `featuresFrom` names: a `### <Name>` heading and the first paragraph under it.
[Law features](config.md#law-features) gives the slug of a heading. A slug with no heading there
prints alone, as `bio-verification (3 laws)`. The count covers the laws printed under the heading, so with `--diff` it counts pending laws. Laws without a
feature come last, under `(unassigned)`, or `(no longer in an oracle file)` once removed.

`oracles.lock` stores the slug as `feature` and sorts each package by feature, then `id`. A law whose
feature differs from the lock is `[CHANGED]` and prints `feature    <old> -> <new>`. A Starship version
without `feature` support rejects a lock that has it, so upgrade every checkout before you lock.

### Laws options

| Option | Effect |
| :--- | :--- |
| `--diff` | Print only the new, changed, and removed laws, or `✓ oracles.lock: <N> law(s) locked, 0 pending` when none differ, then each law with an [oracle body change](#oracle-body-changes). Fails when the config has no `Starship.oracle()` or sets `lock: false`. |
| `--html` | With `--diff`, print the pending laws as one HTML page with no scripts and no remote files, in the light or dark theme of the reader. The page holds every field, so it takes no `--brief`, `--full`, or `--json`. |
| `--out <file>` | Write the `--html` page to this file, relative to the current directory, and print one line with its path. It refuses the lock file. |
| `--brief` | Print one line per law: `• <id>  [<N> owns]  [status]`. |
| `--full` | Also print the `limits`, `owns` entries, and `file:line` of locked laws, and the unchanged `statement` or `limits` of changed laws. |
| `--json` | Print `{ repo, lockFile, summary: { total, locked, added, changed, removed }, laws, bodyDrift }`, where each law has `id`, `package`, `feature`, `kind`, `group`, `file`, `line`, `status`, `statement`, `owns`, and, when they apply, `beforeStatement`, `limits`, `beforeLimits`, `beforePackage`, `featureName`, `featureSummary`, and `beforeFeature`. `feature` is `null` for a law without one, and `group` is always the oracle file. A removed law has `null` for `group`, `file`, and `line`. |
| `--color`, `--no-color` | Color the text, or never color it. By default the text has color when stdout is a terminal that shows it and `NO_COLOR` is unset. |
| `--package <name>` | Keep the laws of a package, named in full (`@acme/accounts`) or by the part after its scope (`accounts`). Repeat it or separate names with commas. A name no workspace matches fails. When it hides pending laws, the output counts them, since `starship oracle lock` locks those too. |

With `Starship.oracle({ lock: false })`, every law prints with no badge and the header says
`no lock file`. Laws of packages the lock's `exclude` names are left out, as they are from the lock.

When you present law changes for approval, run `bunx starship laws --diff` and show its output to
the person verbatim, or show the page of `bunx starship laws --diff --html --out <file>` when they
can open or see HTML. Add input and output examples for each subtle or lossy rule. Once they
approve, run `bunx starship oracle lock`. When the lock differs, `starship check` prints the changed rules
of each changed law, one line for each added or removed law, and both commands.

Exit codes: 0 when the laws print; 1 on an unknown or conflicting option, a `--package` no workspace
matches, `--diff` without a lock, an `--out` file that cannot be written, or a config, oracle file,
or lock file that cannot be read.

## init

```text
starship init [--force]
```

Writes each missing file: `sunsets.yaml`, `papercuts.yaml`, `starship.config.ts` (declaring every
discovered workspace as kind `tooling`, with the seven pyramid packs listed one by one beside
`sunsets`, `papercuts`, and `context`), `AGENTS.md`, `CLAUDE.md` (the line `@AGENTS.md`),
`CONTEXT-MAP.md`, and `GLOSSARY.md`. It skips files that exist, and `--force` overwrites them. It
also writes a starter `GLOSSARY.md` into each `domain` and stateful `vendor` package that has none, and
never overwrites one. It writes none into a package whose missing `GLOSSARY.md` an active sunset waives
under [`starship/context`](config.md#sunsets-papercuts-and-context). `init` does not run the `command` triggers of
the sunsets ledger.

Then it copies each Starship skill, nested files included, into `.agents/skills/<name>`, and links
`.claude/skills/<name>` to the copy:

| `.agents/skills/<name>` is | `init` |
| :--- | :--- |
| missing, or a symlink into `node_modules` | writes the copy |
| a copy of another Starship version, or an edited one | replaces the copy |
| a symlink to another place | skips it; `--force` replaces the link |
| a skill Starship did not write (its `SKILL.md` never mentions Starship) | skips it, also with `--force` |

`starship check` reports a missing, linked, or different copy as `starship/skill-copies`, and a
`CLAUDE.md` that never loads `AGENTS.md` as `starship/claude-md`. Unless `bunfig.toml` already
ignores their Markdown, `init` lists both skill directories in `.prettierignore`. When it creates a file, it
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
