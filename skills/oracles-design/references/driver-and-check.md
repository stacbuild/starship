# Write the driver and the check

Read this before you write or change a driver, a check, or a calibration (step
6).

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

Techniques: `guide.md`, "The driver and the check", in the reference docs.
