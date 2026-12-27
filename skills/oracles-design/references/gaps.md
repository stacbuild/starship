# Close the gaps

Read this when `starship oracle` leaves a gap (step 8).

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
  its key, the clause, and the history, apart from the kills. A person
  decides at the lock gate whether that blocks the work.
- **A stated limit does not close a gap.** If a survivor differs from the
  original only on inputs the law's limits leave out, the gap is open. Report
  it with that reason, and widen the grammar and the law, which the lock
  diff then shows, or name the reason not to at the lock gate.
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
