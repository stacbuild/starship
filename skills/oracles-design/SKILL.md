---
name: oracles-design
description: Design, write, or change an oracle with @stacbuild/starship/oracle. Draft the laws and the oracle file in literate order, choose a model, build histories that reach the states the laws need, close every gap `starship oracle` reports, and stop once at `oracles.lock` for a person's approval. Use for a new oracle, an oracle repair, or a production change in owned code. Also use for any change to a model, history grammar, driver, or check.
---

# Design an oracle

An oracle states a law, generates the histories where the law matters, and
checks production against an independent model. Make the law clear enough
that someone could predict an observation without reading production. The
code comes after that.

This file is the whole procedure. Open a file in [references/](references/)
when you reach the step that names it, and only then:

| Before you | Read |
| :--- | :--- |
| write or change a `law` | [laws.md](references/laws.md) |
| write or change a model | [model.md](references/model.md) |
| write histories, states, probes, or run counts | [histories.md](references/histories.md) |
| write a driver, check, or calibration | [driver-and-check.md](references/driver-and-check.md) |
| write an `owns` list, or act on an unowned mutant | [ownership.md](references/ownership.md) |
| fix a defect, refactor owned code, or report evidence | [evidence.md](references/evidence.md) |
| act on a gap | [gaps.md](references/gaps.md) |

`starship oracle --docs` prints the directory of the `@tanstack/oracles`
reference docs. Look a term up in `glossary.md` there when you meet one you
cannot define. `oracle-checklist.md` lists every requirement, and these files
cite it by ID, such as ORC-004.

**Work in this order.** Reviewers check the order as well as the result. The
common shortcuts are changing production first, editing the model to match
production, narrowing histories until a failure goes away, and pinning one
example. `oracles-review` step 2 lists them all.

## 1. Draft the laws

**`oracles.lock` is the one human gate.** In feature or pull request work, do
not stop to have a law approved before you write it. Probe the behavior, write
the oracle file with the laws you propose, finish steps 2 to 8 and the rest of
the task, then stop once at [the lock gate](#stop-once-at-the-lock-gate).
Only an `/oracles-explore` session the developer started stops earlier, to
settle findings and laws together.

A law in an oracle file is a **proposed law** until the lock holds it. Then it
is an **adopted law**.

- **Strengthening an adopted law** (a missing history, observation, driver
  path, or check) reuses it as it is, and needs no approval. Widening the
  histories inside its stated domain is strengthening.
- **Adding or changing a law** (its promise, domain, checkpoint, assumptions,
  `limits`, or the freedoms it allows) shows in the lock diff. Write it, keep
  the probe or result that shows why, and present both at the gate.
- **Every law cites an authority that already exists:** a spec, an issue or
  ticket, an external contract, an existing ADR under `docs/`, or a term in the root or a package
  `GLOSSARY.md`. Production output is evidence, never authority: a rule that
  exists only because production does it is model hacking. When the law and the
  code disagree, the adopted law decides.
- **When nothing decides a rule,** take the reading the task supports best,
  cite the issue or the term it comes from (a missing term goes into
  `GLOSSARY.md`), list the rival reading at the gate, and ask there for the
  authoritative source. Never create an ADR or Markdown doc to restate a rule
  that `oracles.lock` owns. When neither
  reading is safe to build on, state the case as a limit and ask at the gate.
- **A task prompt or feature brief is never law approval.** Only a person who
  has read the law text approves it. A subagent returns its proposed laws to
  the agent that started it, and never runs `starship oracle lock`.

**Group laws by workflow, not by file.** One law covers one business workflow
or domain concept, such as "a refund pays once", and its `owns` list names every
file that workflow uses.

- Never write a law per small file, and never cut one workflow into parts or
  join unrelated promises to reach a character count. When a statement passes
  `maxStatementChars`, move histories and mechanics into the model or `limits`.
- Split a workflow into two laws only when its halves are distinct: each has its
  own promise, and a change to one leaves the other true. Requesting a refund
  and settling it with the bank are two halves.
- Move code that is not domain behavior out before you write a law for it.
  Retries, polling, and observability scrubbing go to a `platform` package (the
  `starship-architecture` skill), so no domain law mentions them.
- Never write a law for UI presentation. Display formatting, copy, and visual
  tokens, such as tooltip truncation, hover labels, and default theme swatch
  names, stay in the `ui` workspace and out of `oracles.lock`. Check one that
  needs a test in a `<name>.contract.test.ts` file beside it, outside
  `ui.serverPaths`. Domain and view-model state rules, such as transitions,
  prices, permissions, and invariants, go to `domain` or `shared` with a law. Browser code may import
  only `shared` of the two.
- With `Starship.oracle({ features: true })`, each law belongs to one feature of
  the `## Features` section in the package's `GLOSSARY.md`, or in that of the
  workspace its `featuresFrom` names. Set `law.feature` to the slug of the
  `### <Feature Name>` heading, start the `id` with it, and keep one feature per
  file: `bio-verification` holds `bio-verification.check-and-expire` in
  `bio-verification.oracle.test.ts` or `bio-verification.expiry.oracle.test.ts`.
  For a new feature, add its heading and a one-sentence summary first.
- Delete a sweep law, one that owns leftover files to clear a gap, when another
  law covers those files. Deleting an adopted law shows in the lock diff.

When two readings predict different behavior, use the law discovery card
(`instruments/law-discovery.md` in the reference docs).

**Use the design grammar card (`instruments/design-grammar.md`) when any of
these is true.** Check the list when you draft the laws, when you add or split
one, and after each gap check. Say in the evidence which trigger fired, or that
none did:

- there are more than five laws for one boundary (adopted, proposed, and open
  ones all count)
- a law has no new case that it predicts
- the model has more than one branch per law
- the work changes or simplifies an existing model
- the gap check leaves three or more gaps in one function

Then write the oracle file as [laws.md](references/laws.md) describes: one law
per `oracleProperty`, plain rules of at most 20 words, and the file in literate
order (`law`, `model`, `histories`, `driver`, `check`, `calibrations`), with no
comments.

## 2. Freeze what the oracle must preserve

Write down the laws with their checkpoints, the owned production code, and the
freedoms the contract leaves open. They stay fixed while you build the oracle.
Never weaken a check, history, or law in the same step that clears a failure.
Rebuild the known examples (docs, issues, existing tests) with the model before
you trust it ([model.md](references/model.md)).

## 3. Choose the model

Build the strongest model the laws need: one that predicts every observation
they make a claim about. Use the first style that can state the law: a pure
function of the inputs, a naive reference structure, a transition table, a step
function, relations between runs, or an allowed set. The model is pure, and it
never imports runtime code from production.
[model.md](references/model.md) has each style, the structure rules, and the
banned patterns.

## 4. Account for every distinction

Give each law, model field, and branch a legal history that needs it. Remove
the ones that have none. Laws stay simple; history generators may be elaborate.

## 5. Build histories that reach the law

Generate only legal histories, cover the law's whole domain, and declare in
`states` each state a law needs, with a constructed history that enters it.
Never raise `runs` to reach a state. A narrower grammar, fewer `runs`, or a
removed seed is a weakening that needs its own reason.
[histories.md](references/histories.md) has the probe form lint accepts and the
run budget.

## 6. Write the driver and the check

The driver calls the real production entry point and records public
observations, errors included. The check compares them with the model at each
checkpoint, and every law has a `calibration`: a wrong answer the check must
reject. See [driver-and-check.md](references/driver-and-check.md). Put the code
the law covers on `owns`, as [ownership.md](references/ownership.md) describes.

An oracle file registers its tests only through `oracleProperty`, or through a
project helper that forwards a literal `owns` list to it. Import every part of
the oracle runtime from `@stacbuild/starship/oracle`. `OraclePropertyOptions`,
exported there, types the options.

**Lint and typecheck as you go.** Run `starship lint` on each oracle file and
each changed production file after you edit it, and again before you finish. Fix
every report, and never disable a rule. Run `starship typecheck` too: Bun strips
types without checking them. Never hide an error with `@ts-ignore` or
`@ts-expect-error`.

## 7. Show the evidence that fits the change

| Work | Evidence |
| :--- | :--- |
| **Fix a defect** | The extended oracle fails on unchanged production (RED), then the repaired production passes (GREEN). The original defect, as a mutant, fails the oracle. |
| **Refactor without changing behavior** | The oracle files are unchanged, or only strengthened, and pass on old and new production with the same seed. Every mutant killed before is still killed. |
| **Add or strengthen an oracle over correct production** | Production passes. A calibration and a mutant fail the intended law. |

For a defect, never change production before the RED run. A later run does not
make up for a skipped one. [evidence.md](references/evidence.md) has the steps,
the full requirements, and the cleanup that follows GREEN.

## 8. Close every gap

Run `starship oracle` on the package, then do what each gap's instruction says
(exit codes and options are in `oracles-setup` step 7). Exit 2 is a refusal: do
what its `fix:` line says. Exit 3 is a gap-check bug: report it with
`<out>/error.log`, and do not change the oracle.

There are no equivalent mutants. A survivor shows a missing history,
observation, or law, or it shows dead code. A stated limit never closes a gap,
and no gap has an exit. Read [gaps.md](references/gaps.md) before you act on
the first one. Finish with a full run, not `--only`.

## 9. Report the evidence

Put the evidence in the pull request description: law, reach, before and after,
mutant, gaps, and limits ([evidence.md](references/evidence.md)). When review
findings arrive, load `oracles-evaluate-review`.

## 10. Feature-scoped coherence audit (before presenting `oracles.lock`)

Do this for every package whose laws you added or changed, right before the
lock gate below. Run `starship laws --package <pkg>` and read all the laws of
each touched feature together, the adopted ones included. Read each law top to
bottom as one capability, not as a list that grew by appending:

- **Merge split halves.** A write and its read, a success and its failure,
  sibling variants of one provider, or a thin wrapper and the code it calls are
  one law. Rewrite it whole, so no rule appears twice.
- **Fix the headline and the bullets.** The first line names everything the law
  promises. Rewrite one that has gone stale, and remove bullets that repeat a
  rule or belong to another capability.
- **Retire fake-stub CRUD laws.** When the test driver implements most of the
  behavior the law states, the law checks the driver, not production.
- **Keep the real rules.** Never merge unrelated capabilities, and never drop a
  rule, to lower the law count.

When the audit changes a law, run steps 5 to 8 again before you go on.

### Stop once at the lock gate

Come here when the whole task is done: the feature works, `starship oracle`
leaves no gap, and the tests, the build, and `starship check` pass except for
the `lock` step. Until then, `starship next` stops at this gate before it shows
lint or oracle findings, so use `starship check --keep-going`: without the flag,
the failing `lock` step skips the oracles.

If the laws match `oracles.lock`, there is no gate: finish the task. When
`starship check` or `starship laws --diff` says an oracle body changed without a
law-text diff, name each such law in the pull request and say what it expected
before and expects now. The notice fails nothing, so do not ask for a new lock
only to clear it.

When a law differs:

1. **Print the laws.** Run `bunx starship laws --diff` and print its output
   verbatim, without summarizing or trimming it. When the person can see HTML,
   run `bunx starship laws --diff --html --out <file>` with a temporary file and
   show that page instead. Never build your own diff page. In a repository without
   `Starship.oracle({ lock })`, print `bunx starship laws` for the packages you
   changed.
2. **Show examples.** For each subtle or lossy rule (rounding, truncation,
   dropped or merged input, a tie-break, a default, an ordering), give one to
   three concrete inputs with their outputs, taken from a run:

   ```text
   slugify("Crème brûlée") -> "creme-brulee"   accents are dropped
   slugify("日本")          -> ""               no ASCII letter is left
   ```

3. **List the readings you chose** where nothing decided the rule, each with its
   rival and what the rival would change.
4. **Ask for approval,** and wait. Never edit `oracles.lock`.
5. **Once a person approves, run `bunx starship oracle lock` yourself.** Never
   ask them to run it. Run `starship check` again, commit `oracles.lock` with
   the oracle files, and finish the pull request.

When they want a law changed, change the law, the oracle, and production to
match, run steps 5 to 8 again, and print the new diff.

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

When a skill, a command, or `starship check` is wrong, unclear, or needs a
workaround, record it with `log-papercut` (area `oracle`) and keep working.
