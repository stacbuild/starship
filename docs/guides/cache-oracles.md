# Share oracle results

`starship oracle` keeps two things, so that no machine repeats work that another one did:

| What | What it saves |
| :--- | :--- |
| [The results](../reference/cli.md#results-kept-between-runs) of packages that passed | The check of every package that your change does not affect |
| [The engine](../reference/cli.md#the-bun-engine) | The engine's build |

It looks for them in this order:

1. **On your machine**, in `~/.cache/starship/`. All worktrees and repositories share this folder.
2. **In a remote cache**, when you [set one up](#set-up-a-remote-cache). CI writes it, and every
   machine reads it.
3. **Nowhere:** it checks the package or builds the engine, then keeps what it made.

Results from Linux also count on a Mac. An engine only fits the operating system and CPU
architecture that built it.

Before you start, `bunx starship oracle` must pass on your machine. The `oracles-setup` skill
covers that part.

## On your machine

There is nothing to set up. A second worktree uses what the first one already checked.

- **Another folder:** set `STARSHIP_CACHE_DIR`. Without it, Starship follows `XDG_CACHE_HOME`.
- **A folder it cannot write to**, as in some agent sandboxes: Starship says so and uses
  `node_modules/.starship-oracle/` at the workspace root instead.
- **Size:** what nobody used for 14 days goes away, and at most eight engines stay.
  You can delete the folder at any time.

## Set up a remote cache

Starship uses the same servers as Turborepo's Remote Cache, with the same settings. If Turborepo
already gets these variables, Starship needs nothing else:

| Variable | Value |
| :--- | :--- |
| `TURBO_API` | The address of the server, such as `https://cache.depot.dev` |
| `TURBO_TOKEN` | The token for it |
| `TURBO_TEAM` or `TURBO_TEAMID` | Your team or organization there |

Any server with [Turborepo's Remote Cache API](https://turborepo.dev/docs/core-concepts/remote-caching)
works. Starship was tested with [Depot Cache](https://depot.dev/docs/cache/integrations/turbo),
which answers 404 to a client whose `User-Agent` does not name `turbo`, so Starship sends
`starship (turbo-compatible)`.

- **CI:** Depot CI sets the three variables itself. In another CI, set them for the step that runs
  `starship oracle`.
- **Local machines:** set the three variables in your shell.

### Who writes

Only CI uploads, which means a run with `CI` set. Other machines only read, so a result from a local
machine never counts in CI. These settings of Turborepo also apply:

| Setting | Effect on `starship oracle` |
| :--- | :--- |
| `TURBO_REMOTE_CACHE_READ_ONLY=true`, or `TURBO_CACHE` with `remote:r` | CI only reads the remote cache |
| `TURBO_CACHE` without `remote` | The remote cache is not used |
| `TURBO_FORCE=true` | Every package is checked, as with `--no-cache` |
| `TURBO_REMOTE_CACHE_SIGNATURE_KEY` | Uploads are signed with this secret, and a download without that signature is not used |

The reports in the remote cache quote lines of your code. Use a server that you trust with it. Who can
write to the server can also change results and the engine that your machines run, so set a signature
key when more people can write than you trust.

### When it does not work

A remote cache never makes a run fail. When it refuses a request or does not answer, `starship oracle`
prints one line that starts with `goes on without the remote cache` and checks the packages itself.

### With Turborepo

Run `starship oracle` once for the whole workspace and turn Turborepo's cache off for it, because
Starship already knows which packages changed:

```json
{
  "tasks": {
    "//#oracle": { "cache": false }
  }
}
```

The task runs the `oracle` script of the root `package.json`, such as `"oracle": "starship oracle"`.
Turborepo passes its own `TURBO_*` variables on. Add `STARSHIP_CACHE_DIR` to the task's
`passThroughEnv` if you set it.

## CI without a remote cache

Add Starship's cache step to the job that runs `starship oracle`. It copies
`~/.cache/starship/oracle/` from one CI run to the next. Local machines cannot read it. The step does
nothing when `TURBO_API` and `TURBO_TOKEN` are set, so Depot CI does not need it.

### GitHub Actions

Add the `oracle-cache` action between the install step and the oracle step:

```yaml
name: Oracles

on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  oracle:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: oven-sh/setup-bun@v2
        with:
          bun-version: 1.5.0
      - run: bun install --frozen-lockfile
      - uses: stacbuild/starship/actions/oracle-cache@starship-v0.10.3 # x-release-please-version
      - run: bunx starship oracle --contexts 4
```

### TanStack Source

The GitHub action does not work here, because TanStack Source runs actions without GitHub's cache
service. Import the `oracleCache` step instead:

1. Write `.source/workflows/oracles.ts`:

   ```ts
   import { defineWorkflow, pullRequest, push, setup } from "@tanstack-source/ci";
   import { oracleCache } from "src:stacbuild/starship@starship-v0.10.3/actions/oracle-cache/source.ts"; // x-release-please-version

   export default defineWorkflow("oracles", {
     on: [pullRequest({ branches: ["main"] }), push({ branches: ["main"] })],
   }).job("oracle", {
     egress: ["registry.npmjs.org", "github.com", "release-assets.githubusercontent.com"],
     steps: [
       setup.bun({ version: "1.5.0" }),
       { name: "Install", run: "bun install --frozen-lockfile" },
       oracleCache(),
       { name: "Oracles", run: "bunx starship oracle" },
     ],
   });
   ```

2. Pin the import to its commit. This writes `.source/src.lock` and generates local `.source/.modules/` and `.source/tsconfig.json` files:

   ```sh
   src ci update --pin
   ```

3. Ignore the generated local files in `.gitignore` so only `.source/src.lock` and `.source/workflows/*` are committed:

   ```text
   .source/.modules/
   .source/tsconfig.json
   ```

4. Check the workflow, then commit it with the lock and `.gitignore`:

   ```sh
   src ci plan
   git add .source .gitignore
   ```

After a new clone, run `src ci sync` to download the pinned module for `src ci plan` and your
editor.

### Reuse what a pull request verified on main

Without a remote cache, a push to `main` judges again what the pull request already judged:

| CI | What a push to `main` can read |
| :--- | :--- |
| A [remote cache](#set-up-a-remote-cache), in any CI | Every result that a pull request uploaded. A package runs only when its inputs differ from those that the pull request tested, so an unchanged tree runs nothing. |
| GitHub Actions with the step | Only caches of `main`. GitHub keeps the caches of a pull request to that pull request, and an action cannot change that. |
| TanStack Source with the step | Only caches of `main`. But the forge gives a push the pass of a trusted pull request job whose commit had the same tree. |

- **For the full effect, set up a remote cache.** Then remove a separate job that only warms the cache
  on `main`: each pull request run uploads its results as it ends, and other pull requests need not
  wait for `main`.
- **On TanStack Source without one**, put the oracle job in one workflow with both `pullRequest` and
  `push` triggers, as [above](#tanstack-source), not in a warm-up workflow of its own. A job with
  secrets, variables, or permissions never takes the pass of a pull request. A job that takes a pass
  does not run, so it saves no cache for `main`, and the next pull request judges those packages again.
- **Who can write counts.** With a remote cache, a pull request that gets `TURBO_TOKEN` can write
  results that `main` trusts. Give the token only to pull requests of people you trust, and run
  `starship oracle --no-cache` on `main` every night.

### Rules for the step

- **Run the oracles on pushes to `main`.** A new branch starts from the cache of `main`. Without a
  run on `main`, the first run of every pull request starts empty. On TanStack Source, a pull request
  that reuses a cache from `main` (`reusedFrom`) does not automatically promote that cache onto
  `branch:main` when merged, so keep `push({ branches: ["main"] })` so `main` populates its own cache
  after merge.
- **Use the tag of the version you install.** When you upgrade `@stacbuild/starship`, change the
  tag too. On TanStack Source, run `src ci update --pin` again.
- **Give each oracle job its own `key`.** Two jobs or matrix legs with the same key replace each
  other's results. All jobs share the engine. On GitHub Actions, set
  `with: { key: oracle-${{ matrix.package }} }`. On TanStack Source, call `oracleCache({ key: "oracle-billing" })`.
- **Put the step before `starship check`.** It runs the oracles unless you pass `--fast`.

### Another CI provider

Restore `~/.cache/starship/oracle/` before `starship oracle`, and save it under a new key after the job
passes. Restore the newest one, whatever changed since: Starship checks each result before it uses it,
so an old folder never hides a change.

## Check that it works

Run CI twice on one commit. In the second run, each package says `unchanged since an earlier run`, and
`building the Bun engine` is gone. With a remote cache, this line is new:

```text
starship oracle: took the result of 6 package(s) from the remote cache
```

A local machine prints the same line when it takes over what CI checked.

## When every package runs again

- **Bun, Starship, or one of Starship's engine dependencies changed.** Then every package runs again
  and the engine is built again.
- **A package that many others import changed.** Then those run again too.
- **A direct or transitive dependency of a package changed** (or got a matching entry in
  `patchedDependencies`). Then only the packages that use it run again; unrelated `bun.lock` edits
  keep unaffected packages cached.
- **An oracle imports an installed package for the first time.** Then only the engine is built again.
- **The local install does not match the lockfile.** Then the results of CI do not count for the
  packages whose installed dependencies differ. Run `bun install`.
- **A package failed or has a gap.** Starship keeps no such result, so it runs every time.

### Why a package missed

When a package misses the cache, `starship oracle` prints the reason on stderr, such as
`starship oracle: cache miss for @acme/cards: dependencies changed`:

| Reason | What differs from the earlier result |
| :--- | :--- |
| `engine changed` | Bun, Starship, or a dependency of the engine |
| `dependencies changed` | An installed package that the package uses, its integrity in `bun.lock`, or its patch |
| `sources changed` | A file in the package's TypeScript program, also one of another workspace package |
| `config changed` | A `tsconfig.json`, the `bunfig.toml`, or a resolution field of a `package.json` |
| `settings changed` | An option such as `--seed`, or `allowEmbeddedSqlite` |
| `env changed` | A variable that oracles see, such as `ORACLE_LEVEL` |
| `read files changed` | A file that an oracle reads while it runs |
| `no cached entry for these inputs` | Nothing: the result was deleted |
| `no prior cached result` | Unknown: neither this machine nor the remote cache has a result of this package |

One line can name several, such as `sources, config changed`. A machine compares with the last result
of the package that it kept or used. The `oracle-cache` step copies the hashes for that along with the
results. A new machine with a remote cache, such as a CI runner, compares with the uploaded result
that has the most in common. Starship 0.10.1 and earlier did not upload those hashes, so the first
CI run after an upgrade from them prints `no prior cached result`.
