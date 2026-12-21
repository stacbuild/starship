# Adopt Starship incrementally

An existing repository can adopt Starship one rung at a time and keep its folder layout. The
policy is a pyramid of seven packs, and each step below adds one. Every step ends with
`starship check` and `starship lint` passing, so it can merge on its own. A greenfield repository
can take every rung in its first commit with `Starship.core()`.

| Rung | Pack | Adds |
| :--- | :--- | :--- |
| 1 | `Starship.boundaries()` | The `dag` step and the boundary lint rules (`boundary-imports`, `import-zone`, `allowed-paths`, `no-quarantined-imports`) |
| 2 | `Starship.tsconfig()` | The `tsconfig` step: every tsconfig resolves and keeps the strict floor |
| 3 | `Starship.lintBugs()` | The bug lint rules, with type information |
| 4 | `Starship.lintStyle()` | The style lint rules |
| 5 | `Starship.testing()` | The test-integrity rules in test files |
| 6 | `Starship.prose()` | The `prose` step and `starship/no-prose-comments` |
| 7 | `Starship.deadCode()` | The `deadcode` step: dead files and unused exports |

## 1. Start with the foundation

```sh
bun add --dev --exact @stacbuild/starship
bunx starship init
```

`init` declares every workspace as `tooling` and lists the seven pyramid packs one by one beside
`Starship.sunsets()`, `Starship.papercuts()`, and `Starship.context()`. To adopt rung by rung,
keep `Starship.boundaries()` and the ledgers, delete the other pyramid packs, and add each back in
its step below. `Starship.define` requires `Starship.boundaries()` or `Starship.core()`.

A `tooling` workspace may depend on any kind, so the DAG check passes while it still proves that
every workspace is declared, every declaration names a real workspace, and the graph has no cycle.
With only the boundaries rung, `starship lint` runs the boundary rules alone and skips type
information. Wire `starship check` into CI now, uncached (see [CI](ci.md)).

## 2. Ledgers: sunsets and papercuts

Keep `Starship.sunsets()` before you tighten anything else. Every deliberate temporary exception
from here on goes into `sunsets.yaml` with a retirement trigger, instead of a disabled rule:

- `waiveDagEdges` downgrades an exact manifest edge to a warning while the entry is active.
- `waiveImports` lets `starship/boundary-imports` allow an exact import.
- `waiveLint` turns one rule off for exact paths. For `starship/dead-file` and
  `starship/unused-export`, it downgrades the `deadcode` finding to a warning.
- `quarantine: true` blocks new imports of the entry's paths.

`Starship.papercuts()` adds a ledger for friction your agents hit; it never blocks a PR. Use the
`sunsets` and `log-papercut` skills to write entries. Move either ledger with `{ file }`.

## 3. Declare real kinds and zones

Assign kinds from the bottom of the graph up: `shared`, then `platform`, then `vendor` and
`domain`, then `app`. Each change can surface `starship/kind-matrix`,
`starship/domain-vendor-isolation`, or `starship/shared-browser-safe` findings. Fix each with the
first fix `starship explain` ranks, or record a sunset with `waiveDagEdges` and an `expires` date
when the fix needs its own PR. `starship dag` prints the graph as you go.

Declaring a `domain`, `vendor`, or `shared` workspace also turns on the I/O walls there:
`starship/io-imports` keeps database access in `src/repo/` and HTTP in `src/http/` (and every
I/O import out of `shared`), `starship/adapter-io` requires each adapter file to reach its I/O,
and `starship/adapter-branches` caps adapter branch points at 6 per function and 12 per file.
Move the I/O, or record a sunset with `waiveLint` for the files that need their own PR.
`Starship.ioWalls({ httpPackages, adapters })` adds your HTTP client package and tunes the caps.

Then add `zones` and `allowedPaths` to the workspaces whose internal layers you want to hold
apart. A file belongs to the first zone that holds it, so declare the specific zone before the
broad one; `starship check` reports a zone path an earlier zone hides (`starship/shadowed-zone`).

## 4. The tsconfig floor

`Starship.tsconfig()` checks every tracked `tsconfig.json` and `tsconfig.*.json` in a declared
workspace. Each must resolve through its `extends` chain and keep `strict`,
`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `verbatimModuleSyntax`,
`isolatedModules`, `noImplicitOverride`, and `noFallthroughCasesInSwitch` on, and every workspace
that holds a TypeScript file needs its own `tsconfig.json`. Extend
`@stacbuild/starship/tsconfig.json`, or `@stacbuild/starship/effect/tsconfig.json` with Effect.

While a workspace cannot meet a flag yet, list the flag in `Starship.tsconfig({ relax })` and
record a sunset that removes it. `strict` and its sub-flags never relax. `exclude` skips a
generated or vendored tsconfig.

## 5. Lint: bugs, then style

`Starship.lintBugs()` adds the bug rules: correctness, unsafe `any` and casts, `==`, floating
promises, and the React hook rules in UI files. On a large codebase:

1. Run `starship lint` and group the findings by rule id.
2. Fix the mechanical ones first, such as `==`, casts, and unused variables.
3. Record a sunset with `waiveLint` for each path you cannot fix in this PR; `starship lint` reads
   the declared `Starship.sunsets()` ledger automatically (see
   [getting started](../getting-started.md#lint-configuration-in-starshipconfigts)).

`Starship.lintBugs({ typeAware: false })` keeps every bug rule that needs no types and skips the
ones that do, for a repository whose type information is too slow or not yet sound. Turn it back
on before you add a type-aware rule through `Starship.oxlint`.

Then add `Starship.lintStyle()`: junk-drawer file names, `type` over `interface`, `node:` import
prefixes, and the `unicorn/prefer-*` opinions. Many of them fix themselves with
`starship lint --fix`.

## 6. Testing

`Starship.testing()` adds the test-integrity rules to test files and `*.testkit.*` modules: no
module mocks, no real timers, no source reads, no inline lint disables, no spies or mock
functions, no snapshots, and no DOM render tests; and in test files, no focused or skipped tests
and an assertion in every test. `testBlocks` names the repository's own test helpers, such as `it.prop`, beside the
Effect blocks `it.effect`, `it.scoped`, and `it.live`.

## 7. Prose and context docs

`Starship.prose()` turns on the `prose` step and `starship/no-prose-comments` in lint. The `prose`
step reads every text file git lists and reports each em-dash; it skips binary files, symlinks,
lockfiles, `dist`, `build`, `coverage`, and the linked skill directories. In `.md` and `.mdx`
files it also reports chat residue, placeholders, and the other mechanical prose tells. Write a
data literal that must render the character as the escape `"\u2014"` or `&mdash;`. `exclude`
takes a whole content tree, such as `changes/**`, out of both the step and `no-prose-comments`,
and `comments: false` leaves `no-prose-comments` off.

`Starship.context()` checks that `AGENTS.md` (150 lines), `CONTEXT-MAP.md` (100 lines), and
`GLOSSARY.md` exist, that every `domain` and stateful `vendor` has a `CONTEXT.md` (300 lines) and
a map row, and that relative links in those files, `README.md`, and `docs/**/*.md` resolve. Raise
a cap with `agentsMaxLines`, `contextMapMaxLines`, or `domainContextMaxLines` while you trim, then
lower it again.

## 8. Dead code

`Starship.deadCode()` turns on the `deadcode` step: `starship/dead-file` for a workspace source
file no entry reaches, and `starship/unused-export` for an export no reached module imports.
Entries are package `exports`, `main`, `module`, `types`, `browser`, `bin`, and `imports`
targets, the files root and workspace `scripts` name, `scripts/*`, `*.config.*` files and
`alchemy.run.ts`, TanStack Start and Router files, tests, `.d.ts` files, and files a tool loads by
path. Stage it:

1. `Starship.deadCode({ exports: false })` reports dead files only.
2. Delete each dead file, or add the path a tool loads to `entry`; `ignore` skips templates and
   fixtures.
3. Drop `exports: false` and remove each unused export. Most fixes are `[safe]`: drop the `export`
   keyword when the file still uses the name.

`types: false` leaves type-only exports out, and `packageExports: "internal"` also reports the
exports of package entry files that no workspace imports.

## 9. Budgets: fileSize and thinShell

`Starship.fileSize({ budgets })` caps lines of code per file and `Starship.thinShell({ budgets })`
caps branch points per function in I/O shells outside the `src/repo/` and `src/http/` adapters,
which `starship/adapter-branches` already caps. Start each budget just above today's largest file
or function, then lower it as you split. The last budget whose paths match a file wins, so list
the general budget first and the exceptions after it.

## 10. Effect

Add `Starship.effect()` to `packs` once business code uses Effect services; `starship lint` loads
the Effect plugin automatically. Name the packages that run Effects or own the runtime in `hosts`,
and extend `@stacbuild/starship/effect/tsconfig.json`. A repository without Effect skips this step.

## 11. Oracles

Add `Starship.oracle()` to `packs` (`starship lint` loads the oracle plugin automatically), then
follow the `oracles-setup` skill for one package. `starship oracle --allow-gaps` explores; only a
run with no gaps closes the work.

The pack also turns on two rules that reach past oracle files:

- `oracle/require-oracle-tests`: every test file names its kind (`*.oracle.test.*`,
  `*.contract.test.*`, or `*.e2e.test.*`), contract tests sit at the boundary (under `src/repo/`
  and `src/http/` in `domain` and `vendor` packages), and shared fixtures move into
  `*.testkit.*` files. Rename what you can in the same PR, and record a sunset whose `waiveLint`
  lists `oracle/require-oracle-tests` for the files still waiting.
- Kind-derived strict ownership: every `shared`, `domain`, and `vendor` package fails
  `starship oracle` on code no oracle owns, apart from the adapter files that pass the I/O walls.
  Record a sunset whose `waiveOwnership` lists each package or path that has no oracles yet, and
  shrink it as oracles land.

Then tighten in this order:

1. `strict` rules for the `platform`, `app`, and `tooling` packages whose code every oracle must
   own.
2. `lock: {}` and a first `starship oracle lock`, with the laws approved by a human.
3. `maxStatementChars` and `banFakeAttribution`, which keep new laws short and honest.
4. `Starship.e2e({ workspaces })` once an E2E workspace exists, first with `coverage: false`, then
   with the API and route targets it must reach.

## 12. The remaining packs and core

- `Starship.database({ package })` when one `platform` package owns the database and each
  `domain` or stateful `vendor` owns a `db` slice.
- `Starship.ambientEnv()` to keep `process.env` reads in the workspaces `allow` selects.
- `Starship.rules([...])` for the repository's own deny rules.

Once every rung is on, you may replace the seven pyramid packs with `Starship.core()`. It turns on
every rung at its defaults, including rungs a later Starship version adds, and an explicit
pyramid pack beside it replaces only that rung's defaults. The
[config reference](../reference/config.md) lists every option.
