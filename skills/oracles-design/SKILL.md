---
name: oracles-design
description: Design, write, or change an oracle with @stacbuild/starship/oracle. Start from approved potential laws, write the oracle file with its laws and code in literate order, choose a model, and build histories that reach the states the laws need. Show the evidence the change needs, and close every gap `starship oracle` reports. Use for a new oracle, an oracle repair, or a production change in owned code. Also use for any change to a model, history grammar, driver, or check.
---

# Design an oracle

An oracle states a law, generates the histories where the law matters, and
checks production against an independent model. Make the law clear enough
that someone could predict an observation without reading production. The
code comes after that.

Read this skill in full, then read `glossary.md` in full from the reference
docs (`starship oracle --docs` prints their directory). The glossary defines
the terms the laws and the evidence use. `oracle-checklist.md` there is the
complete list of requirements, and this skill cites it by ID, such as ORC-004.

**Work in this order.** Reviewers check the order as well as the result. A
shortcut moves the work into review, where each finding costs a fix, a new
witness, and another round. The common shortcuts are changing production
first, editing the model to match production, narrowing histories until a
failure goes away, and pinning one example. `oracles-review` step 2 lists them
all.

## 1. Start from approved potential laws, then write the oracle file

**A new oracle starts from potential laws the developer approved**, usually in
an explore session (`oracles-explore`): the laws the authority decides. Open
design questions may still be open: they are limits until the developer
settles them. If no laws are approved yet, probe the behavior and propose them
first, as `oracles-explore` does, and stop for approval. Exploration and review
stay in the conversation, never in the oracle file.

**Decide whether the developer must approve.**

- **Strengthening an adopted law** (a missing history, observation, driver
  path, or check) reuses the law as it is. Do not propose new laws, and do not
  stop. Name the law in the evidence. Widening the histories inside the law's
  stated domain is strengthening. Changing the stated domain, a checkpoint, or
  `limits` is a law change.
- **Changing a law** (its promise, domain, checkpoint, assumptions, or the
  freedoms it allows) needs a law delta. Show the developer the old and the
  new law, with the probe or result that shows why. Stop for their review,
  then rewrite the law in the same change.
- **A new law, or missing or contradictory authority,** needs the developer's
  approval of that potential law. An analogy to another documented rule is not
  authority.
- **The developer's answer to an open question is its review.** Rewrite the
  law in the same step, and continue. A change the developer did not ask for
  (you found that a law is wrong) needs the delta and a stop.
- **A task prompt or feature brief is never law approval**, including a
  brief that tells a subagent its laws are approved. Only the developer
  approves a law, in the conversation, after reading it.
- **`oracles.lock` records the adopted laws.** When you change, add, or
  remove a law, or `starship check` reports an `oracles.lock` diff, stop: run
  `bunx starship laws --diff` and print its output to the developer verbatim,
  without summarizing or trimming it. It groups the pending laws by layer,
  package, and oracle file, prints every statement in full, and shows a
  changed law's old text, new text, and changed words. Run
  `bunx starship oracle lock` only after they approve it. Never edit
  `oracles.lock` by hand. `bunx starship laws` prints every law the same way
  when the developer wants to read them all; `--brief` lists one line per law.

**Production output is evidence, never authority.** A rule that exists only
because production does it is model hacking. When the law and the code
disagree, the adopted law decides.

When the promise is unclear, or two readings predict different behavior, use
the law discovery card (`instruments/law-discovery.md` in the reference docs).

**Use the design grammar card (`instruments/design-grammar.md`) when any of
these is true.** Do not judge whether the law is hard. Check the list when you
propose the laws, again when the developer adds or splits a law, and again
after each gap check:

- there are more than five laws for one boundary (adopted, observed, and open
  ones all count; an open question the oracle states only as a limit is not a
  law)
- a law has no new case that it predicts
- the model has more than one branch per law
- the work changes or simplifies an existing model
- the gap check leaves three or more gaps in one function

Say in the evidence which trigger fired, or that none did. When a trigger
fires before the oracle is written, show the developer the design the card
produced, and get their approval with the laws.

**Write the laws where they execute.** ORC-003 requires an oracle to be a
literate program: a reader learns the contract from its prose and code
together. A Starship repository bans prose comments (`no-prose-comments`), so
the prose lives in the oracle's own strings and names, never in a comment:

- **Each `oracleProperty` carries one law**, so a failure names the law it
  breaks. Its `law` option holds that law's prose:
  - `statement` is a few plain rules, short enough to review at a glance, in
    the domain terms `GLOSSARY.md` defines: the promise, the edges where it is
    easy to get wrong, and what a caller sees when it breaks. Histories,
    mechanics, and edge lists belong in the model, the constructed histories,
    or `limits`. Follow [Write plain rules](#write-plain-rules).
  - `authority` points to where the rule is written: `GLOSSARY.md`, a
    `CONTEXT.md`, an ADR, or an external spec, in its own words where you
    can. It never names a person, a date, or a GitHub login. When the
    developer settles a question no document answers, write their answer
    into `GLOSSARY.md`, the package's `CONTEXT.md`, or an ADR in the same
    change, and cite that.
  - `limits` is what the property does not establish, each limit with its
    reason about the code ("`slugify` drops every character outside ASCII"),
    never about who has not decided yet.
  - `oracle/law-readability` checks the plain rules in every repository with
    `Starship.oracle()`. Two more rules are opt-in through the
    oracle pack in `starship.config.ts`: `oracle/law-concise` caps each
    `statement` once `Starship.oracle({ maxStatementChars: 750 })` sets a
    limit, and `oracle/no-fake-attribution` rejects a person's approval
    stamp in `authority`, such as `Decision by <name> (GitHub <login>)`, once
    `Starship.oracle({ banFakeAttribution: true })` turns it on. Without
    them, hold the same limits by hand: a reviewer of `oracles.lock` needs
    them either way.
- **Write the file in literate order:** the `law` first, then the `model`,
  the `histories`, the `driver`, and the `check`, then the `calibrations`.
  Properties may share one model, grammar, and driver, declared above them in
  the same order.
- **Name the mechanism.** Give the two or three moving parts that make the
  behavior necessary short names (the window, the head, the applied receipt),
  and use exactly those names in the law statements, the `states`, the
  checkpoints, the constructed histories, and the calibrations.
- **The hook is a constructed history.** The one concrete case that shows
  where the promise is easy to get wrong (a documented example and its nearby
  case, or the plausible implementation and the one input where it fails)
  becomes the first constructed history, named for that case.
- **The contract at a glance** (a few public calls and their results, written
  `call // → result`) belongs with the package's own docs, such as its
  `CONTEXT.md`, when the team wants one outside the code. It never shows how
  production computes the answer.

### Write plain rules

A person approves the statement without reading the code, so
`oracle/law-readability` holds each sentence to these rules:

- Use at most 20 words. Each line, bullet, and sentence counts on its own.
- Put the actor first and use the active voice and present tense: "The ledger
  ignores a repeated request", never "Repeated requests are ignored".
- State the rule. Leave out the proof preamble: "A refund pays once", never
  "For every order, a refund pays once".
- Write two sentences instead of joining clauses with a semicolon.
- Say a comparison or an assignment in words: "at most the paid amount", never
  `refund <= paid`.
- Use the domain term, never a function or field name such as `priceMinor`.
  Protocol and product names such as `base64url` and `iOS` pass, and the
  rule's `allowTerms` option adds yours.

**Give each promise its own bullet.** The lock file, `starship laws`, and
`starship laws --diff` keep the line breaks of a statement, so write it as an
array of lines:

```ts
statement: [
  "A refund returns the paid amount to the buyer once.",
  "- A second request for the same order returns the first refund.",
  "- A refund never exceeds the paid amount.",
  "- An unpaid order gets a refusal that names the order.",
].join("\n"),
```

**Never restate a dependency's law in a wrapper.** When a one-line function
passes its arguments to a function another package owns, that package's law
already states the arithmetic. The wrapper's law states only what the wrapper
adds, such as which amount it passes, and it belongs in the law of the
workflow that calls the wrapper.

Avoid the two generic openings: a statement that says the code does what its
documentation promises, and a law that restates the implementation. A model
of that law would be the same code, so it could not catch a defect.

The law prose never mentions a review or an open question: a point the
developer has not decided appears only as a limit, with its reason. Nor does
it tell the story of the session ("the maintainer approved", "as the probe
showed").

**Check the laws:**

- From the `law` strings and the names alone, a reader can predict one
  observation of each law. For a no-throw law, the observation is that the
  call returns.
- No law restates the code.
- Each statement matches the law the developer approved. If they disagree, the
  adopted law decides: fix the prose, and tell the developer. A changed
  sentence, domain, or checkpoint is a law change.

Keep the `law` option and the model in step: a change to one updates the other
in the same change (ORC-003). When a decision changes a law during the work,
rewrite its `law` at once, not at the end.

## 2. Freeze what the oracle must preserve

Write these down. They stay fixed while you build the oracle.

- The laws and their checkpoints, as the developer approved them.
- The owned production code: the files or functions the oracle answers for.
- The freedoms the contract leaves open, such as the order of independent
  events, scheduling, or representation. The oracle must accept every allowed
  choice.

Do not weaken a check, history, or law in the same step that clears a failure.
Make each weakening its own decision, with its own reason.

**Name the parts, then reconstruct.** Before you trust a model:

- List its actions, its state, and its observations. Give each one its job:
  the law sentence it serves, or the legality it decides.
- Write each model rule as one sentence of the law. Mark any rule that you
  added rather than found in the authority.
- Rebuild the known examples (docs, issues, existing tests) with the histories
  and the model. A known example the model cannot reproduce shows a missing
  part or a wrong rule.
- When two rules conflict, record the conflict as an open question for the
  developer. Do not pick a winner.

## 3. Choose the model

Build the strongest model the approved laws need: one that predicts every
observation the laws make a claim about. The choice of model is yours, so do
not ask the developer to pick between a complete model and partial checks.

Pick by the shape of the law, in this order, and use the first style that can
state it:

1. **The observation is a function of the inputs or the whole history.** Write
   a pure function from the plan to the expected observation. This is the
   default.
2. **A data structure with a simple abstract view.** Write a naive reference
   structure, such as an array, a Map, or a sorted copy, and compare
   production's observable state with it at each checkpoint.
3. **A lifecycle or protocol with named phases.** Write a transition table
   whose rows are `{ from, event, guard, to, effect }`.
4. **A stateful API without natural phases.** Write a pure step function,
   `(state, action) → { state, expected }`, defined for every legal action.
5. **The exact output is hard to compute.** State relations between runs, such
   as a round trip, incremental equals recompute, or order independence. Each
   relation needs a calibration that shows it can fail.
6. **The contract allows several outcomes.** Predict the **allowed set**, and
   cite the contract clause for each choice. Never pick one outcome the
   contract leaves open.

Mixing styles is fine. `model-styles.md` in the reference docs shows a small
example of each. When two styles fit the law, draft both briefly, keep the one
that states the law most directly, and name the other in the property's
`limits` or the package docs, so a reader can choose it later.

**Structure rules:**

- One dispatch per role. The resolver, model, and driver may each branch on
  the action kind once.
- The model is pure. It takes the plan and returns expectations. It never
  reads production or driver values, never mutates its input, keeps no hidden
  state, and never reads the clock, randomness, or timers (lint
  `oracle/pure-model` checks `model`, `check`, `reached`, and `predict`, and
  the same-file helpers they call).
- Reach is a predicate over the plan or trace, or a production probe. It is
  not a side effect inside the model.
- Every model rule cites its authority.
- Use the project's terms (its `GLOSSARY.md`) for domain concepts. For
  anything the model combines, splits, or invents, apply the glossary's model
  alignment rule (ORC-009).

**Banned patterns** (each is a finding):

| Pattern | Enforced by |
| :--- | :--- |
| B1: expected values captured from production (`toMatchSnapshot` and similar) | review |
| B2: a raw campaign (`fc.assert`, `fc.check`, `.prop`) in an oracle file | lint `oracle/oracle-property-only` |
| B3: `fc.pre` in an oracle file; legality belongs in the grammar or `resolve` | review |
| B4: a model that imports runtime code from production | review |
| B5: a model, check, reach, or prediction that reads the clock, randomness, or timers | lint `oracle/pure-model` |
| B6: a check whose only assertions are "does not throw", "defined", or "settles" | review |
| B7: the same expression on both sides of a comparison | review |
| B8: a model that branches on a case name or a literal id from the grammar | review |
| A seed that bypasses replay (hardcoded, ambient, or `fc.configureGlobal`) | lint `oracle/replayable-seed` |
| Unit tests or fixed expected answers in an oracle file | lint `oracle/no-unit-test` |

B6 is about a check that stands in for a richer law. When the adopted law is
itself "returns without throwing on valid input", its check may assert only
that, and it needs its own calibration.

Techniques: `guide.md`, "The model", in the reference docs.

## 4. Account for every distinction

Show what each law, model field, and model branch contributes.

- **A law:** give a legal history that the other laws allow and this law
  rejects.
- **A model state or field:** give a legal continuation (one or more actions)
  after which two states that differ only in it must give different
  observations, or allow different actions (ORC-008). A FIFO queue holding
  `[1, 2]` and one holding `[1, 3]` agree after one dequeue and differ after
  two.
- **A branch or exception:** give the history that needs it. If none exists,
  remove it.

If you cannot find a witness, look for a simpler representation before adding
more machinery. Three disjoint sets of ids that move between each other may be
one map from id to status. Count complexity that you move into helpers,
adapters, or mappings: moving it does not remove it.

**Laws stay simple. History generators may be elaborate.** Reaching a hard
state can need a sophisticated generator. Put that work in the histories, not
in the model.

## 5. Build histories that reach the law

- **Grammar.** The arbitrary (`fc` from `@stacbuild/starship/oracle`) and `resolve`
  produce only legal histories. Legality belongs here, never in a filter after
  generation.
- **Changing a filter or validity predicate is a contract change.** Narrowing
  the grammar removes histories from the claim. Say which previously legal
  histories it removes and why (ORC-004).
- **Reach.** Declare in `states` each state a law needs, and give each one a
  constructed history that enters it (ORC-015). Put a state you only count in
  `measured`. A literal example or a `fixed` history is not reach. A
  constructed history must be one the arbitrary could generate, within its
  bounds. Use a constant when the arbitrary can generate it and it cannot
  collide with a generated value. Otherwise derive it from the generated
  history (for example "the initial value plus one").
- **Annotate `constructed[].build` when TypeScript widens literals:** give
  `build` an explicit return type (`build: (base): History => ({ ... })`), so
  the file typechecks.
- **Every arbitrary must take its histories back.** Each `fixed` and
  constructed history goes back through the arbitrary, and one that cannot
  fails when the file loads, naming the history. Give each `.map` its inverse
  (`.map(f, unmap)`, where `unmap` throws on a value it cannot map back), and
  avoid `.chain`. Build objects with `fc.record` or `fc.tuple` over primitive
  leaves, and compute derived values in `resolve`.
- **Choose the string unit that covers the law's domain.** fast-check's
  default strings include lone surrogates, and slicing by code unit splits
  astral characters. `fc.string({ unit: "binary" })` gives every code point
  except lone surrogates. `unit: "grapheme"` gives printable graphemes only.
  When the law is about any JavaScript string, lone surrogates are a boundary
  condition the law must decide.
- **Cover the law's whole domain.** A mutant can only show what the histories
  vary. If the grammar covers part of the domain the law states, say so in
  `limits`. Better, widen it.
- **Probes.** Where production decides to enter a state, bind the state to a
  production probe, and predict entry from the plan alone (`predict`). A probe
  must use the one form a production build strips and the gap check
  recognizes, in the function that decides (lint `oracle/probe-form`):

  ```ts
  declare global {
    var __oracleProbe: ((name: string, condition: unknown) => void) | undefined;
  }

  const probing = typeof process === "undefined" ? false : process.env.NODE_ENV !== "production";
  probing && globalThis.__oracleProbe?.("package#state-name", condition);
  ```

  Declare the hook once per package with `declare global`, as above, so the
  probe typechecks without a cast: Starship bans `as`. The guard is one
  `const probing` declaration alone, before the probe, in the probe's
  function or a block around the probe in that function. The condition holds
  no assignment, update, `new`, `delete`, `await`, `yield`, or function body.
- **ORC-004 controls.** For a claim about generated coverage, account for
  reconstruction (every known valid example can be generated), ablation (what
  each axis or rule contributes), range (the bounded domains and marginal
  cases), and exclusion (a nearby invalid history the grammar rejects).

**Choose the run budget.** Random runs explore around the critical states.
They do not reach them.

- **Cover every critical state by construction.** Each state a law needs is a
  declared state with a constructed history, and a probe where production
  decides to enter it. Never raise `runs` to reach a state. With an enumerated
  source (`histories: { enumerated, states, measured }`), every history runs,
  so a required state needs no constructed history: the `reach` test fails if
  no history entered it. No enumerated history's label may be `reach` or
  `determinism`.
- **Need a state at least N times?** Give it N constructed histories.
- **Give at least one fixed seed** in `fixedSeeds`, as a number. The random
  campaign always runs beside it. A kill that only the random campaign finds
  is a gap until you keep its history as a fixed or constructed history.
- **Start `runs` at 100** for a fast, synchronous driver, and at 25 to 50 for
  a driver that awaits timers or I/O.
- **Keep it fast.** The gap check runs every owning oracle once per mutant, so
  oracle time multiplies. Aim for each oracle file to finish in a few seconds.
  Lower `runs` before you remove a dimension.
- **Read the reach counts.** If a measured state is rare, add a constructed
  history or change the generator's weights.
- **Run longer sweeps with the run multiplier** (`ORACLE_RUNS_MULTIPLIER` in
  the environment of a local or scheduled run), not by raising `runs` in the
  file.
- **Lowering `runs`, removing a fixed seed, or removing a constructed history
  is a weakening.** Give its reason in the change.

Techniques: `guide.md`, "Histories", in the reference docs.

## 6. Write the driver and the check

- **The driver** calls the real production entry point and records public
  observations with `observe(checkpoint, value)`.
  - It records production errors, unhandled rejections, and warnings as
    observations, so the check can reject them. A mutant that crashes
    production is not a kill.
  - It observes the contract's return values.
  - It records only data: primitives other than symbols, plain arrays and
    objects, Maps, Sets, and Errors. A symbol, a Date, a function, or a class
    instance throws `OracleDataError`. Convert it first, for example to its
    description or its time value.
  - It identifies kinds with brand checks (`node:util` `types`, or
    `Object.prototype.toString`), not `instanceof`, when a law is about
    prototypes.
  - It awaits the work it starts.
  - It bounds its own run time and work, and throws a structured error when a
    bound is passed.
  - It waits on events, never on the wall clock. Control time with the
    `TestClock` of `runOracleEffect`, a virtual clock, or deferred promises, so
    load on the machine cannot change a result. Order promises with `scheduleFrom`, whose
    schedule is plain data in the history.
  - When something else needs the model (a probe, a second oracle, a
    reconstruction), keep the model in a test-free companion module, such as
    `parse-model.ts`. An oracle file registers tests when it is imported.
  - It loads an owned module that calls a function on load, such as a
    module-level `Schema.decodeSync(Kind)("api")`, with a caught
    `await import(...)` at the top of the oracle file, and the driver observes
    a failed load. A static import crashes the file when a mutant breaks that
    call, and the gap check reports a `setup-error` instead of a kill. An `await import(...)` inside the driver hides the module's
    constants from every test but the first to import it, so their mutants
    survive.
  - It releases what it created.
- **The check** compares observations with the model at each checkpoint. It is
  the only place that reports a violation. For exact values, use
  `differs(...) ?? pass`. For an allowed set, accept any member, and report
  others with `violation(...)`.
- **Calibration.** Give at least one `calibration`: a wrong answer, as a
  corrupted trace or a mutant driver, and the law that must reject it
  (ORC-006). Bind each one to the history it corrupts, so it runs only that
  history: `history: { constructed: "a name" }`, `{ fixed: "a name" }`, or
  `{ enumerated: 0 }`. The selected history must pass clean and reach every
  state it declares, and the check must reject the wrong answer under exactly
  the named law. A state's forced-probe controls bind the same way, through
  the property's `probeHistories`.
- **Ownership.** Put the owned code on the property's `owns` list. An entry is
  a file (`src/x.ts`) or one function and its static call tree
  (`src/x.ts#run`, `src/x.ts#Class.method`). Own only what the laws cover. The
  gap check judges only owned code. `starship oracle` mutates every production
  file under `src/` and every file the `owns` entries name, so the owned call
  tree is mutated across files, and code no oracle owns is reported as
  unowned (a warning, or a failure under `--strict-ownership`, in every
  `shared`, `domain`, and `vendor` package, or in a `platform` or
  `tooling` package a `Starship.oracle({ strict })` rule selects).
  - In a strict package, every function outside excluded paths needs an owner.
    For `domain` and `vendor` packages, Starship automatically excludes only
    `src/repo/` and `src/http/` adapters that pass both I/O walls (Lock B1 and
    Lock B2); `shared` has no exclusion. Put a decision the law needs in a pure
    module and own it there. Never move it into `src/repo/` or `src/http/`, and
    never widen `exclude` or `waiveOwnership` to close an unowned finding.
  - Keep pure decision logic in a core module and thin I/O adapters within the
    adapter branch caps (`starship/adapter-branches`; `starship/thin-shell`
    covers `service` and `ui` workspaces, which hold no oracle tests). Own the core with laws about its decisions.
    Never mint a plumbing law, such as one about an `Effect.all` concurrency
    option, to kill a shell mutant: move the decision into the core instead.
  - An oracle opens no database, PGlite and SQLite included
    (`starship/oracle-purity`), and `owns` never names `src/repo/**` or
    `src/http/**` in a `domain` or `vendor` package. Provide an in-memory Layer
    for each port the core declares. SQL, triggers, and row security belong in a
    contract test under `src/repo/`.
  - A method of an object that a function returns (`createEmitter().emit`) has
    no name of its own. Own it through the enclosing function
    (`src/index.ts#createEmitter`), which also brings in the sibling methods:
    cover them, or report their gaps as outside this oracle's scope.
  - The tree follows what the TypeScript checker resolves. A call whose target
    is typed only by an interface or a type parameter reaches no function
    body, so it is not followed. If the law depends on that method, own the
    implementation too.
  - An unnamed default export is named `default` (`index.ts#default`). A named
    one keeps its name. `exports.name = fn` is named `name`.
  - Module-level data (`const UNIT_MS = {...}`) is its own unit, named by its
    variable. An owned function that reads it owns it, and what its
    initializer refers to. An entry can also name it (`src/index.ts#UNIT_MS`).
    Methods defined inside an object literal are units of their own: a static
    property read owns only that method, while indexing the object
    dynamically, passing it whole, or spreading it brings every function in
    its initializer into the caller's tree. A destructured declaration is not
    a unit: if a law depends on one, own the whole file.
  - When an entry pulls in another contract, write that contract's own oracle,
    or report its gaps as outside this oracle's scope.
  - Owned code with no behavior anyone observes is possible dead code:
    investigate it as step 8 says.
  - Several oracles may own the same function. A mutant counts as killed when
    any of its owners kills it.
  - Never mint a law for helpers that another law's owned code already calls,
    in the same file or in a module it imports by relative path: owning
    `settle` already mutates the `retryDelaySeconds` and `isLastTry` it calls,
    so separate `retry-delay` and `last-try` laws repeat `settle`. State the
    helper's promise in the caller's law instead (lint
    `oracle/no-redundant-callee-law`).
  - A whole-file entry (`src/admin.ts`) owns that file's functions and not the
    functions they call in other files. List those too:
    `owns: ["src/admin.ts", "src/admin-rules.ts"]`.
  - A module that several workflows share, such as a glob matcher, may keep one
    law of its own when that law owns the whole file (`src/glob.ts`).
  - Group cohesive promises into one law (lint `oracle/no-sibling-law-sprawl`).
    Laws in one file that share an `owns` list and a driver must stay at 3 or
    fewer, and two of them whose statements total at most 700 characters are
    one law. The same 700-character limit applies to laws anywhere in the
    package that own only one source file of at most 120 non-blank lines.

An oracle file registers its tests only through `oracleProperty`, or through a
project helper that forwards a literal `owns` list to it. Import every part of
the oracle runtime from `@stacbuild/starship/oracle`. Its options are typed by
`OraclePropertyOptions`, exported there; read the type before you use an
option you have not used before.

**Lint and typecheck as you go.** Run `starship lint` on each oracle file and
each changed production file after you edit it, and again before you finish.
Fix every report, and never disable a rule. Run `starship typecheck` too,
which covers Effect diagnostics: Bun strips types without checking them, so a passing run
does not catch type errors. Do not hide errors with `@ts-ignore` or
`@ts-expect-error`.

Techniques: `guide.md`, "The driver and the check", in the reference docs.

## 7. Show the evidence that fits the change

| Work | Evidence |
| :--- | :--- |
| **Fix a defect** | The extended oracle fails on unchanged production (RED). The repaired production passes (GREEN). Neighboring laws still pass. The original defect, as a mutant, fails the oracle. |
| **Refactor without changing behavior** | The oracle files are unchanged, or only strengthened, and pass on old and new production with the same seed. Every mutant key present in both gap runs that was killed on the old code is still killed. Every new key in a changed function is killed, or its directive is acted on. No RED is expected. |
| **Add or strengthen an oracle over correct production** | Production passes. A calibration and a mutant fail the intended law. No RED is expected. |

A refactor that needs a changed law, check, or history is not a pure
refactor: treat the law change first (step 1).

**To fix a defect:**

1. Run the extended oracle on **unchanged** production with `starship oracle`.
   It must fail on the defect. This is RED. A setup failure (`load`, or a
   refusal) is not RED: fix the oracle first. A failing law judges nothing,
   and blocks only the mutants no passing owner test reached.
2. Change production, and rerun the oracle after each attempt.
3. Run the oracle again. It passes. This is GREEN.
4. Show that a mutant, such as the original defect, fails the oracle.

For a defect fix, do not change production before step 1. A later run does not
make up for a skipped RED.

**Clean up production once GREEN.** The oracle now protects the law, so use it
to simplify:

- Refactor the code around the change. Do not insert a new branch beside an
  old one that does almost the same thing.
- Remove states, flags, branches, and recovery paths that no law needs. Before
  you remove one, use the mutant gap search card to rule out a missing
  history, observation, or law, and give the contract's reason that no legal
  history can observe it. A green rerun of the same oracle is not that reason.
- Prefer a change that shrinks the code, or leaves its size the same.
- For a larger cleanup, draft two or three designs that pass the same oracle,
  give each one's trade-off, and let the developer choose when the choice is
  theirs.
- Rerun the oracle and the gap check after each cleanup.

## 8. Close every gap

Run `starship oracle` on the package, then work from its report (exit codes
and options are in `oracles-setup` step 7). Exit 2 is a refusal: do what its
`fix:` line says. Exit 3 is a gap-check bug: report it with `<out>/error.log`,
and do not change the oracle. Every gap comes with one instruction. Do what it
says, within the rules below.

- **There are no equivalent mutants.** A surviving mutant shows a missing
  history, observation, or law, or it shows dead code.
- **An `extra-work` gap is a fast path.** The change gives the same results
  but does more work. Keep the shortcut and declare the bound the directive
  names, `work: { ratio }` on the property, which kills it under the law
  `work bound`. When the saving lives inside a builtin call, which counts as
  one site, make that cost an explicit driver observation instead.
- **An effect that no check sees** is one the driver does not record, or one
  no history makes different. When both branches agree on every generated
  input, add a history where they diverge. Otherwise, record the effect.
- **Code whose removal no legal history can observe is dead.** First rule out
  a missing history, observation, or law. Then remove the code in the same
  change, give the contract's reason in the evidence, and rerun the oracle and
  the gap check.
- **A law that kills nothing** owns no mutated code, or its witness never
  varies in the histories. Check its witness and its constructed history. If
  every change that breaks it also breaks another law, it restates that law:
  merge them, as a law change. The report credits a kill only to the first law
  that rejects a history, so run hand mutants aimed at that law alone before
  you restate or delete it.
- **The only exclusions are probe-only code and the `super()` region of a
  derived constructor.**
- **A survivor the adopted law allows is an allowed alternative.** If a mutant
  only moves production to another member of an allowed set, report it with
  its key, the clause, and the history, apart from the kills. The developer
  decides whether that blocks the work.
- **A stated limit does not close a gap.** If a survivor differs from the
  original only on inputs the law's limits leave out, the gap is open. Report
  it with that reason, and recommend widening the grammar and the law. The
  developer decides.
- **A gap that existed before your change still counts** when it is in a
  function you changed.
- **Never propose an exit.** If a gap can be neither killed nor removed, it is
  a framework bug. Stop work on that gap, report its key and evidence to the
  developer, record it with `log-papercut`, and keep working on the others.
- **A mutant no oracle could possibly detect is an invalid mutant**, which the
  framework must not generate: report it the same way. You do not decide that
  a mutant is invalid, and the label does not close its gap.
- **Validity follows the types.** The framework judges a mutant over the domain
  the TypeScript types admit, so `number` includes `-0` and `NaN`. Cover the
  type's whole domain, or narrow the type.
- **Never write "equivalent" or "needs a maintainer's decision" in your
  report.** For a survivor you cannot kill, give the histories you tried and
  what they showed, and follow its directive.
- **A known gap-check limitation:** a mutant that makes production loop
  forever synchronously shows as a timeout. Report it as a limitation, not an
  oracle gap, and do not add driver timeouts for it. A gap on a guard that is
  constant under TypeScript's narrowing (a branch after `x satisfies never`,
  or the test for the last member of an exhaustive union) is an invalid mutant
  the gap check should not generate: record it with its line, and keep the
  guard. Every other mutant on that line must still be killed.
- **Few mutants are weak evidence.** If the gap check generates few mutants for
  an owned function, or none on a law's decisions, write authored mutants for
  the laws it misses and pass their directory with `--authored <dir>`. The form
  is in the mutant gap search card (`instruments/mutant-gap-search.md`).
- **Three or more gaps in one function** fire the design grammar trigger (step
  1). Stop, read the card, and write its parts list for that function before
  you add a history.

To verify a fix for a few mutants, pass `--only <id,id>`: a partial run, so
finish with a full `starship oracle` before calling gaps closed.

## 9. Report the evidence

The evidence counts only as a set. Give the items that fit the kind of change
(step 7).

- **Law:** the law and its authority, and whether it was reused, changed, or
  new.
- **Reach:** each declared state and how many histories entered it.
- **Before and after:** for a defect fix, RED on unchanged production and
  GREEN after the change. For a refactor, the same oracle passing on old and
  new production with the same seed. For a new oracle over correct code,
  production passing.
- **Mutant:** a mutant, such as the original defect, and the law that
  rejected it, plus the calibrations that fail. For a refactor, the shared keys
  still killed, and each new key killed or acted on.
- **Gaps:** the gap check's totals, and any gap reported as a framework bug.
- **Limits:** the states, paths, and observations the evidence does not
  cover.

Put the evidence block in the pull request description. When a change claims
that an oracle is new, repaired, or fully audited (ORC-012), also keep the
evidence in a versioned record tied to the reviewed commit.

When review findings arrive, load `oracles-evaluate-review`.

## Instruments

Use a card from `instruments/` in the reference docs when one of these
uncertainties is real. There is no required sequence.

| Uncertainty | Card |
| :--- | :--- |
| The promise is unclear, or two readings predict different behavior | `law-discovery.md` |
| Production and the model may share a mistake | `challenge-review.md` |
| Two obligations collide under some condition | `tension-scan.md` |
| Laws overlap, or their concepts seem wrong | `law-restructuring.md` |
| The model keeps growing, a simplification is proposed, or the law has many interacting rules | `design-grammar.md` |
| The oracle is green but may accept a wrong implementation | `mutant-gap-search.md` |
