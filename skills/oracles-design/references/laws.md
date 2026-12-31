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
  - `authority` points to a source that already exists: an upstream spec, an
    issue or ticket, an external standard or contract, an existing ADR, or the
    term's definition in the root or package `GLOSSARY.md`, in its own words
    where you can. It never names a person, a date, or a GitHub login.
    `GLOSSARY.md` holds nouns and their scope only, never behavior.
    **Do NOT create a new ADR or Markdown doc to restate behavioral rules
    already owned by `oracles.lock`.** When no source answers a question, ask a
    person for the authoritative one at the gate.
    Never cite a `README.md` of the repository: a README that a package writes
    about itself repeats the law, and so does a new doc with the README's rules
    in it. An upstream README passes when you cite its URL.
  - `limits` is what the property does not establish, each limit with its
    reason about the code ("`slugify` drops every character outside ASCII"),
    never about who has not decided yet.
  - Four rules check this in every repository with `Starship.oracle()`:
    `oracle/law-readability` checks the plain rules, `oracle/law-concise` caps
    each `statement` at 1600 characters (or `maxStatementChars`),
    `oracle/no-fake-attribution` rejects a person's approval stamp in
    `authority`, such as `Decision by <name> (GitHub <login>)`, and
    `oracle/no-readme-authority` rejects a `README.md` there. Where the
    config turns one off, hold the same limit by hand: a reviewer of
    `oracles.lock` needs it either way.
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
  `call // → result`) belongs in `docs/` when the team wants one outside the
  code. It never shows how production computes the answer.

## Write no law for a declaration

Event constants, constants that combine constants of other files, a
`Schema.Struct` without checks, an Effect `Config` without a function, and static
`Layer` wiring decide nothing, so a law over them can only repeat them.
`oracle/no-declaration-only-law` rejects a law whose owned code holds no
function, no regular expression, no schema check or filter, and no
`HttpApiSchema` annotation. An annotation such as `HttpApiSchema.status(404)`
is a wire contract, so a law may own it. Delete a rejected law. If strict ownership then reports the code as unowned, replace the custom
wrapper factory with `Schema.TaggedStruct`, `Schema.Struct`, or a static
`Layer.mergeAll` or `Layer.provideMerge` over named Layers: these forms need
no owner. Never add a branch or a function to a declaration to keep its law.

## Write plain rules

A person approves the statement without reading the code, so
`oracle/law-readability` holds each sentence to these rules:

- Use at most 20 words. Each line, bullet, and sentence counts on its own.
- Put the actor first and use the active voice and present tense: "The ledger
  ignores a repeated request", never "Repeated requests are ignored". A state
  ("the code is expired") or an ability ("the bio cannot be read") needs no
  actor.
- State the rule. Leave out the proof preamble: "A refund pays once", never
  "For every order, a refund pays once".
- Write two sentences instead of joining clauses with a semicolon.
- Say a comparison or an assignment in words: "at most the paid amount", never
  `refund <= paid`.
- Use the domain term, never a function or field name such as `priceMinor`.
  Protocol and product names such as `base64url` and `iOS` pass, and the
  rule's `allowTerms` option adds yours.

**Write plain English, not riddles.** Say what happened with the word a
support colleague would use. Real product and vendor names, such as Stripe,
Sentry, Apple, and Postgres, belong in a law when the rule is about them.

| Bad | Good |
| :--- | :--- |
| A code that runs out approves nothing. | An expired code approves nothing. |
| Acme withdraws the request of an account that is gone. | Acme withdraws the request when its account is deleted. |
| A request that somebody answered is closed to the check. | The check skips a request that an operator approved or denied. |
| The request waits when a bio may read later. | The request stays pending when a bio cannot be read. |
| The payment company says no to the card. | Stripe declines the card. |
| The error watcher hears about the crash. | Acme reports the crash to Sentry. |
| The refund is approved. | An operator approves the refund. |

Lint checks the mechanical rules, and a person approves the meaning. Never
ask a language model to judge or score a law.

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
