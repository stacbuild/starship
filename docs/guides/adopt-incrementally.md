# Adopt Starship incrementally

An existing repository can adopt Starship one module at a time and keep its folder layout. Each
step below ends with `starship check` and `starship lint` passing, so every step can merge on
its own. A greenfield Effect 4 repository can take every step in its first commit.

## 1. Start neutral

```sh
bun add --dev --exact @stacbuild/starship
bunx starship init
```

`init` declares every workspace as `tooling`. A `tooling` workspace may depend on any kind, so the
DAG check passes while it still proves that every workspace is declared, every declaration names a
real workspace, and the graph has no cycle. Wire `starship check` into CI now, uncached (see
[CI](ci.md)).

`init` also writes `Starship.sunsets()`, `Starship.papercuts()`, and `Starship.context()` into
`packs`. Each is opt-in: `starship check` runs the sunsets, papercuts, and context and prose
checks only when its pack is in `packs`. Remove any pack you are not ready for; `Starship.core()`
is the only required one.

## 2. Ledgers: sunsets and papercuts

Keep `Starship.sunsets()` before you tighten anything else. Every deliberate temporary exception
from here on goes into `sunsets.yaml` with a retirement trigger, instead of a disabled rule:

- `waiveDagEdges` downgrades an exact manifest edge to a warning while the entry is active.
- `waiveImports` lets `starship/boundary-imports` allow an exact import.
- `waiveLint` turns one rule off for exact paths.
- `quarantine: true` blocks new imports of the entry's paths.

`Starship.papercuts()` adds a ledger for friction your agents hit; it never blocks a PR. Use the
`sunsets` and `log-papercut` skills to write entries. Move either ledger with `{ file }`.

## 3. Declare real kinds

Assign kinds from the bottom of the graph up: `shared`, then `platform`, then `vendor` and
`domain`, then `app`. Each change can surface `starship/kind-matrix`,
`starship/domain-vendor-isolation`, or `starship/shared-browser-safe` findings. Fix each with the
first fix `starship explain` ranks, or record a sunset with `waiveDagEdges` and an `expires` date
when the fix needs its own PR. `starship dag` prints the graph as you go.

## 4. Context docs and prose

`Starship.context()` checks that `AGENTS.md` (150 lines), `CONTEXT-MAP.md` (100 lines), and
`GLOSSARY.md` exist, that every `domain` and stateful `vendor` has a `CONTEXT.md` (300 lines) and
a map row, that relative links in those files, `README.md`, and `docs/**/*.md` resolve, and that
Markdown passes the other prose rules. The em-dash check reads each file git does not ignore,
outside `dist`, `build`, `coverage`, and the linked skill directories, that ends in `.md`, `.mdx`,
`.yaml`, `.yml`, `.json`, `.txt`, `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, or `.cjs`.
It skips every other file, such as `.css` and `.html`.
Raise a cap with `agentsMaxLines`, `contextMapMaxLines`, or `domainContextMaxLines` while you
trim, then lower it again.

## 5. Lint

`starship lint` compiles the policy directly from `starship.config.ts` and turns on the strict
preset, kind boundaries, zero prose comments, and test integrity at once. On a large codebase:

1. Run `starship lint` and group the findings by rule id.
2. Fix the mechanical ones first: em-dashes, junk-drawer file names, and casts.
3. Record a sunset with `waiveLint` for each path you cannot fix in this PR; `starship lint` reads
   the declared `Starship.sunsets()` ledger automatically (see
   [getting started](../getting-started.md#lint-configuration-in-starshipconfigts)).

Then add `zones` and `allowedPaths` to the workspaces whose internal layers you want to hold
apart.

## 6. Budgets: fileSize and thinShell

`Starship.fileSize({ budgets })` caps lines of code per file and `Starship.thinShell({ budgets })`
caps branch points per function in I/O shells. Start each budget just above today's largest file
or function, then lower it as you split. The last budget whose paths match a file wins, so list
the general budget first and the exceptions after it.

## 7. Effect

Add `Starship.effect()` to `packs` once business code uses Effect services; `starship lint` loads
the Effect plugin automatically. Name the packages that run Effects or own the runtime in `hosts`,
and extend `@stacbuild/starship/effect/tsconfig.json`. A repository without Effect skips this step.

## 8. Oracles

Add `Starship.oracle()` to `packs` (`starship lint` loads the oracle plugin automatically), then
follow the `oracles-setup` skill for one package. `starship oracle --allow-gaps` explores; only a
run with no gaps closes the work. Then tighten in this order:

1. `strict` rules for the packages whose code every oracle must own.
2. `lock: {}` and a first `starship oracle lock`, with the laws approved by a human.
3. `maxStatementChars` and `banFakeAttribution`, which keep new laws short and honest.

## 9. The remaining packs

- `Starship.database({ package })` when one `platform` package owns the database and each
  `domain` or stateful `vendor` owns a `db` slice.
- `Starship.ambientEnv()` to keep `process.env` reads in the workspaces `allow` selects.
- `Starship.rules([...])` for the repository's own deny rules.

The [config reference](../reference/config.md) lists every option.
