# Build the histories

Read this before you write or change an arbitrary, a `resolve`, a constructed
history, a probe, or a run budget (step 5).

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
