---
name: oracles-setup
description: Set up or upgrade oracle testing with @stacbuild/starship/oracle in a Starship repository. Declare the package, wire its Oxlint rules, link the oracle skills, add the agent instructions, and run the first oracle through `starship oracle`. Use when a repository or package adopts oracles, when the developer wants to keep the work of a first oracle session (a commit or a pull request), or when @stacbuild/starship/oracle is upgraded. Its "Add the package" and "Where oracle files go" sections also cover the minimal setup a first session needs.
---

# Set up a repository for oracles

You are setting up oracle testing in a Starship repository. `@stacbuild/starship/oracle`
wraps `@tanstack/oracles`: it re-exports the oracle runtime and fast-check (as
`fc`), runs the gap check as `starship oracle`, and ships the Oxlint rules
that keep oracle files honest. Do the steps in order. Ask the developer before
each step that writes outside the repository. When no developer is available,
choose the default this skill gives, record each choice in your report, and
continue. That default covers setup questions only. Potential laws have no
default: propose them, report them, and stop.

This skill has two uses. A first session (`oracles-explore`) uses only "Add
the package" and "Where oracle files go", for the minimal setup an oracle
needs to run, and step 7's command once its oracle passes. Finishing the setup
uses all of it, usually after a first session, when the developer wants to
keep the work. If there is no oracle yet, load `oracles-explore` first.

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
  matches `*.test.ts`, so it also matches oracle files (step 3).
- The Node version on the machine and in CI. The gap check runs on Node, and
  `starship oracle` needs Node 22.15 or later for its module resolution hook.
  If CI runs an older Node, report it, and do not change CI without the
  developer.
- The repository's TypeScript version. Do not change it.
- Which coding agents the developer works with. Look for `.agents/skills/`,
  `.claude/skills/`, `AGENTS.md`, and `CLAUDE.md`.

## 2. Add the package

Declare `@stacbuild/starship` as an exact-pinned dev dependency of the package
that holds the oracle files, the way the repository declares Starship
elsewhere (for example `bun add --dev --exact @stacbuild/starship`). Oracle
files import its `@stacbuild/starship/oracle` subpath.

`@stacbuild/starship` declares the oracle toolchain, `@tanstack/oracles`,
`vitest`, `fast-check`, and `esbuild`, as optional peer dependencies, so a
repository without oracles never installs it. Add the four as exact-pinned dev
dependencies beside every `@stacbuild/starship` declaration, in the versions
`peerDependencies` in `@stacbuild/starship`'s `package.json` allows:

```sh
bun add --dev --exact @tanstack/oracles@<version> vitest@<version> fast-check@<version> esbuild@<version>
```

Once `starship.config.ts` declares `Starship.oracle()` or a package holds an
oracle file, `starship oracle` exits 2 while one is missing and prints this
command with the versions Starship is tested with. Run the install, and tell
the developer the versions you installed.

Add nothing else for oracles:

- Never import `@tanstack/oracles`, `fast-check`, `vitest`, or
  `@fast-check/vitest` directly, and never add `@fast-check/vitest`.
  `@stacbuild/starship/oracle` re-exports what oracle files need, and
  `starship oracle` loads Vitest for each package, so a package that holds
  oracle files but does not declare Starship needs none of them. Lint reports
  a direct import of any of them, `vitest/config` included, in every file
  outside `@stacbuild/starship/oracle` (`oracle/no-direct-tanstack`).
- Never install `eslint` or `@tanstack/eslint-plugin-oracles`. Starship lints
  oracle files with Oxlint (step 3).
- Never add, upgrade, or downgrade the repository's `typescript`. The gap
  check reads sources with its own TypeScript.

To upgrade, bump `@stacbuild/starship`, install, read the changed skills, and
run step 7 again.

## 3. Configure

**Where oracle files go.** Put each oracle file beside the code it owns, named
`*.oracle.test.ts` (any `*.oracle*.test.{ts,tsx,js,jsx,mjs}` name works, for
example `src/parse.oracle.property.test.ts`). `starship oracle` finds oracle
files by that name, and the gap check finds the oracle in each file by its
`oracleProperty` call. Import everything from `@stacbuild/starship/oracle`:

```ts
import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
```

A module that runs in a browser or a native app and only registers routes
imports `@stacbuild/starship/oracle/route`, which loads no Node built-ins.

**No Vitest config.** `starship oracle` generates one at
`node_modules/.starship-oracle/vitest.config.mjs` in the package, from
`createOracleVitestConfig()` in `@stacbuild/starship/oracle/vitest`. It includes
exactly the oracle files `starship oracle` found in the package, never those
of a nested package. A run rewrites the file only when its content changes,
so an unchanged set of oracle files keeps the same config, and the gap
check's SQLite evidence cache (`evidence.sqlite` in its state directory under
the OS temporary directory) stays valid between cold runs. The CI guide
(`docs/guides/ci.md` in the installed `@stacbuild/starship` package) shows how
to keep that cache between CI runs. When the package needs a setup file (for
`configureOracles`, below), write a config file that exports
`createOracleVitestConfig({ setupFiles: [...] })` and pass it with
`--config <file>` (relative to the package). Its include must cover every
oracle file of the package: an oracle file the config leaves out fails the
run.

**Keep oracle files out of the ordinary test run.** An oracle file registers
its tests through Vitest, and only the gap check runs it. Exclude the oracle
glob from the package's ordinary test command, and check the file list that
command prints.

**Framework settings.** The defaults use the `ORACLE` environment prefix and
accept every property id. Call `configureOracles` only to change that, in a
Vitest setup file that runs before any oracle module loads. With another
prefix, pass it to the lint rules and the gap check too:
`extraRules: { "oracle/replayable-seed": ["error", { envPrefix: "APP" }] }` in
`toOxlintConfig`, and `starship oracle --env-prefix APP`.

**Lint.** Add `Starship.oracle()` to the packs in `starship.config.ts`, and
register the plugin in the repository's `oxlint.config.ts`, next to the other
Starship plugins; `toOxlintConfig` configures the `oracle/*` rules only when
the plugin is loaded:

```ts
import { createEffectJsPlugin } from "@stacbuild/starship/effect";
import { toOxlintConfig } from "@stacbuild/starship/lint";
import { createOracleJsPlugin } from "@stacbuild/starship/oracle/lint";
import config from "./starship.config.ts";

export default toOxlintConfig(config, {
  root: import.meta.dir,
  jsPlugins: [createEffectJsPlugin(), createOracleJsPlugin()],
});
```

The oracle rules also set `no-unused-expressions` to allow short circuits, so
the probe statement `probing && globalThis.__oracleProbe?.(...)` lints clean.
A test harness that wraps a runner's `it` or `test` (`@effect/vitest` by
default) registers tests too: name the repository's own harness packages with
`Starship.oracle({ testHarnesses: ["@your/testing"] })`, and
`oracle/no-unit-test` follows them. When you turn on
`oracle/require-oracle-tests`, pass the same list as its `harnesses` option.

**Strict ownership.** A `strict` rule makes `starship oracle` fail the
packages it selects on code no oracle owns, as `--strict-ownership` does for
every package it checks. A rule selects by `kind`, by `packages`, or by both,
and names at least one. Its `exclude` lists package-relative paths, each a
file, a directory, or a glob, whose unowned mutants do not fail the run.
Starship still mutates excluded files and judges every mutant an oracle
reaches there, so a gap in an excluded file still fails. A package that
several rules select gets the `exclude` paths of all of them.

```ts
Starship.oracle({
  testHarnesses: ["@your/testing"],
  strict: [
    { kind: ["domain", "vendor"], exclude: ["src/repo", "src/http/**"] },
    { packages: ["@your/model"] },
  ],
}),
```

Exclude only thin I/O adapters: files that build a query or request, decode
the result, and return it. Every business decision (a limit, a state
transition, a price, a permission) stays in a pure module an oracle owns, so
an excluded path never hides logic from the gap check. Widen `exclude` only
when a new adapter directory appears, never to make a run pass;
`oracles-review` reports either change as a quiet exclusion.

**Law lock.** Turn on the lock and the two law rules in the same pack:

```ts
Starship.oracle({
  testHarnesses: ["@your/testing"],
  lock: {},
  maxStatementChars: 750,
  banFakeAttribution: true,
}),
```

With `lock`, `starship check` compares every law (its `id`, package,
`statement`, and `limits`) with `oracles.lock` (or `lock.file`) and fails
with a word diff while they differ. `lock.exclude` takes package-name globs
whose laws stay out of the lock. Do not write the lock now: step 7 writes it
once the developer approves the first oracle's laws. Ask the developer
before you protect the lock file with a `CODEOWNERS` entry.

The rules. With `Starship.oracle()` and the plugin, the first six are errors;
the last three are opt-in:

| Rule | Applies to | Rejects |
| :--- | :--- | :--- |
| `oracle/no-direct-tanstack` | every file outside `@stacbuild/starship/oracle` | imports of `@tanstack/oracles`, `fast-check`, `@fast-check/vitest`, or `vitest` and their subpaths (static, dynamic, type, `import x = require`, or `require` through `module` or `globalThis`) |
| `oracle/no-unit-test` | oracle files | `it` and `test` registrations from a test runner, a test harness, or the global scope, through aliases, namespaces, and local consts; only `oracleProperty` registers tests (`it.todo` and `describe` are allowed) |
| `oracle/oracle-property-only` | oracle files | raw campaigns (`fc.assert`, `fc.check`, `.prop`), through destructuring, aliases, and `call`, `apply`, or `bind`, and the retired `createOracleReach` and `runOracleCampaign` |
| `oracle/pure-model` | oracle files | `Date.now`, `Date()`, `new Date()`, `Math.random`, `performance.now`, `crypto.randomUUID`, `crypto.getRandomValues`, the random functions of `node:crypto`, `process.hrtime`, `process.uptime`, and timers inside `model`, `check`, `reached`, and `predict`, directly, through `globalThis` or an alias, or through a helper in the same file |
| `oracle/replayable-seed` | oracle files | ambient seeds, hardcoded seeds passed to `fc.sample`, `fc.statistics`, `fc.assert`, or `fc.check`, `fc.configureGlobal`, and reads or writes of the replay variables (`ORACLE_SEED`, `ORACLE_PATH`, `ORACLE_PROPERTY`, and the rest), destructured or through `globalThis.process` |
| `oracle/probe-form` | production source | any `__oracleProbe` use other than the form the gap check strips (`oracles-design` step 5) |
| `oracle/require-oracle-tests` | every source file, opt-in | test files and test code outside the allowed files in workspaces of the configured kinds |
| `oracle/law-concise` | oracle files, opt-in through `maxStatementChars` | a `law.statement` longer than that many characters |
| `oracle/no-fake-attribution` | oracle files, opt-in through `banFakeAttribution: true` | a person's approval stamp in `law.authority`, such as `Decision by <name> (GitHub <login>)` |

`oracle/require-oracle-tests` is off in `ORACLE_RULES`. A repository that has
moved its behavior tests to oracles turns it on through `toOxlintConfig`'s
`extraRules` with `"oracle/require-oracle-tests": ["error", { frozen }]`;
`toOxlintConfig` adds the workspace table from `starship.config.ts`, so the
rule knows each file's kind. In the oracle-only kinds (default `domain`,
`shared`, and `vendor`), only `*.oracle.test.*` files may hold tests. In the
oracle-or-smoke kinds (default `platform` and `app`), `*.smoke.test.*` files
may too. Other kinds are exempt. The rule reads every source file, not only test file names: a
value import of a test runner (`bun:test`, `vitest`, `node:test`,
`@jest/globals`, `@fast-check/vitest`) or a `test`, `it`, or `describe`
registration in a plain module fails too. A helper that imports only types,
or helpers that register nothing, passes. `foo.oracle.smoke.test.ts` is a
smoke test, not an oracle file. `frozen` lists the legacy test files
(repository-relative paths) still waiting to be ported. Turning the rule on
is the developer's decision.

Check that the rules are live: add `fc.assert(fc.property(fc.nat(), () =>
true));` to an oracle file, run `starship lint <that file>`, see
`oracle(oracle-property-only)`, and remove the line. Never disable a rule.
`starship lint` ignores inline disable comments.

**Typecheck.** Vitest strips types without checking them, so a passing gap
check does not prove that an oracle file typechecks. Keep oracle files inside
the package's `tsconfig.json`, and run the package's typecheck and
`effect-tsgo` after each edit. Do not hide an error with `@ts-ignore` or
`@ts-expect-error`.

## 4. Write the agent instructions

Add this block to the repository's `AGENTS.md` (or `CLAUDE.md`), under its
testing section, within the file's line cap. On an upgrade, replace the block
and keep the rest of the file.

```md
## Oracles

Oracle files (`*.oracle.test.ts`) state the code's laws and check production
against an independent model with `@stacbuild/starship/oracle`. The laws belong to the
maintainers: propose a law, never adopt or change one without their approval.
The owned production code is yours to improve; every oracle passing is the
review. Work oracle first: probe the real code, propose laws with their
authority, make the oracle fail on a bug before fixing production, and never
weaken or quarantine an oracle. Run oracles only through `starship oracle`
(never Vitest alone); green is not done until it reports no gaps, and there
are no equivalent mutants. `oracles.lock` holds the approved laws: never edit
it or run `starship oracle lock` without explicit user approval, and show the
user the law diff `starship check` prints first. Skills: `oracles-explore`
(find where an oracle helps), `oracles-design` (before changing an oracle or
the code it owns), `oracles-review`, and `oracles-evaluate-review`.
```

## 5. Make the skills findable

`starship init` links all ten Starship skills, the five oracle skills
included, into `.agents/skills/<name>` and `.claude/skills/<name>`, so a link
always reads the installed version. Check that `oracles-explore`,
`oracles-design`, `oracles-review`, `oracles-evaluate-review`, and
`oracles-setup` are there. If they are not, run `starship init`: it skips
every file and link that exists and never replaces a real directory, so it
never overwrites a skill with the same name; tell the developer about each
`skipped` line. For an agent that reads another skills directory, link the
same skills there. Check that git does not ignore the skills directories
(`git check-ignore .agents/skills .claude/skills`).

## 6. Build the first oracle

Usually the oracle exists from the first session. Keep it, and continue with
its gap check. If there is none, build it from the potential laws the
developer approved: load `oracles-design`, and follow it from its first step.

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
calls is mutated and judged too. A function no oracle owns is reported as
unowned: a warning by default, and a failure under `--strict-ownership` or in
a package a `strict` rule selects. A module-level `Schema.*` definition and an
abstract port with an empty body and no `make`,
`class X extends Context.Service<X, Shape>()(id) {}`, hold no logic, so
neither counts as unowned.

In an oracle file, only `oracleProperty` registers tests. A plain test there
is not a kill, and lint rejects it. The driver records production errors as
observations: a mutant that crashes production is not a kill until the check
rejects the recorded error.

## 7. Run the gap check

`starship oracle` runs every oracle file of a package through the gap check of
`@tanstack/oracles`, then judges the run. It is also how you run the oracles:
never run Vitest on its own.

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
`calibration`, `reach`, or `load`, and each gap. A mutant of a declarative
Effect Schema binding (a module-level `Schema.*` definition with no function
in it) only fails the module's load, so oracle-gaps lists it as a
`setup-error` gap and Starship does not count it. The verdict prints how many
it set aside beside the gap count, such as `0 gap(s) (15 schema setup error(s)
filtered)`, and `--json` reports it as `schemaSetupErrors`.

It exits:

- **0** when every oracle file loads and runs at least one law, every law
  passes, every calibration fails its wrong answer, every declared state is
  entered, and no gap is left; also when the package has no oracle files.
- **1** when any of those fails (an oracle file that does not load, one whose
  every test is skipped, one oracle-gaps reads as an ordinary test file, and
  one a custom `--config` leaves out all fail), or any gap is left, or, under
  `--strict-ownership` or in a package a `strict` rule selects, any mutant is
  unowned outside the rule's `exclude`. `--allow-gaps` reports gaps
  without failing, for exploration only. Never use it to call work done.
- **2** when the run is refused, including an `--only` list that matches no
  mutant. Do what the printed `fix:` line says.
- **3** on an internal error of the gap check: report it with
  `<out>/error.log`, and do not change the oracle to get around it.
- **130** or **143** when stopped.

Options:

- `--seed <n>`: the campaign seed (1 by default), so the baseline and every
  mutant run the same histories, and every kill is reproducible.
- `--only <id,id>`: only these mutants (the `<id>` of a `gap` line). A partial
  run: finish with a full run before calling gaps closed.
- `--authored <dir>`: authored mutants, as the
  [mutant gap search](#reference-docs) card describes.
- `--daemon`: keep a warm per-package daemon while you iterate on gaps. CI and
  the final run stay cold, the default.
- `--stop-daemon`: stop the warm daemon of each package, then exit.
- `--strict-ownership`: also fail on any mutant in a function no oracle owns,
  in a partly owned file or in a file no oracle owns at all, in every package
  checked. A `Starship.oracle({ strict })` rule turns this on per package.
- `--json`: one JSON report on stdout instead of the stream, with each
  package's `replays` lines.
- `--test-timeout <ms>`: Vitest's per-test limit for the baseline and every
  mutant (65000 by default). A Vitest config's `testTimeout` does not apply:
  the gap check sets the limit.
- `--env-prefix <name>`: the replay variables' prefix, when
  `configureOracles` changes it.
- `--source <a,b>`, `--config <file>`, `--contexts <n>`, `--out <dir>`: the
  files to mutate (by default every production file under `src/` and every
  file the `owns` entries name), the Vitest config, the number of warm Vitest
  contexts, and the report directory.

Each `replay:` line runs the Vitest installed beside Starship, and each
`Replay:` and `Rerun:` line runs Starship's `oracle-replay`, with the run's
config from the package directory, so each works in a package that declares
no Vitest. Paste it into a shell as printed. `oracle-replay` exits 0 only when
the law the line names ran and passed, and says `never ran` when the line
selects nothing.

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

**Lock the laws.** Once the oracle passes, run `starship check`: with
`lock: {}` it fails and prints every new law. Show that diff to the
developer. Only after they approve it, run `starship oracle lock` from the
repository root, and commit `oracles.lock` with the oracle file.
`starship check` passes once the lock matches.

## 8. Report

Tell the developer:

- the `@stacbuild/starship` version and where configuration changed
- which skill links were written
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
