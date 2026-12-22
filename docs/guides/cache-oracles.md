# Cache oracle runs in CI

Add one step before `starship oracle`, and CI recomputes only the results your change affects.
Starship ships that step for GitHub Actions, Depot CI, and TanStack Source. In Starship's own GitHub CI,
the oracle step takes 8 min 40 s with an empty cache and 15 s when every result is reused.

A local machine needs no setup: `starship oracle` keeps its cache in the OS temporary directory.

Before you start, `bunx starship oracle` must pass on your machine. The `oracles-setup` skill
covers that part.

## GitHub Actions

Add the `oracle-cache` action before the oracle step:

```yaml
- uses: stacbuild/starship/actions/oracle-cache@starship-v0.3.4
```

A complete `.github/workflows/oracles.yml`:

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
      - uses: actions/setup-node@v7
        with:
          node-version: 22
      - uses: stacbuild/starship/actions/oracle-cache@starship-v0.3.4
      - run: bun install --frozen-lockfile
      - run: bunx starship oracle --contexts 4
```

## Depot CI

Use the same step in `.depot/workflows/`:

```yaml
- uses: stacbuild/starship/actions/oracle-cache@starship-v0.3.4
```

- **Version:** use Starship 0.3.4 or later, for the package and the tag. Before 0.3.3, Depot CI never
  saves the cache. With 0.3.3, the first run on each kernel build recomputes every result.
- **`depot ci run`:** it can restore a cache but not save one. To test the cache, start the workflow
  from a push, a pull request, or `depot ci dispatch`.

## TanStack Source

The GitHub action does not work here, because TanStack Source runs actions without GitHub's cache
service. Import the `oracleCache` step instead and put it before the oracle step:

```ts
oracleCache(),
```

1. Write `.source/workflows/oracles.ts`:

   ```ts
   import { defineWorkflow, pullRequest, push, setup } from "@tanstack-source/ci";
   import { oracleCache } from "src:stacbuild/starship@starship-v0.3.4/actions/oracle-cache/source.ts";

   export default defineWorkflow("oracles", {
     on: [pullRequest({ branches: ["main"] }), push({ branches: ["main"] })],
   }).job("oracle", {
     egress: ["registry.npmjs.org", "github.com", "release-assets.githubusercontent.com"],
     steps: [
       setup.bun({ version: "1.5.0" }),
       oracleCache(),
       { name: "Install", run: "bun install --frozen-lockfile" },
       { name: "Oracles", run: "bunx starship oracle" },
     ],
   });
   ```

2. Pin the import to its commit. This writes `.source/src.lock`:

   ```sh
   src ci update --pin
   ```

3. Check the workflow, then commit it with the lock:

   ```sh
   src ci plan
   git add .source .gitignore
   ```

After a new clone, run `src ci sync` to download the pinned module for `src ci plan` and your
editor.

## Check that it works

Run CI twice on one branch and read the log of the second run:

| CI | The cache step prints |
| :--- | :--- |
| GitHub Actions, Depot CI | `Cache restored from key: starship-oracle-` and the run id |
| TanStack Source | `Restored the cache starship-oracle-` and a unique id |

The oracle step of the second run then takes seconds. A cache is saved only when the job passes.

## Rules for every CI

- **Run the oracles on pushes to `main`.** A new branch starts from the cache of `main`. Without a
  run on `main`, the first run of every pull request starts empty.
- **Use the tag of the version you install.** When you upgrade `@stacbuild/starship`, change the
  tag too. On TanStack Source, run `src ci update --pin` again.
- **Give each oracle job its own `key`.** Two jobs or matrix legs with the same key replace each
  other's cache. On GitHub Actions and Depot CI, set
  `with: { key: oracle-${{ matrix.package }} }`. On TanStack Source, call `oracleCache({ key: "oracle-billing" })`.
- **Pass `TMPDIR` through Turborepo.** When the job sets `TMPDIR` and `turbo` runs the oracles, add
  `"passThroughEnv": ["TMPDIR"]` to the task in `turbo.json`. Otherwise `starship oracle` writes its
  cache to `/tmp`, where the step does not look.
- **Put the step before `starship check` too** when you run it without `--fast`, because it then
  runs the oracles.

## When a run is still slow

These runs recompute every result, and the next run is fast again:

- the first run after `package.json` changes, which includes a version bump;
- the first run on each Linux kernel build with Starship 0.3.3 or earlier. Depot CI machines run
  many kernel builds, so upgrade to 0.3.4;
- the first run after an upgrade of Node.js or `@tanstack/oracles`.

An edit to a file that many oracles load recomputes most results. [The evidence
cache](ci.md#starship-oracle) explains what each result depends on.

## Another CI provider

Restore the `oracle-gaps-*` directories of the OS temporary directory before `starship oracle`, and
save them after it passes. Check the repository out to the same path on every run, because the
directory name comes from the package's real path.
