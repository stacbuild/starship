# Run Starship in CI

Run `starship check` on every pull request and push to `main`, or split it into three parallel CI
jobs using `--fast`:

| Command | Fails on |
| :--- | :--- |
| `starship check` | Setup, ledgers, DAG, tsconfig, context, prose, dead code, oracle lock, lint, and oracles (all enabled steps) |
| `starship check --fast` | Setup, ledgers, DAG, tsconfig, context, prose, dead code, and oracle lock (uncached repo-wide checks) |
| `starship lint` | Lint errors, rules or files Oxlint cannot run, `bunfig.toml` `[lint]` overrides, and unlinted test files |
| `starship oracle` | Failing oracles or calibrations, unreached declared states, and gaps |

The examples use GitHub Actions; the commands work on any CI runner with Bun 1.5.0 or later.
[Share oracle results](cache-oracles.md) also has a complete TanStack Source workflow.

## starship check

```yaml
- uses: oven-sh/setup-bun@v2
  with:
    bun-version: 1.5.0
- run: bun install --frozen-lockfile
- run: bunx starship check
```

Never cache its result. A sunset falls due on a date or when a `command` or `semver` trigger turns
true, with no change in the repository, so only an uncached run notices.

A due sunset fails the check. On a deploy from `main`, it warns instead, so a hotfix never waits on
a sunset owner. `starship check` warns instead of failing when any of these hold:

- it runs with `--warn-due`;
- `STARSHIP_WARN_DUE_SUNSETS=1` is set;
- `GITHUB_REF` is `refs/heads/main` and `GITHUB_EVENT_NAME` is `push` or `workflow_dispatch`.

Pull requests still fail, so the next change to the repository hands the decision back to the
sunset's owner. Orphaned paths, schema errors, and failing trigger commands fail in every mode.
Pass `--skip-commands` only where a `command` trigger cannot run.

## starship lint

```yaml
- run: bunx starship lint
```

`starship lint` runs `bun lint --flavor=oxlint --type-aware --no-inline-config` with the JSON
config compiled automatically from `starship.config.ts`. Two guards make a green run mean the
whole config ran:

- **Inline config is off.** `--no-inline-config` ignores every `oxlint-disable` comment, so a rule
  turns off only through `Starship.oxlint({ overrides })` in `starship.config.ts` or a sunset
  `waiveLint` entry that a reviewer sees.
- **Nothing is skipped.** `bun lint --doctor` must report no rule that does not run and no file it
  cannot lint, and every test file under the lint targets must appear in `bun lint --list-files`.
  A test file with an uppercase extension, or one an ignore pattern hides, fails the run.

Type-aware rules need the repository's `tsconfig.json` and `@types/bun`, so install dependencies
before the lint step.

## starship oracle

```yaml
oracle:
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v7
    - uses: oven-sh/setup-bun@v2
      with:
        bun-version: 1.5.0
    - run: bun install --frozen-lockfile
    - uses: stacbuild/starship/actions/oracle-cache@starship-v0.5.0 # x-release-please-version
    - run: bunx starship oracle --contexts 4
```

`starship oracle` runs the gap check on [its Bun engine](../reference/cli.md#the-bun-engine). The job
needs no Node.

**What CI does not repeat.** A package that passed is not judged again until something that its result
depends on changes ([what counts](../reference/cli.md#results-kept-between-runs)). CI and local
machines share these results, and CI jobs share the engine, through a remote cache such as Depot Cache.
Without one, the `oracle-cache` step keeps both between CI runs.
[Share oracle results](cache-oracles.md) sets up either.

**One run for the workspace.** Run `starship oracle` once, from the workspace root. The engine then
checks every package in one program that shares the CPU cores. One run per package starts an engine
for each and takes longer in total. With Turborepo, make it
[a root task without a cache](cache-oracles.md#with-turborepo).

**A nightly run.** Kept results trust that Starship knows everything a result depends on. To check
that, run `starship oracle --no-cache` on `main` every night: it judges every package again.
`TURBO_FORCE=true` does the same.

**The second look.** When `CI` is set, the engine repeats each rejection by a single history in
modules loaded anew ([`--recheck`](../reference/cli.md#single-histories-first)). Pass `--recheck off` to leave it out.

## The oracle lock

`oracles.lock` is the human-reviewed copy of every oracle law. With
`Starship.oracle({ lock: {} })` in `packs`, `starship check` compares each law's `id`, package,
`statement`, and `limits` with the lock, and prints a word diff of every added, changed, or removed
law when they differ. While no oracle file declares a law, `starship check` passes without the lock
file, so a repository can turn the lock on before it writes its first oracle.

A changed law changes what the code must do, so a person approves it:

1. An agent proposes the law change in the oracle file, runs `starship check`, and prints
   `starship laws --diff` verbatim.
2. A person reads the pending laws (each statement in full, a changed one with its old text,
   new text, and changed words) and approves them.
3. With that approval, someone runs `starship oracle lock`, which rewrites the lock from the oracle
   files, and commits the lock with the oracle change.

Never edit `oracles.lock` by hand, and never let an agent run `starship oracle lock` without that
approval. Add this rule to `AGENTS.md`, and protect the lock with a `.github/CODEOWNERS` entry so
every change to it needs a code owner's review:

```text
/oracles.lock @your-org/maintainers
```

Turn on "Require review from Code Owners" in the branch protection rule for `main`.
