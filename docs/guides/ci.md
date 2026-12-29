# Run Starship in CI

Run `starship check` on every pull request and push to `main`. It is the whole quality bar of the
workspace in one command: types and Effect diagnostics, format, lint, boundaries, dead code, ledgers,
the oracle lock, and every oracle. Your pipeline adds only the tasks your repository owns, such as
`test` and `build`.

The examples use GitHub Actions; the commands work on any CI runner with Bun 1.5.0 or later.
[Share oracle results](cache-oracles.md) also has a complete TanStack Source workflow.

## starship check

```yaml
check:
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v7
    - uses: oven-sh/setup-bun@v2
      with:
        bun-version: 1.5.0
    - run: bun install --frozen-lockfile
    - uses: stacbuild/starship/actions/oracle-cache@starship-v0.10.4 # x-release-please-version
    - run: bunx starship check
    - run: bunx turbo run test build
```

### What a monorepo no longer declares

`starship check` runs once, from the root, over every declared workspace. Delete what it replaces:

| Delete | Replaced by |
| :--- | :--- |
| `typecheck` and `effect` scripts and Turbo tasks (`bun check`, `effect-tsgo tsc --noEmit`) | The `typecheck` step |
| `format:check` (`bun fmt --check`) | The `format` step |
| `lint` scripts and Turbo tasks (`starship lint`) | The `lint` step |
| `oracle` scripts and Turbo tasks (`starship oracle`) | The `oracle` step |
| `vitest`, `@tanstack/oracles`, `fast-check`, and `esbuild`, when only oracles used them, and `setup-node` | The Bun engine of `starship oracle` |

Each workspace keeps its `tsconfig.json`, its `test` script, and a `build` script when it builds
something. `turbo.json` keeps `test` and `build`. With `Starship.effect()`, keep `@effect/tsgo` in the
root `devDependencies`.

### Run the oracles in their own job

When the oracles take longer than the rest, split them off:

| Job | Fails on |
| :--- | :--- |
| `starship check --fast` | Every step but the oracles, and code no oracle owns in a strict package |
| `starship oracle` | Failing oracles or calibrations, unreached declared states, and gaps |

`starship check --fast` also fits a pre-push hook. A full `starship check` skips the oracles when an
earlier step fails; pass `--keep-going` to run them anyway.

### Never cache the result

Do not make `starship check` a cached Turbo task. A sunset falls due on a date or when a `command`
or `semver` trigger turns true, with no change in the repository, so only an uncached run notices.

A due sunset fails the check. On a deploy from `main`, it warns instead, so a hotfix never waits on
a sunset owner. `starship check` warns instead of failing when any of these hold:

- it runs with `--warn-due`;
- `STARSHIP_WARN_DUE_SUNSETS=1` is set;
- `GITHUB_REF` is `refs/heads/main` and `GITHUB_EVENT_NAME` is `push` or `workflow_dispatch`.

Pull requests still fail, so the next change to the repository hands the decision back to the
sunset's owner. Orphaned paths, schema errors, and failing trigger commands fail in every mode.
Pass `--skip-commands` only where a `command` trigger cannot run.

## What the lint step guarantees

The `lint` step runs `starship lint`, which is
`bun lint --flavor=oxlint --type-aware --no-inline-config` with the JSON config compiled
automatically from `starship.config.ts`. Two guards make a green run mean the whole config ran:

- **Inline config is off.** `--no-inline-config` ignores every `oxlint-disable` comment, so a rule
  turns off only through `Starship.oxlint({ overrides })` in `starship.config.ts` or a sunset
  `waiveLint` entry that a reviewer sees.
- **Nothing is skipped.** `bun lint --doctor` must report no rule that does not run and no file it
  cannot lint, and every test file under the lint targets must appear in `bun lint --list-files`.
  A test file with an uppercase extension, or one an ignore file hides, fails the run. To
  leave out the test files of a fixture, list it in `pathIgnorePatterns` of the `[test]` section in
  `bunfig.toml`, so `bun test` skips them too.

Type-aware rules need the repository's `tsconfig.json` and `@types/bun`, so install dependencies
before the lint step.

## starship oracle

A job of its own looks like this:

```yaml
oracle:
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v7
    - uses: oven-sh/setup-bun@v2
      with:
        bun-version: 1.5.0
    - run: bun install --frozen-lockfile
    - uses: stacbuild/starship/actions/oracle-cache@starship-v0.10.4 # x-release-please-version
    - run: bunx starship oracle --contexts 4
```

`starship oracle` runs the gap check on [its Bun engine](../reference/cli.md#the-bun-engine). The job
needs no Node.

**What CI does not repeat.** A package that passed is not judged again until something that its result
depends on changes ([what counts](../reference/cli.md#results-kept-between-runs)). CI and local
machines share these results, and CI jobs share the engine, through a remote cache such as Depot Cache.
Without one, the `oracle-cache` step keeps both between CI runs.
[Share oracle results](cache-oracles.md) sets up either.

**What a merge does not repeat.** With a remote cache, the push to `main` after a merge takes the
results of the pull request, so an unchanged tree judges nothing and `main` needs no job that warms the
cache. The `oracle-cache` step cannot do that, because GitHub does not let `main` read the caches of a
pull request:
[Reuse what a pull request verified on main](cache-oracles.md#reuse-what-a-pull-request-verified-on-main).

**Why it repeats something.** Each package that runs again prints a line such as
`starship oracle: cache miss for @acme/cards: sources changed`, also on a new runner. To see where the
time of a slow run goes, add [`--timings`](../reference/cli.md#timings).

**One run for the workspace.** Run `starship oracle` once, from the workspace root. The engine then
checks every package in one program that shares the CPU cores. One run per package starts an engine
for each and takes longer in total. With Turborepo, make it
[a root task without a cache](cache-oracles.md#with-turborepo).

**A nightly run.** Kept results trust that Starship knows everything a result depends on. To check
that, run `starship oracle --no-cache` on `main` every night: it judges every package again.
`TURBO_FORCE=true` does the same.

Run CI without `--since`: `starship check --since <commit>` exits 0 while
[inherited findings](../reference/cli.md#new-and-inherited-findings) remain. It is for agents and people
who work on top of a commit that already has findings.

## The oracle lock

`oracles.lock` is the human-reviewed copy of every oracle law. With `Starship.oracle()` in `packs`,
unless it sets `lock: false`, `starship check` compares each law's `id`, package,
`statement`, and `limits` with the lock, and prints the changed rules of every changed law, and the id
of every added or removed law, when they differ. While no oracle file declares a law, `starship check` passes without the lock
file, so a repository needs no lock before it writes its first oracle.

An oracle can also change what it accepts while its law text stays the same. The `lock` step and
`starship laws --diff` print a [notice](../reference/cli.md#oracle-body-changes) for each such law, which
fails nothing.

A changed law changes what the code must do, so a person approves it:

1. An agent finishes the whole change, with the proposed laws in the oracle files and every step but
   `lock` green in `starship check --keep-going`. Then it prints `starship laws --diff` verbatim, with input and output examples for
   each subtle or lossy rule.
2. A person reads the pending laws (each statement in full, with the new, gone, moved, and edited
   rules of a changed one marked) and approves them. `starship laws --diff --html --out <file>`
   writes the same review as a page.
3. With that approval, the agent runs `starship oracle lock`, which rewrites the lock from the oracle
   files, and commits the lock with the oracle change.

Never edit `oracles.lock` by hand, and never let an agent run `starship oracle lock` without that
approval. Add this rule to `AGENTS.md`, and protect the lock with a `.github/CODEOWNERS` entry so
every change to it needs a code owner's review:

```text
/oracles.lock @your-org/maintainers
```

Turn on "Require review from Code Owners" in the branch protection rule for `main`.
