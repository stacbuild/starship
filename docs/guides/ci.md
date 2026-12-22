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
    - uses: actions/setup-node@v7
      with:
        node-version: 22
    - uses: stacbuild/starship/actions/oracle-cache@starship-v0.3.2
    - run: bun install --frozen-lockfile
    - run: bunx starship oracle --contexts 4
```

`starship oracle` runs the gap check on Node 22.15.0 or later. It runs cold by default; never pass
`--daemon` in CI.

**The evidence cache.** The gap check stores the evidence of each run in `evidence.sqlite`, in a
state directory under the OS temporary directory, keyed by the package's real path. A later cold
run reuses every unit whose recorded inputs are unchanged and recomputes the rest, so a hit never
hides a change. Starship rewrites its generated Vitest config only when its content changes, so the
config stays one of the unchanged inputs.

A local machine keeps the cache between runs with no setup. A GitHub-hosted runner starts empty, so
add the `oracle-cache` action before the oracle step. It restores the newest cache of the branch, or
of the default branch when the branch has none, and saves the cache after the job passes. Run the
oracles on pushes to `main` too, so a new pull request starts from a full cache.

- **Version:** use the release tag of the `@stacbuild/starship` version you install.
- **Several oracle jobs:** give each job or matrix leg its own `key`, such as
  `with: { key: oracle-${{ matrix.package }} }`. Jobs with the same `key` save over one name, and
  only the first save counts.
- **`starship check`:** without `--fast` it also runs the oracles, so the action speeds it up too.
- **Other CI providers:** restore and save the `oracle-gaps-*` directories in the OS temporary
  directory, and check out to the same path on every run.

Reuse needs `node:sqlite` (Node 22.13 or later), which Node 22.15 has.

Every environment variable is a recorded input, because Vitest reads the whole environment when it
starts, and a CI provider sets different ones on each run and each machine. `starship oracle`
therefore passes the gap check only these:

- `CI`, `GITHUB_ACTIONS`, `DEBUG`, `TZ`, and the variables for the path, home, shell, locale,
  terminal colors, and temporary directory;
- `NODE_ENV`, `NODE_OPTIONS`, `NODE_PATH`, and `NODE_PRESERVE_SYMLINKS`;
- names that start with `ORACLE_`, the `--env-prefix`, `VITE_`, or `VITEST_`;
- the settings of the `asdf`, `mise`, `nvm`, `proto`, and `volta` version managers.

An oracle or its Vitest config cannot read any other variable.

Vite also reads the Linux kernel version when it starts. GitHub runs jobs on machines with
different kernels, so the first run on each kernel is a full run. The cache holds the evidence of
every kernel it has run on.

The gap check numbers mutants across files in order, and a changed number is a changed input.
`starship oracle` therefore passes the files that most oracle files load first and the files no
oracle loads last. An edit to a file no oracle loads reuses everything. An edit to an owned file
recomputes the oracles that load it, or that load a file after it.

A change to `package.json` recomputes every unit, so the first run after a version bump is a full
run.

`--contexts` sets how many mutants run at once. The default is the number of cores minus 2, which
is 2 on a 4-core GitHub-hosted runner.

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
