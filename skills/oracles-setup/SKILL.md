---
name: oracles-setup
description: Set up or upgrade oracle testing with @stacbuild/starship/oracle in a Starship repository. Declare the package, wire its Oxlint rules, copy the oracle skills, add the agent instructions, and run the first oracle through `starship oracle`. Use when a repository or package adopts oracles, when the developer wants to keep the work of a first oracle session (a commit or a pull request), or when @stacbuild/starship/oracle is upgraded. Its "Add the package" and "Where oracle files go" sections also cover the minimal setup a first session needs.
---

# Set up a repository for oracles

You are setting up oracle testing in a Starship repository. `@stacbuild/starship/oracle`
wraps `@tanstack/oracles`: it re-exports the oracle runtime and fast-check (as
`fc`), runs the gap check as `starship oracle`, and ships the Oxlint rules
that keep oracle files honest. Do the steps in order. Ask the developer before
each step that writes outside the repository. When no developer is available,
choose the default this skill gives, record each choice in your report, and
continue. That default never covers `oracles.lock`: write the laws, finish the
setup, and stop once at the end for a person to approve them (step 7).

This skill has two uses. A first session (`oracles-explore`) uses only "Add
the package" and "Where oracle files go", for the minimal setup an oracle
needs to run, and step 7's command once its oracle passes. Finishing the setup
uses all of it, usually after a first session, when the developer wants to
keep the work. If there is no oracle yet, build one in step 6.

Setup ends when one oracle passes on production and `starship oracle` leaves no
gap open in that oracle's own contract, unless the developer decides
otherwise. A stated limit does not close a gap. Setup does not end when the
package is installed.

## 1. Read the repository

Find out, and tell the developer:

- The workspace layout, and which package to start in. Read its entry in
  the root `starship.config.ts`: `kind` decides which lint rules apply
  (step 3).
- Where production source lives (for example `src/`).
- The package's ordinary test command. Bun's test runner, like most runners,
  matches `*.test.ts`, so it also matches oracle and E2E files (step 3).
- Which test files exist and what each one proves. With `Starship.oracle()`,
  every test file names its kind (step 3), so a first session usually renames
  some.
- The Bun version on the machine and in CI. `starship oracle` needs Bun 1.5.0
  or later. If CI runs an older Bun, report it, and do not change CI without
  the developer.
- The repository's TypeScript version. Do not change it.
- Which coding agents the developer works with. Look for `.agents/skills/`,
  `.claude/skills/`, `AGENTS.md`, and `CLAUDE.md`.

## 2. Add the package

Declare `@stacbuild/starship` as an exact-pinned dev dependency of the package
that holds the oracle files, the way the repository declares Starship
elsewhere (for example `bun add --dev --exact @stacbuild/starship`). Oracle
files import its `@stacbuild/starship/oracle` subpath.

Add nothing else for oracles. Starship holds its own copy of
`@tanstack/oracles` and runs the oracles on Bun. A repository that set up
oracles before Starship 0.5.0 also declares `@tanstack/oracles`, `vitest`,
`fast-check`, and `esbuild` for them: remove each one that nothing else in the
repository uses.

- Never import `@tanstack/oracles`, `fast-check`, or `@fast-check/vitest`
  directly, and never add `@fast-check/vitest`. `@stacbuild/starship/oracle`
  re-exports what oracle files need. Lint reports a direct import of any of
  them in every file outside `@stacbuild/starship/oracle`
  (`oracle/no-direct-tanstack`).
- Never import `vitest`, `@vitest/*`, or `@effect/vitest`. Contract tests run
  on `bun:test` and `@stacbuild/starship/testing`. With `Starship.testing()`,
  lint reports an import of any of them, `vitest/config` and type imports
  included, in every file (`starship/no-vitest`).
- Never install `eslint` or `@tanstack/eslint-plugin-oracles`. Starship lints
  oracle files with Oxlint (step 3).
- Never add, upgrade, or downgrade the repository's `typescript`. The gap
  check reads sources with its own TypeScript.

To upgrade, bump `@stacbuild/starship`, install, read the changed skills, and
run step 7 again.

## 3. Configure

**Where oracle files go.** Put each oracle file beside the code it owns, named
`<name>.oracle.test.ts` (or `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`,
`.cjs`). The kind is the segment right before `.test.`, so
`src/parse.oracle.test.ts` is an oracle file and `src/parse.oracle.property.test.ts`
is a generic test that lint rejects. `starship oracle` finds oracle files by
that name, and the gap check finds the oracle in each file by its
`oracleProperty` call. A model, history grammar, driver, or fixture that
several oracle files share goes in a `<name>.testkit.ts` file, which no runner
discovers and the gap check never mutates. Named `*.oracle.test.*`, a support
module fails the run as an oracle file without a law; named `*.test.*`, it
fails lint as a generic test. Import everything from
`@stacbuild/starship/oracle`:

```ts
import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
```

A module that runs in a browser or a native app and only registers routes
imports `@stacbuild/starship/oracle/route`, which loads no Node built-ins.

**No config file.** `starship oracle` finds the oracle files of a package
itself, never those of a nested package. The first run in a repository builds
the program that runs them, the Bun engine, in 3 to 20 s. A package that
passed is not judged again until something that its result depends on changes.
All worktrees of a machine share both in `~/.cache/starship/`.
CI and local machines share them through a remote cache with Turborepo's API,
such as Depot Cache: `starship oracle` uses it when `TURBO_API`, `TURBO_TOKEN`,
and `TURBO_TEAM` are set. Without one, add Starship's `oracle-cache` step to
CI. The guide `docs/guides/cache-oracles.md` in the installed
`@stacbuild/starship` package sets up each.

**Keep oracle files out of the ordinary test run.** Only the gap check tells
whether an oracle is done, and it runs every oracle file itself; E2E files run
under the host's E2E runner. Exclude both globs from the package's ordinary test
command, so it runs contract tests only, and check the file list that command
prints:

```sh
bun test --path-ignore-patterns='**/*.oracle.test.*' --path-ignore-patterns='**/*.e2e.test.*'
```

`ORACLE_FILES_GLOB` and `E2E_FILES_GLOB` from
`@stacbuild/starship/lint/test-files` hold the case-insensitive forms, for a
test command written in TypeScript.

**Framework settings.** The defaults use the `ORACLE` environment prefix and
accept every property id. Call `configureOracles` only to change that, in a
`*.testkit.ts` file that every oracle file imports first. With another prefix, pass it to the lint rules and the gap check too:
`Starship.oxlint({ rules: { "oracle/replayable-seed": ["error", { envPrefix: "APP" }] } })` in
`starship.config.ts`, and `starship oracle --env-prefix APP`.

**Lint.** Add `Starship.oracle()` to the packs in `starship.config.ts`.
`starship lint` automatically loads the oracle Oxlint plugin and configures
the `oracle/*` rules whenever `Starship.oracle()` is declared:

```ts
import { Starship } from "@stacbuild/starship";

export default Starship.define({
  workspaces: { /* ... */ },
  packs: [Starship.core(), Starship.oracle()],
});
```

The oracle rules also set `no-unused-expressions` to allow short circuits, so
the probe statement `probing && globalThis.__oracleProbe?.(...)` lints clean.
A test harness that wraps a runner's `it` or `test` registers tests too.
Starship knows its own, `@stacbuild/starship/testing`, and `@effect/vitest`.
Name the repository's own harness packages with
`Starship.oracle({ testHarnesses: ["@your/testing"] })`, and
`oracle/no-unit-test` and `oracle/require-oracle-tests` follow them.

**Strict ownership.** A strict package fails `starship oracle` on code no
oracle owns, as `--strict-ownership` does for every package it checks. The
workspace kind decides which packages are strict:

| Kind | Strict | Left out of ownership |
| :--- | :--- | :--- |
| `shared` | always | `src/schemas/**` with `shared: { schemas: true }` |
| `domain`, `vendor` | always | each production file under `src/repo/**` or `src/http/**` that passes Lock B1 and Lock B2, each `*.page-script.{ts,mts,cts}` file under `src/http/**`, in a `domain`, `src/reads/**` with `domain: { reads: true }`, and in a `vendor`, `src/parsers/**` with `vendor: { parsers: true }` and `src/drivers/**` with `vendor: { drivers: true }` |
| `platform`, `tooling` | when a `strict` rule selects it | the `exclude` paths of every rule that selects it |

Lock B1 (`starship/adapter-io`) requires an adapter to reach its I/O: a file
under `src/repo/**` imports the database set, and one under `src/http/**` the
HTTP set, another `vendor` workspace, or `fetch`. Lock B2 (`starship/adapter-branches`) caps it at 6
branch points per function and 12 per file. `starship oracle` evaluates both
on every run, so a pure file parked in an adapter directory, or an adapter
that grew decisions, becomes owned and fails the run until an oracle owns it.
Starship still mutates every excluded file. A surviving mutant there fails the
run when an `owns` entry names its code or when it is an authored mutant. When
an owned function only calls the excluded code, a mutant that no law kills
counts as unowned in an excluded file and does not fail the run.

A `platform` or `tooling` package that holds an `*.oracle.test.*` file needs a
`strict` rule, or a sunset whose `waiveOwnership` covers the package:
`starship check` fails without either (`starship/unstrict-oracles`).

A `strict` rule selects `platform` or `tooling` packages by `kind`,
by `packages`, or by both, and names at least one. Its `exclude` lists
package-relative paths, each a file, a directory, or a glob. A rule that
selects a `shared`, `domain`, or `vendor` package fails `Starship.define`:
those kinds are strict already and take no `exclude`. So does a rule that
selects a `service` or `ui` package: those hold no oracle tests, so move the
pure logic into a package that does.

```ts
Starship.oracle({
  testHarnesses: ["@your/testing"],
  strict: [{ packages: ["@your/crypto"], exclude: ["src/kms.ts"] }],
}),
```

Exclude only thin I/O adapters: files that build a query or request, decode
the result, and return it. Every business decision (a limit, a state
transition, a price, a permission) stays in a pure module an oracle owns,
because the gap check does not fail on excluded code that an oracle only
calls. Widen `exclude` only when a new adapter file appears, never to make a
run pass; `oracles-review` reports either change as a quiet exclusion.

A `shared`, `domain`, or `vendor` package that oracles do not own yet, such
as a vendor client with no oracles, stages its exclusion in `sunsets.yaml`
(the `sunsets` skill): an entry whose `waiveOwnership` lists the paths still
unowned, with a trigger and an owner. `starship oracle` leaves those paths out
while the entry exists. Ask the developer before adding one, and shrink its
paths as oracles take the code over.

**Law lock.** `Starship.oracle()` turns on the lock. `starship check` compares every law (its `id`, package,
`feature`, `statement`, and `limits`) with `oracles.lock` (or `lock.file`) and fails
with a word diff while they differ. `lock.exclude` takes package-name globs
whose laws stay out of the lock. Do not write the lock now: step 7 writes it
once a person approves the first oracle's laws. Ask the developer
before you protect the lock file with a `CODEOWNERS` entry.

**Law features.** `Starship.oracle({ features: true })` is opt-in. It turns on
`oracle/law-feature`, so a person reviews `oracles.lock` one feature at a time.
Ask the developer before you turn it on in a repository with adopted laws: law
ids and file names change, and the lock diff shows each one.

1. List the features in the `GLOSSARY.md` of each package that holds laws, each
   with a one-sentence summary:

   ```md
   ## Features

   ### Bio verification

   A member proves that they own a social account by adding a code to its bio.
   ```

2. When a package holds laws for the features of another one, such as a `shared`
   contract package, name that package instead of listing features twice:
   `"@your/social-ids": { kind: "shared", featuresFrom: "@your/accounts" }`.
3. Name the feature's slug in each law (`oracles-design` step 1).

The rules. With `Starship.oracle()` and the plugin, all of these are errors,
except `oracle/law-feature`, which needs `features: true`. Leave `lock`, `maxStatementChars`, and `banFakeAttribution` unset: `false` turns
one off, and only the developer decides that.

| Rule | Applies to | Rejects |
| :--- | :--- | :--- |
| `oracle/no-direct-tanstack` | every file outside `@stacbuild/starship/oracle` | imports of `@tanstack/oracles`, `fast-check`, or `@fast-check/vitest` and their subpaths (static, dynamic, type, `import x = require`, or `require` through `module` or `globalThis`) |
| `oracle/no-unit-test` | oracle files | `it` and `test` registrations from a test runner, a test harness, or the global scope, through aliases, namespaces, and local consts; only `oracleProperty` registers tests (`it.todo` and `describe` are allowed) |
| `oracle/oracle-property-only` | oracle files | raw campaigns (`fc.assert`, `fc.check`, `.prop`), through destructuring, aliases, and `call`, `apply`, or `bind`, and the retired `createOracleReach` and `runOracleCampaign` |
| `oracle/pure-model` | oracle files | `Date.now`, `Date()`, `new Date()`, `Math.random`, `performance.now`, `crypto.randomUUID`, `crypto.getRandomValues`, the random functions of `node:crypto`, `process.hrtime`, `process.uptime`, and timers inside `model`, `check`, `reached`, and `predict`, directly, through `globalThis` or an alias, or through a helper in the same file |
| `oracle/replayable-seed` | oracle files | ambient seeds, hardcoded seeds passed to `fc.sample`, `fc.statistics`, `fc.assert`, or `fc.check`, `fc.configureGlobal`, and reads or writes of the replay variables (`ORACLE_SEED`, `ORACLE_PATH`, `ORACLE_PROPERTY`, and the rest), destructured or through `globalThis.process` |
| `oracle/probe-form` | production source | any `__oracleProbe` use other than the form the gap check strips (`oracles-design` step 5) |
| `oracle/require-oracle-tests` | every source file | a test file that names no kind or sits where its workspace kind forbids it, a testkit that registers a test, and test code in a production file outside `tooling` and the test harnesses (see **Test kinds**) |
| `oracle/law-concise` | oracle files | a `law.statement` longer than 1600 characters, or than `maxStatementChars` |
| `oracle/no-fake-attribution` | oracle files | a person's approval stamp in `law.authority`, such as `Decision by <name> (GitHub <login>)` |
| `oracle/no-readme-authority` | oracle files | a `law.authority` that points at a `README.md` of the repository; a URL and a path under `node_modules` pass |
| `oracle/law-feature` | oracle files, with `features: true` | a `law.feature` that is missing or names no feature of the package, an `id` other than `<feature>.<slug>`, a file name other than `<feature>[.<part>].oracle.test.ts`, a file with laws of two features, and a listed feature without a law |
| `oracle/law-readability` | oracle files | a `law.statement` sentence or bullet over 20 words, or one with a semicolon, a "For every" preamble, a passive verb that hides who acts (`is approved`, never `is expired` or `cannot be read`), a code formula, or an internal camelCase name outside `allowTerms` |
| `oracle/no-declaration-only-law` | oracle files | a law whose owned code holds no function, no regular expression, no schema check or filter, and no `HttpApiSchema` annotation, and an `owns` entry of that sort beside real logic. Constants that combine constants of other files, and an Effect `Config` without a function, are declarations too |
| `oracle/no-redundant-callee-law` | oracle files | a law whose `owns` entries are all functions that another law of the package already reaches through the code it owns, across relative imports, or whole files that exactly one other law reaches and `package.json` does not export |
| `oracle/no-sibling-law-sprawl` | oracle files | laws of one file that share an `owns` list and a driver, when there are more than 3 or the two shortest statements total at most 1550 characters; a law whose owned code other laws of the package already own, when it sits in at most 200 non-blank lines and the two statements total at most 1550 characters; two laws that own code of one same file only, when it has at most 200 non-blank lines and the two statements total at most 1550 characters; laws that each own only the same `src/file.ts#symbol`, when there are more than 3; and laws whose owned files total at most 70 non-blank lines each, from the third on (in a `shared` package, only laws that name the same feature). Laws of different features are never compared |

**Test kinds.** `oracle/require-oracle-tests` is an error whenever
`Starship.oracle()` is in `packs`. Starship passes it the workspace table from
`starship.config.ts` (each workspace's kind and `ui.serverPaths`), the
`Starship.e2e` workspaces, `testHarnesses`, and `checkUiBrowserPureModules` of
`Starship.thinShell`, so it takes no options. Every
test file names its kind in the segment before `.test.<ext>`:

| File | Proves | Run by |
| :--- | :--- | :--- |
| `<name>.oracle.test.ts` | laws over pure behavior | `starship oracle` |
| `<name>.contract.test.ts` | our code against a real boundary (Postgres, HTTP, files, a process), or the presentation code in the browser files of a `ui` | the ordinary test command |
| `<name>.e2e.test.ts` | a running stack, driven from outside | the host's E2E runner |
| `<name>.testkit.ts` | nothing: shared fixtures, models, drivers, fakes | nothing |

Any other test name (`foo.test.ts`, `foo.spec.ts`, `foo_test.ts`) fails.
Each kind then has its places:

| Workspace | oracle | contract | e2e |
| :--- | :--- | :--- | :--- |
| `shared` | anywhere | never, except under a turned-on `src/schemas/**` | never |
| `domain`, `vendor` | anywhere | only under `src/repo/**` and `src/http/**`, and under a turned-on `src/reads/**` of a `domain`, or `src/parsers/**` or `src/drivers/**` of a `vendor` | never |
| `service` | never | anywhere | never |
| `ui` | never | anywhere; only under `ui.serverPaths` with `checkUiBrowserPureModules: true` | never |
| `platform`, `tooling` | anywhere | anywhere | never |
| an E2E workspace `Starship.e2e` lists | never | never | anywhere |

The rule also reads every source file, not only test file names. A testkit
that registers a test fails. A production file outside `tooling` and the
`testHarnesses` packages fails when it value-imports a test runner (`bun:test`,
`vitest`, `node:test`, `@jest/globals`, `@fast-check/vitest`) or registers a
`test`, `it`, or `describe`; a helper that imports only types, or registers
nothing, passes. Two lint rules run beside it: `starship/no-test-imports`
fails a production file outside `tooling` that imports a test file or a
testkit, and `starship/contract-boundary` fails a contract test in a `service`,
`ui`, `domain`, `vendor`, or `shared` workspace that reaches no real boundary,
directly or through one testkit it imports; `platform` and `tooling` are
exempt. Outside `ui.serverPaths`, a `ui` contract test needs no boundary unless
`checkUiBrowserPureModules` is `true`: it imports a browser production file of
its own workspace, loads no file under `ui.serverPaths`, and reaches no
database. `@stacbuild/starship/testing/postgres` counts as a boundary. Name a
repository's own boundary harness, such as another Postgres test package, in
`Starship.oracle({ contractBoundaries: ["@your/testing/postgres"] })`.

`starship/oracle-purity` fails an oracle whose imports reach a database engine,
client, or driver, or a `contractBoundaries` module, at any depth, and
`starship oracle` refuses the same calls with exit code 2. A package whose
product is a client-side SQLite store may use SQLite in its oracles when the
owner lists it in `Starship.oracle({ allowEmbeddedSqlite: ["@your/device"] })`.
Never list a package to make a run pass.

When you classify an existing test: a test that checks a real boundary is a
contract test, and moves under the workspace's contract paths; a test of pure
behavior becomes laws in an oracle file (`oracles-design`), after the logic
leaves a `service` or `ui` workspace; a test of the formatting, copy, or visual
tokens in a `ui` becomes a contract test beside that code; a fixture module
becomes a testkit. A suite that cannot move in one PR stays where it is under
a `sunsets.yaml` entry whose `waiveLint` lists `oracle/require-oracle-tests`
and the exact path of each file still waiting, never a directory or a glob
(`starship/broad-oracle-test-waiver`), with a trigger and an owner (the `sunsets`
skill). Ask the developer before adding that entry, and shrink its paths as
files move.

Check that the rules are live: add `fc.assert(fc.property(fc.nat(), () =>
true));` to an oracle file, run `starship lint <that file>`, see
`oracle(oracle-property-only)`, and remove the line. Never disable a rule.
`starship lint` ignores inline disable comments.

**Typecheck.** Bun strips types without checking them, so a passing gap
check does not prove that an oracle file typechecks. Keep oracle files inside
the package's `tsconfig.json`, and run `starship typecheck` after each edit:
it covers Effect diagnostics too. Do not hide an error with `@ts-ignore` or
`@ts-expect-error`.

## 4. Write the agent instructions

Add this block to the repository's `AGENTS.md` (or `CLAUDE.md`), under its
testing section, within the file's line cap. On an upgrade, replace the block
and keep the rest of the file.

```md
## Oracles

Oracle files (`*.oracle.test.ts`) state the code's laws and check production
against an independent model with `@stacbuild/starship/oracle`; the models,
histories, and drivers they share live in `*.testkit.ts` files. The laws
belong to the maintainers, who approve them once, at `oracles.lock`. The owned
production code is yours to improve; every oracle passing is the review. Work
oracle first: probe the real code, write the laws you propose with their
authority, make the oracle fail on a bug before fixing production, and never
weaken or quarantine an oracle. Run oracles through `starship oracle`, not
`bun test` alone; green is not done until it reports no gaps, and there
are no equivalent mutants.

`oracles.lock` is the single human gate. Do not stop mid-feature for law
approval: finish the feature, the oracles, the tests, and the build, and leave
only `oracles.lock` untouched. Then stop once: print `bunx starship laws --diff`
verbatim, with concrete input and output examples for each subtle or lossy
rule, and ask for approval. Once the user approves, run
`bunx starship oracle lock` yourself. Never edit `oracles.lock`, and never lock
without that approval. Skills: `oracles-design` (before changing an oracle or
the code it owns), `oracles-explore` (an interactive session the user asks
for), `oracles-review`, and `oracles-evaluate-review`.
```

## 5. Make the skills findable

`starship init` copies all ten Starship skills, the five oracle skills
included, into `.agents/skills/<name>`, and links `.claude/skills/<name>` to
each copy. Commit both directories, so an agent finds the skills in a fresh
checkout before anyone installs. Check that `oracles-explore`,
`oracles-design`, `oracles-review`, `oracles-evaluate-review`, and
`oracles-setup` are there. If they are not, or `starship check` reports
`starship/skill-copies`, run `starship init`: it writes missing skills, updates
copies of another Starship version, and replaces symlinks into `node_modules`.
It never replaces a skill of the same name that Starship did not write; tell the
developer about each `(not a Starship skill ...)` line. Never edit a copy: put
the repository's own rules in its `AGENTS.md` or in a skill with another name.
For an agent that reads another skills directory, link the same copies there.
Check that git does not ignore the skills directories
(`git check-ignore .agents/skills .claude/skills`).

## 6. Build the first oracle

Usually the oracle exists from the first session. Keep it, and continue with
its gap check. If there is none, load `oracles-design`, and follow it from its
first step. When the developer wants to choose the spot and the laws with you,
load `oracles-explore` instead.

If the first oracle fails on unchanged production under an adopted law, it
found a defect. The red run is the finding: report it with its replay line,
and tell the developer. Never weaken the oracle to make it pass. Follow
`oracles-design` step 7's defect path for the fix, then run step 7 again.

Put the oracle's `owns` list on its `oracleProperty` call. An entry is a file
(`src/index.ts`) or one function in it (`src/index.ts#parse`, or
`src/x.ts#Class.method`), which owns that function and its static call tree,
including the module-level data it reads. An unnamed default export is
`src/index.ts#default`. For a first oracle, own only the function it covers.
`starship oracle` mutates every production file under `src/` and every file
the `owns` entries name, so a helper in another file that the owned function
calls is mutated and judged too; it never mutates a test file or a testkit. A
function no oracle owns is reported as unowned: a warning by default, and a
failure under `--strict-ownership` or in a strict package (step 3). A
module-level `Schema.*` or `effect/http-api` contract definition (`HttpApi`,
`HttpApiEndpoint`, `HttpApiGroup`, `HttpApiMiddleware`, `HttpApiSchema`,
`HttpApiSecurity`), a tagged error class carrying only
`override readonly [ErrorReporter.ignore] = <boolean>`, an abstract port
with an empty body and no `make`,
`class X extends Context.Service<X, Shape>()(id) {}`, and static `Layer`
wiring (`Layer.mergeAll`, `Layer.merge`, `Layer.provide`, or
`Layer.provideMerge` over named Layers) hold no logic, so none counts as
unowned.

In an oracle file, only `oracleProperty` registers tests. A plain test there
is not a kill, and lint rejects it. The driver records production errors as
observations: a mutant that crashes production is not a kill until the check
rejects the recorded error.

## 7. Run the gap check

`starship oracle` runs every oracle file of a package through the gap check of
`@tanstack/oracles`, then judges the run. It is also how you run the oracles:
`bun test <file>` checks an oracle's laws and not the mutants, so use it only
to replay a failure.

```sh
starship oracle                 # the package that holds the working directory
starship oracle packages/model  # a package by directory, or by package name
bun run starship oracle         # from the workspace root: every package with oracle files
```

It streams the gap check's lines (each starts with `oracle-gaps: <kind>`):
one `baseline pass` or `baseline fail` line per oracle file, with the failing
law, its counterexample, and a replay line, then a decisive `baseline all <n>
oracle files pass` or `baseline <k> of <n> oracle files failed (provisional)`,
then one `gap` line per mutant no law noticed, and one `done` line. Then it
prints its own verdict per package, with each failure classed as `law`,
`calibration`, `reach`, or `load`, and each gap.

A mutant of an Effect schema is a schema that is slightly wrong: a check, a
wrapper, or the last member is gone, a limit moved by one, or a pattern lost its
`^` or `$`. A gap on one needs a history with a value that the two schemas judge
differently, such as `12a4` or `12345` for `/^\d{4}$/`, with every other field
valid. A mutant that survives but does not pass the package's type check is no
gap: the verdict counts it as `15 rejected by TypeScript`, and `--json` as
`typeErrors`.

It exits:

- **0** when every oracle file loads and runs at least one law, every law
  passes, every calibration fails its wrong answer, every declared state is
  entered, and no gap is left; also when the package has no oracle files.
- **1** when any of those fails (an oracle file that does not load, one whose
  every test is skipped, and one oracle-gaps reads as an ordinary test file all
  fail), or any gap is left, or, under
  `--strict-ownership` or in a strict package, any mutant is unowned outside
  the package's exclusions. `--allow-gaps` reports gaps
  without failing, for exploration only. Never use it to call work done.
- **2** when the run is refused, such as an oracle that opens a network
  connection or an `--only` list that matches no mutant. Do what the printed `fix:` line says.
- **3** on an internal error of the gap check: report it with
  `<out>/error.log`, and do not change the oracle to get around it.
- **130** or **143** when stopped.

Options:

- `--seed <n>`: the campaign seed (1 by default), so the baseline and every
  mutant run the same histories, and every kill is reproducible.
- `--baseline-seeds <n>`: how many seeds each oracle file must pass on without a
  mutant (5 by default: `--seed` and 4 more made from it, the same in every
  run; 1 by default with `--only`). `--baseline-seeds 1` checks only `--seed`.
  Mutants run on `--seed` alone.
- `--only <id,id>`: only these mutants (the `<id>` of a `gap` line). A partial
  run: finish with a full run before calling gaps closed.
- `--authored <dir>`: authored mutants, as the
  [mutant gap search](#reference-docs) card describes.
- `--exhaustive`: judge every mutant by whole runs, a check of the Bun engine
  itself. Use it when you doubt a verdict; it takes 10 to 20 times as long.
- `--no-cache`: judge every package, also one that did not change since it
  last passed. Use it when an oracle depends on something Starship cannot see,
  such as today's date.
- `--timings`: also print the time of each phase and oracle file, and the
  slowest mutants and tests. Use it with `--no-cache` on one package to find an
  expensive generator, fixture, or driver.
- `--strict-ownership`: also fail on any mutant in a function no oracle owns,
  in a partly owned file or in a file no oracle owns at all, in every package
  checked. Strict packages (step 3) get this without the flag.
- `--json`: one JSON report on stdout instead of the stream, with each
  package's `replays` lines.
- `--test-timeout <ms>`: the time limit of each test, for the baseline and
  every mutant (65000 by default).
- `--env-prefix <name>`: the replay variables' prefix, when
  `configureOracles` changes it.
- `--source <a,b>`, `--contexts <n>`, `--out <dir>`: the files to mutate (by
  default every production file under `src/` and every file the `owns` entries
  name), the number of worker threads, and the report directory.

Each `replay:`, `Replay:`, and `Rerun:` line is a `bun test` command that runs
the one failing test from its package directory. Paste it into a shell as
printed.

**Act on results as they arrive.** A run can take minutes. Start it in the
background with its output in a log at a path of its own, record its process
ID, and read the new lines every few seconds:

```sh
LOG=$(mktemp "${TMPDIR:-/tmp}/starship-oracle.XXXXXX")
starship oracle packages/model > "$LOG" 2>&1 &
PID=$!
grep -n '^oracle-gaps: \(baseline\|blocked\|gap\|busy\|done\)' "$LOG"
```

Act on a `baseline fail` or `blocked` line first: the mutants that oracle owns
cannot be judged until it passes. Stop a run only by the process ID you
recorded, never by name: other agents may run gap checks on the same machine.

Each gap comes with one instruction. Follow it, and follow `oracles-design`
step 8 for what a gap means. There are no equivalent mutants and no exits. If
a gap looks like a bug in the gap check itself (the same change applied by
hand makes the oracle fail, or the report shows the change never ran), show
the developer the evidence, record it with the `log-papercut` skill, and go
on. Do not rewrite production or the oracle to make it go away.

**Lock the laws last.** Once the oracle passes with no gap and everything else
is green, `starship check --keep-going` fails only on the `lock` step (without
the flag, that failure skips the oracles). Follow the lock gate in
`oracles-design` step 10: print `bunx starship laws --diff` verbatim, or show
the page of `bunx starship laws --diff --html --out <file>`, with concrete
examples, and ask for approval. Once a person approves, run
`bunx starship oracle lock` yourself from the repository root, and commit
`oracles.lock` with the oracle file.

## 8. Report

Tell the developer:

- the `@stacbuild/starship` version and where configuration changed
- which skills `starship init` copied or updated
- the first oracle's law and its result, and whether the developer approved
  it into `oracles.lock`
- the gap check's totals, and every gap left, grouped as: open because its
  inputs lie outside the law's stated limits (recommend widening the grammar
  and the law; the developer decides, and these are not closed); allowed
  alternatives (`oracles-design` step 8); gap-check limitations; and every
  other gap with its instruction
- any defect the oracle found, with its witness

Do not call setup done while a gap is open in the oracle's own contract,
unless the developer decides otherwise.

## Reference docs

`@tanstack/oracles` ships its reference docs (glossary, checklist, guide,
model styles, and instrument cards). `starship oracle --docs` prints their
directory in this install.
