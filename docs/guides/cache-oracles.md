# Cache oracle runs in CI

Add Starship's cache step to the job that runs `starship oracle`. It ships for GitHub Actions, Depot
CI, and TanStack Source, and keeps [the Bun engine](../reference/cli.md#the-bun-engine),
`node_modules/.starship-oracle/engine/` at the workspace root, between runs. That saves the engine's
build. The engine still judges every mutant on each run.

After the job passes, the step saves the engine only when the job built one.

In Starship's own GitHub CI, building the engine takes 13 to 20 s. Restoring it takes 2 s.

A local machine needs no setup: the engine stays where `starship oracle` writes it.

Before you start, `bunx starship oracle` must pass on your machine. The `oracles-setup` skill
covers that part.

## GitHub Actions

Add the `oracle-cache` action between the install step and the oracle step:

```yaml
- uses: stacbuild/starship/actions/oracle-cache@starship-v0.3.5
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
      - run: bun install --frozen-lockfile
      - uses: stacbuild/starship/actions/oracle-cache@starship-v0.3.5
      - run: bunx starship oracle --contexts 4
```

## Depot CI

Use the same step in `.depot/workflows/`:

```yaml
- uses: stacbuild/starship/actions/oracle-cache@starship-v0.3.5
```

- **Version:** use Starship 0.3.5 or later, for the package and the tag. Earlier versions of the step
  do not keep the engine.
- **`depot ci run`:** it can restore a cache but not save one. To test the cache, start the workflow
  from a push, a pull request, or `depot ci dispatch`.

## TanStack Source

The GitHub action does not work here, because TanStack Source runs actions without GitHub's cache
service. Import the `oracleCache` step instead and put it between the install step and the
oracle step:

```ts
oracleCache(),
```

1. Write `.source/workflows/oracles.ts`:

   ```ts
   import { defineWorkflow, pullRequest, push, setup } from "@tanstack-source/ci";
   import { oracleCache } from "src:stacbuild/starship@starship-v0.3.5/actions/oracle-cache/source.ts";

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
| GitHub Actions, Depot CI | `Cache restored from key: oracle-engine-` |
| TanStack Source | `Restored the cache oracle-engine-` |

The oracle step of the second run then no longer prints `building the Bun engine`. A cache is saved
only when the job passes. The step also looks for a key that starts with `starship-oracle-`, which
only Starship 0.4.0 and earlier wrote: `No cache found` for that key is normal.

## Rules for every CI

- **Run the oracles on pushes to `main`.** A new branch starts from the cache of `main`. Without a
  run on `main`, the first run of every pull request starts empty.
- **Use the tag of the version you install.** When you upgrade `@stacbuild/starship`, change the
  tag too. On TanStack Source, run `src ci update --pin` again.
- **Install first.** `npm ci` deletes `node_modules`, and a restored engine with it.
- **Keep the workspace root at the root of the repository.** The step looks for the engine there.
- **Put the step before `starship check` too** when you run it without `--fast`, because it then
  runs the oracles.

## When a run is still slow

The engine is built again in the first run after the lockfile, Bun, or Starship changes, and after an
oracle imports a file of an installed package for the first time. The step then saves the new engine.

## Another CI provider

Restore `node_modules/.starship-oracle/engine/` after the install step, and save it after
`starship oracle` passes. Look it up by operating system, CPU architecture, and lockfile, and save it
under a new key whenever `starship oracle` builds an engine. With a key made only of those three, an
engine that was built again is never saved, and every run builds it.
