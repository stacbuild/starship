# Build the model

Read this for a new oracle, or before you change a model. It covers steps 2 to 4
of the core procedure.

## Freeze what the oracle must preserve

Write these down. They stay fixed while you build the oracle.

- The laws and their checkpoints, as adopted or as you propose them.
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
- When two adopted rules conflict, do not settle it in the model. Handle it as a
  rule nothing decides (step 1), and show both readings at the lock gate.

## Choose the model

Build the strongest model the laws need: one that predicts every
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

## Account for every distinction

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
