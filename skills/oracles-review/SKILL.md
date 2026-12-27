---
name: oracles-review
description: Review oracle work done with @stacbuild/starship/oracle. Challenge whether an oracle enforces its law, whether it is the right law, and whether the work took a shortcut. Use for a new or changed oracle file, a production change in owned code, or a proposed change to what an oracle promises.
---

# Review oracle work

Ask two questions: does the oracle enforce its stated law, and is that the
right law to promise? A passing oracle can coexist with a wrong law. A failing
one can coexist with correct production.

Read `oracle-checklist.md` and `glossary.md` in full before you judge anything
(`starship oracle --docs` prints the directory of the reference docs). Judge
conformance by the checklist's requirements (ORC-001 to ORC-016), not by
headings or templates. After a handoff or a context reset, read them again:
another agent's claim that it read them does not give you their definitions.

The repository may add its own review rules on top of this skill, in its
`AGENTS.md` or its own review skill. Apply both.

## 1. Rebuild one observation yourself

- Follow the law's authority to its source. Read the neighboring promises
  there. The oracle's `law` can omit an obligation it should check.
- From the contract alone, without production, predict one promised
  observation for one history.
- Then trace what the oracle actually does with that history: the model's
  rule, the legal histories that reach it, the production path the driver
  calls, what the driver records, and the check at the checkpoint.

Every claimed model output must reach the check at its promised checkpoint. A
final state can hide a wrong intermediate observation.

## 2. Check the order of the work

These are the shortcuts. Report each one as a finding. A change that contains
one is not ready.

| Shortcut | What to look for |
| :--- | :--- |
| **Law after code** | An oracle written after the production change it should have driven, a law with no authority, or a `law` that disagrees with the model. Also law prose that is a list of fields or IDs instead of sentences (ORC-003), prose that carries review material or open questions, or a file that does not read in literate order (law, model, histories, driver, check). |
| **Law as examples** | A law written as a list of cases, not one sentence over the domain. A proposed law with no new case it predicts, or no law for a promise people forget. |
| **Skipped design grammar** | A trigger from `oracles-design` step 1 fired when the laws were proposed or after a gap check, and the design grammar card was not used. |
| **Production first** | A defect fix in owned code without a RED result from the extended oracle on the code before the change. A later run does not count. |
| **Unproven refactor** | A refactor of owned code without the refactor evidence in `oracles-design` step 7. A refactor needs no RED. |
| **Re-asking an adopted law** | Stopping for approval to strengthen enforcement of a law that is already adopted. |
| **Early stop** | Feature or pull request work that stopped for law approval before the oracle, the gap check, and the rest of the task were done, or that asked a person to run `starship oracle lock`. The one stop is the lock gate (`oracles-design` step 10). |
| **Skipped gate** | An `oracles.lock` that changed without a person's approval of the `starship laws --diff` output (as text or as its `--html` page), or a summary or a hand-built page shown in place of that output. A proposed law that waits at the gate is not a finding. |
| **Hidden loss** | A law that rounds, truncates, drops, merges, or breaks a tie, presented without a concrete input and its output. |
| **Unreported body change** | A `starship laws --diff` notice that an oracle body changed without a law-text diff, with no line in the pull request that says what the oracle expected before and expects now. |
| **Model hacking** | A model rule changed to match production output without an authority. Production output is evidence, not authority. |
| **Unreachable claim** | A claim about a state no constructed history enters, or a reach count nobody measured. Also a state a law depends on that sits in `measured`, where nothing requires it. |
| **Quiet exclusion** | Any skip, narrowed grammar, added filter or validity predicate, relaxed comparison, disabled lint rule, or exemption, other than probe-only code and the `super()` region of a derived constructor. Also a `Starship.oracle({ strict })` rule or sunset `waiveOwnership` entry grown to cover more than thin I/O adapters, and a business decision (a limit, a state transition, a price, a permission) moved into `src/repo/` or `src/http/`, where no oracle has to own it. |
| **Pinned only** | A fixed example where the law needs a generator dimension. |
| **Lowered budget** | Fewer `runs`, a removed fixed seed, or a removed constructed history, without a stated reason. |
| **Inserted, not refactored** | A production change that adds a branch, flag, or path beside a similar old one, or leaves code no law needs. |
| **Unit test in an oracle file** | An ordinary test or a fixed expected answer in an oracle file. |
| **"Pre-existing" as a dismissal** | A reachable counterexample labeled as older than the change, and then left without a fix or a decision from the developer. |
| **No mutant** | A claim that a defect is closed, without a mutant, such as the original defect, that fails the oracle. |
| **An exit** | Any reasoning that calls a mutant "equivalent", an effect "unobservable", or a gap acceptable, that counts a gap as closed because a stated limit covers it, or that calls a run done with `--allow-gaps` or `--only`. A gap is closed only by a kill or by removing dead code. A gap that can be neither is a framework bug to report. |

The evidence counts only as a set, chosen by the kind of change
(`oracles-design` step 7): law, reach, before-and-after runs, mutant, gaps,
limits. A missing item is a finding, even when the rest is strong. Ask for the
output of a full cold `starship oracle` run on the final commit.

## 3. Look for what the tools cannot see

Lint (`oracle/*` rules), reach counts, the gap check, and calibrations miss the
weaknesses below. Look for each one across the whole oracle, not only the
diff. This search is your main job.

- **Run but not checked.** A history executes the code, but the check never
  observes its effect. Reach passes anyway. Find a line the oracle claims, and
  name the mutant on it that would survive.
- **A model that copies production.** The model mirrors production's branches,
  classifications, or helpers, so both agree on the same wrong answer. Compare
  the model's structure with production, not only its results. A model that
  imports production runtime code is a finding (B4).
- **A grammar narrower than the law.** The law claims a value domain, action,
  or case the grammar never generates: a type the generator never produces, an
  exclusion stated in prose but missing from `limits`, or a size setting that
  makes part of the claimed range unreachable. Check each claim in the law
  against a generator dimension.
- **Easy declared states and probes.** A declared state or probe sits where it
  is always true, or uses a weaker condition than the state it names. Check
  each definition against the state the law needs.
- **A late or coarse checkpoint.** The check runs only at the end of a history,
  or observes only a summary, so a wrong intermediate observation disappears.
- **A limit that hides in-scope work.** A stated limit excludes a legal case
  the law promises. Check that each limit excludes exactly what its reason
  covers.
- **A dismissed survivor.** A surviving mutant called equivalent,
  unobservable, out of scope, or invalid and treated as closed. Reporting a
  suspected invalid mutant as a framework bug, with its key and evidence, is
  correct and is not an exit.
- **An invariant guard without a witness.** A throw for a contradictory
  collaborator signal or an impossible state has no history that reaches it.
  Require a history step that simulates the contradictory signal.
- **Logic in an excluded path.** Excluded adapter paths (`src/repo/`,
  `src/http/`, or an opt-in `strict` rule's `exclude`) should hold only
  adapters that build a query or request and decode its result. Read each
  excluded file the change touches: a branch on a domain value, a calculation,
  or a policy constant there is unowned business logic. Name the pure module it
  belongs in and the law that should own it.
- **Unchecked TypeScript in oracle files.** Bun strips types without
  checking them. Check that the package's `tsconfig.json` covers the oracle
  files, and that `starship typecheck` passes without `@ts-ignore` or
  `@ts-expect-error`.
- **Runtime imported around the facade.** An oracle file or a helper that
  reaches `@tanstack/oracles` or `fast-check` other than through
  `@stacbuild/starship/oracle` (lint catches the import; look for helpers that wrap it).

## 4. Choose challenges for the real uncertainty

Use the instrument cards (`instruments/` in the reference docs) when they fit.
Do not run every card, and do not require a finding at every level.

- **Challenge review** (`challenge-review.md`): challenges enforcement, the
  law's statement, its suitability, or its concepts. Name the level each
  challenge addresses.
- **Law discovery** (`law-discovery.md`): for a law with no clear authority, or
  two readings that predict different behavior.
- **Tension scan** (`tension-scan.md`): for demands that collide under a
  concrete condition.
- **Law restructuring** (`law-restructuring.md`): for whether merging,
  splitting, or replacing laws gives a better account.
- **Design grammar** (`design-grammar.md`): for a simplification or a growing
  model: what each part does, and what the change newly allows or rejects.
- **Mutant gap search** (`mutant-gap-search.md`): for whether a plausible wrong
  implementation can pass.

Ask these questions of every model and grammar:

- **What does each distinction contribute?** For each law, model field, and
  branch, is there a legal history that needs it? If not, it is a candidate for
  removal or a simpler representation (ORC-008).
- **Is the complexity in the right place?** Laws stay simple, and generators
  may be elaborate.
- **Did the domain shrink?** A changed filter, validity predicate, or grammar
  bound removes histories from the claim. That is a contract change, and it
  needs its own reason (ORC-004).
- **Does the oracle keep the contract's freedoms?** Where the contract allows
  several outcomes, the model must predict the allowed set. An oracle that
  accepts only the current implementation's choice is a finding.

When you can, use a fresh reviewer for an independent challenge. Give it the
work, the sources, and the task, but not the author's preferred verdict. Label
a self-review as one.

Techniques: `guide.md` in the reference docs, especially "Evidence" and
"Reusable boundary laws".

## 5. Report findings

For each finding, give:

1. The claim you challenge.
2. Its source or authority.
3. The smallest legal witness, or a concrete design consequence.
4. The evidence status: run, read from source, or a proposed experiment.
5. The repair, or the next experiment.

- **A confirmed bug:** say why the existing oracle missed it, and name the
  smallest general improvement: a generator dimension, an observation, or a
  law. A pinned example alone is not the repair.
- **Defects and proposals stay separate.** A defect breaks an accepted
  contract. A proposal changes the contract, and must name the external
  standard or engineering reason behind it, and its cost. Existing behavior
  does not prove itself correct, and a preference does not prove a violation.
- **Setup failures and timeouts are not kills.** Nor are they evidence that a
  law rejected a mutant.

Report the supported findings and the remaining uncertainty. Do not invent
findings, retire laws, or rewrite expectations to look decisive.

If the review leads to oracle edits, load `oracles-design` before you edit. To
act on the findings, load `oracles-evaluate-review`.
