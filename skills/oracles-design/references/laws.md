# Write the laws

Read this before you write or change a `law`. Step 1 of the core procedure says
who approves it and when.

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
    can. It never names a person, a date, or a GitHub login. When no
    document answers a question, write the answer into `GLOSSARY.md`, the
    package's `CONTEXT.md`, or an ADR in the same change, and cite that.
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

## Write plain rules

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

The law prose never mentions a review or an open question: a point nobody
has decided appears only as a limit, with its reason. Nor does
it tell the story of the session ("the maintainer approved", "as the probe
showed").

**Check the laws:**

- From the `law` strings and the names alone, a reader can predict one
  observation of each law. For a no-throw law, the observation is that the
  call returns.
- No law restates the code.
- Each adopted law still reads as `oracles.lock` holds it. A changed sentence,
  domain, or checkpoint is a law change, and shows in the lock diff.

Keep the `law` option and the model in step: a change to one updates the other
in the same change (ORC-003). When a decision changes a law during the work,
rewrite its `law` at once, not at the end.
