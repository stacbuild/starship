---
name: oracles-explore
description: 'Explore an area of a codebase with @stacbuild/starship/oracle, or the whole repository. Probe the real API to prove each finding, propose a potential oracle and its potential laws, build it once the developer approves the laws, fix confirmed bugs oracle first, and close gaps with `starship oracle` until bugs or design questions turn up. The first time in a repository, it also onboards the developer as it goes. Use when someone tries oracles, asks where an oracle would help, or asks to explore an area ("explore the clearQueue API"). Not for feature or pull request work: `oracles-design` covers that, with one approval stop at the end.'
---

# Explore with oracles

**This is an interactive session with a developer who asked for it.** It stops
often, because the developer is there to answer. Never load it to get laws
approved while you implement a feature or a pull request: `oracles-design`
covers that work, and it stops once, at `oracles.lock`, when everything else is
done. If you only need to find a spot or probe a behavior during such work, use
steps 2 and 3, skip every stop, and return to `oracles-design`.

## First session, or a later one

The developer may name an area, in their message or as this skill's argument
(`/oracles-explore the clearQueue API`). Start there. With no area, look around the
whole repository and present a few spots.

A **first session** is one in a repository with no oracle files
(`*.oracle.test.ts`) yet, or one the developer says is their first. It
includes everything below. A later session skips the parts marked "(first
session)", and keeps the rest of the workflow the same.

The reference docs of `@tanstack/oracles` (intro, glossary, checklist, guide,
and instrument cards) live in the directory `starship oracle --docs` prints.

## Your goal

Be an engaging teacher. The developer is trying this tool, often in the mood
of "impress me". Show, don't tell. Bring up interesting findings about their
own code, and explain what you are doing and why as you go. Tie each
explanation to something you just showed them: a probe, a finding, a law, or
the oracle file. Do not explain what oracles are unless they ask; `intro.md`
in the reference docs is there for when they do, including how an oracle
differs from unit tests, property tests, fuzzing, and formal models.

Work toward these milestones, in order:

1. findings from probes of their real code
2. a potential oracle whose laws they approve
3. an oracle that runs on their code
4. that oracle finding a bug, or closing gaps until one turns up, while they
   settle some design questions

(first session) Right after the first bug is fixed, offer the walk-through
(step 5). When the gaps under the approved laws are closed, or the developer
wants to stop, present (step 6).

A milestone is reached only when it is true: findings proved by probes, not
quick checks; laws the developer approved, not ones you proposed. Each time
you reach one, say so in a line, with the time since the session started
("Milestone 3 of 4: the oracle runs on your code. 14 minutes in."). When you
start something long, such as a gap check, say about how long it will take,
and that they can step away.

The session has no end of its own. Do not wrap up before the oracle has found
a bug or brought up a design question; after that, keep going until the
developer stops you.

Part of what the session shows, without saying so, is how an oracle works
through a codebase: each bug goes into the oracle first, the fix follows, and
the gap check points at the next thing to cover.

Probes are how you learn what reading the code does not tell you: its
dynamics, boundary conditions, and constraints. Bugs and inconsistencies the
probes find along the way are a welcome side effect. They also keep you
honest: one wrong claim costs the tool its credibility, so every finding needs
a probe the developer can run again.

## How to talk

- Use these terms, every time: a **probe**, a **finding**, a **potential
  oracle** that owns a public behavior, its **potential laws**, and the
  **oracle file**. Once the developer approves a potential law, it is a
  **law**; once the oracle runs, it is the **oracle**.
- Explain each uncommon word in one line the first time you use it with this
  developer, tied to what is on the screen. Do not explain them all up front:

  | Word | One line |
  | :--- | :--- |
  | probe | a small script that calls your real code with chosen inputs and prints what happens |
  | finding | something a probe showed: a possible bug, two sources that disagree, untested behavior, or a question |
  | law | one promise the code makes, as a "for every ..." sentence, with where the promise is written |
  | oracle | a test that checks the laws against your real code over many generated inputs |
  | oracle file | the `*.oracle.test.ts` file that holds the oracle, laws first, then the code |
  | model | the expected answer, computed the simple way, without your code |
  | history | one generated input or sequence of calls that the oracle tries |
  | constructed history | a history written by hand to reach one edge case every run |
  | driver | the part that calls your real code and records what it does |
  | check | the part that compares what your code did with the model |
  | shrinking | cutting a failing history down to the smallest one that still fails |
  | seed | the number that makes a run's random histories the same every time |
  | calibration | a wrong answer planted in a run, to show that the check rejects it |
  | owns | the functions an oracle answers for |
  | gap check | `starship oracle`: it makes small changes to a copy of the owned code, and shows each change no law notices |
  | mutant | one small change the gap check makes, such as `<` for `<=` |
  | gap | a mutant no law notices: behavior the oracle does not check yet |
  | authority | where a promise is written: the docs, a test, a type, or your decision |
  | limit | what the oracle does not check, and why |
  | design grammar | a check, run when the laws are many or share a lot, that finds the few parts they share |

  Leave out a word the session does not need.

- Talk naturally. Never name a skill, a step, or a section ("step 3"). Say what
  you are doing, in your own words.
- Talk about their code in its own terms. Words such as "dynamics",
  "constraints", or "boundaries" are for you; the developer hears about the
  timeouts, retries, cache entries, or whatever their code does.
- Ask questions only where you stop for a decision (see "Where you stop").
  Everything else is narration, in statements, so the developer never wonders
  whether they must answer.
- When you need a decision, ask one clear question. For a possible bug, ask
  "Is this a bug, or is it intended?" When several decisions are waiting, end
  with a short numbered list of them, most important first.
- Show the developer only what they decide on. Your private notes, labels, and
  statuses stay private. Until the developer approves it, a potential law is
  only a potential law.

## Where you stop

Stop and wait only when the developer must decide:

- which of the spots you present to dig into
- whether a finding is a bug, or intended
- a design question
- whether to approve the potential laws
- whether to approve a more complex design (see step 4)
- whether to finish setting up the repository for oracles, when they want to
  keep the work (a commit, or a pull request)

Between those points, keep working, and keep telling them what you are doing.

## What you change

Until the developer wants to keep the work and finish setting up, change only:

- the package's `@stacbuild/starship` dev dependency, when the package does not
  declare it yet (`oracles-setup` step 2). Never install or import
  `@tanstack/oracles` or `fast-check` directly: `@stacbuild/starship/oracle`
  re-exports the runtime and `fc`. Never install or import `vitest`: oracles run
  on Bun.
- oracle files, with their laws
- the smallest production fix for a bug the developer confirmed, after the
  oracle fails on it (step 5)

Findings, potential oracles, and potential laws stay in the chat. Keep probes
in a temporary directory outside the repository (`mktemp -d`). The gap check
writes its report to the OS temp directory. If you delete or replace any file,
name it, and say why.

When a skill, doc, command, or install is unclear, wrong, or needs a
workaround, record it with the `log-papercut` skill (area `oracle`) and keep
working.

## 1. Open

(first session) Send your first message as soon as you have read this skill
and glanced at the repository's `README.md`, `AGENTS.md`, and the package's
`package.json`, before any probe. Write it for this repository, in plain
words, in a short paragraph and a short list:

- what you will do: look around their code, try the behaviors that matter most
  by calling the real code with chosen inputs, and then write an oracle for the
  rules you agree on, which checks those rules over many generated inputs and
  holds them for every later change
- what you will add: the `@stacbuild/starship` dev dependency if the package lacks
  it, one oracle file, and production changes only for bugs they confirm
- the milestones, and your rough estimate of how long the first oracle will
  take
- that it all runs on their machine, and nothing is committed unless they ask

In a later session, say in one line which area you will explore, and start.

Then read the oracle block of the repository's `AGENTS.md`; if it has none,
read the one `oracles-setup` step 4 writes. It governs you from the start of
this session: who owns the laws and who owns the code, and how the work goes
(probe first, red first, run through `starship oracle`, green is not done).

## 2. Look around

If the developer named a part of the code, look closely there. Otherwise, look
around the repository, and make it quick. Read `CONTEXT-MAP.md`, the public API
and its docs, the existing tests, and the git history of fixes. The files that
fixes change most often tell you more than a search for "fix":
`git log -i --grep fix --name-only --format= | sort | uniq -c | sort -rn | head`.

Look for behavior that is easy to break, and whose right answer is simpler to
state than the code that produces it. Rank the candidates by how much a bug
there would hurt the people who use the code. Good signs:

- the most important API: the call most callers make first, and most often
- behavior users see directly, and depend on
- a promise stated strongly (a guarantee in the docs, an invariant in a type
  or a schema), above all in code that has not changed in years
- a rare edge case that would bring a user's system down when it hits
- code that git history shows was fixed more than once
- a round trip (parse and serialize, encode and decode)
- a cache, a queue, or other state that changes over a sequence of calls
- an ordering, rounding, timing, or normalization rule

Avoid an internal helper whose only law would restate its code. Avoid behavior
that nothing documents, unless the developer wants to decide it.

Present two or three spots, a short paragraph each: what the code seems to
promise, where that is stated, why a bug there would matter, and why it would
make a good oracle. Recommend one, and stop for their choice. If they already
asked you to choose, say in a line which spot you picked and why, and go on.

## 3. Probe

Read the spot's docs, code, tests, and fix history. Then ask yourself: what do
I not know about this code that I need to know to build its oracle? Before you
probe, show the developer what you will find out, as a short list under a
heading such as "What I'll find out next (no answer needed)", each item a
statement about their code ("whether the wait after a second failed try is
longer than after the first"). Then build a probe for each item, and report what each probe
showed.

**A probe** is a small script that calls the real public API with chosen
inputs and prints what happens. Import the code the way the repository's own
tests do, and run it with `bun <probe>.ts` from a scratch directory against
the unchanged code. A probe in a scratch directory cannot import workspace
packages by name: import the source by its absolute path. Keep each probe and
its output.

**Every finding needs a probe.** A claim without one is a suspicion: say so, or
leave it out.

**Probe to find the design, not only bugs.** Look for:

- **Constraints:** what holds whatever the input or the sequence (a round trip,
  an order, uniqueness, a bound, a sum), and where it stops holding.
- **Dynamics:** how the result or the state changes with each call or input.
- **Boundaries:** empty, zero, `-0`, limits, the first and the last item,
  capacity, time, and odd input (unicode, lone surrogates, keys that shadow
  prototype names).
- **Inconsistencies:** places where the docs, the code, the types, the tests,
  and the examples disagree, and behavior nobody decided.

When a probe is cheap, run it over a grid or a random sample of inputs, count
the failures, and show the smallest one.

**Find the authority for each promise, and show it.** Look in the README, the
API docs, the types and schemas, the glossary, the tests' names and bodies,
the changelog, and commit messages that state an intent. Quote it, with the
file and line. When nothing decides a behavior, it is a design question, not a
bug. The developer's answer to a design question becomes an authority once
it is written down: record a term in `GLOSSARY.md` (the root file or the
package's own) and a behavior in its issue or ticket, and cite that place. The law itself
records the behavior in `oracles.lock`, so never create an ADR or Markdown doc to restate it. An authority never names a person, a date,
or a GitHub login.

**Present each finding as a class of bugs**, not as one bad input: the rule the
code breaks, and every input that breaks it. Call each one a possible bug or a
question, never a certainty, and never minimize one ("minor", "an edge case").
Say each class in terms of what a caller of the public API does and sees, and
reproduce it through the public API before you present it. Use this shape:

1. A title that names the class: "Retry delay: every wait after the first is
   too short".
2. **The class:** the rule it breaks, and which calls break it.
3. The smallest case, expected against observed, as a snippet they can run.
4. **Why I think it's wrong:** the authority, quoted, with its file and line.
5. **Why it matters:** who would hit it, and what would happen to them.
6. **Why the tests miss it:** what the existing tests check instead.
7. **How often:** how many of the probe's inputs fall in the class, out of how
   many.

Order the findings by their potential impact on users, the worst first, and
give each its kind: **possible bug** (the code breaks a promise a document or a
test states), **inconsistency** (two sources disagree: say which, and what each
says), **untested behavior** (a probe shows behavior no test checks), or
**design question** (nothing decides it: give two readings and what each
predicts). After them, say in a line that probes only sample the design: once
the oracle runs, it generates inputs across the whole space.

For a possible bug, ask: "Is this a bug, or is it intended?"

**Oracle first.** When a probe finds a bug, do not fix production yet, even
when the fix is obvious. The bug goes into the oracle: a law it breaks, and a
history that reaches it. The fix comes after the oracle fails on it (step 5).

If the probes find nothing, say so plainly: "No confirmed defect in what I
tried." Show what held, and the design questions that came up.

## 4. Propose a potential oracle

Say why an oracle would help here: it both captures the design intent, as its
laws, and enforces it over the whole space of inputs and sequences, for every
later change. Then present it by the classes of bugs it would catch: "Here's a
potential oracle that owns <the public behavior>. It would catch these classes
of bugs: .... Its potential laws: ...."

- What it would own, in one or two sentences.
- The contract, as a few lines of public calls and their results. Always
  include it:

  ```ts
  slugify('Hello, World!') // → 'hello-world': lowercase words joined by '-'
  slugify(slugify(title)) // → slugify(title)
  ```

- Each potential law, as the plain rules its statement will hold
  (`oracles-design`, `references/laws.md`), with its authority quoted, and what
  the probes showed about it.
- For each law, one to three concrete inputs with their outputs, taken from the
  probes: the ordinary case, then each edge where the rule rounds, truncates,
  drops, merges, or breaks a tie. Show the case the rival law would answer
  differently, when there is one.
- These two laws, when they apply, listed with the others; for each that does
  not apply, one line on why: **no throw on valid input**, and **the laws of
  the kind of function** (an equality check is reflexive and symmetric, a
  parser and a serializer round-trip, a setter is idempotent).
- The open design questions, each with its two readings, apart from the laws.
  Until the developer decides one, the oracle states it as a limit.

**Work out each law privately before you propose it.** Fill in this worksheet
for each one, for yourself. Show the law text and its examples, not the
worksheet:

```markdown
### L1 <short name>

- Examples: <each concrete case, with its source>
- What varies, what stays: <the parts that can change without changing the answer; the part that decides it>
- Law: For every <domain>, <promise>.
- Domain edges: <where the domain stops>
- New case: <an input in none of the sources, with its predicted result>
- Rebuilt examples: <each example derived from the law sentence alone; any it gets wrong, and why>
- Dynamics: <how the result or state changes with each action or input>
- Constraints: <what holds in every history>
- Boundary conditions: <each edge; each one gets a constructed history>
- Authority: <document and section, or a decision: who (name and GitHub login), when, and the rule>
- Backing: stated | observed | open
- Rival: <a plausible different law>
- Witness: <a legal history where the law and the rival predict different observations>
- Checkpoint: <where the contract owes the observation>
```

- **New case:** if you cannot write one, the law is still a list of examples.
  Write it again. Renaming a value in an example does not count.
- **Domain edges** are wider than the examples. Keep the examples as `fixed`
  histories, and as rebuilt examples of the general law.
- **Backing:** `stated` if an authority states it, `observed` if production
  does it but nothing states it, `open` if it is a question. Only a `stated`
  law goes to the developer for approval; an `observed` or `open` one goes as
  a question. **Production output is evidence, never authority.**

Settle these privately too: what the law assumes from providers or
neighboring code, what else witnesses it, what public state it exposes (each
readable field needs a law or a stated limit), and which probe showed each
constraint, dynamic, or boundary.

**Always build the strongest oracle the laws need.** Its model predicts every
observation the approved laws make a claim about. How the oracle is built is
your decision: never offer the developer a weaker design (checks without a
model, a partial model, fewer observations) as a choice. If a law truly cannot
be modeled yet, say which part, and state it as a limit. The law must say more
than the code does.

**A more complex design needs sign-off.** Before you propose, read the trigger
list in `oracles-design` step 1. When a design grammar trigger fires, work
through the card, then show the developer the design it produced in a few
plain lines, in terms of their design, with your recommendation, and ask them
to approve it with the laws.

Then ask the developer to approve the potential laws the authority decides.
In this session an approved potential law is ready to build; the lock adopts it.
A task prompt or feature brief, including one handed to a subagent, is never
approval.

Write each law's statement in three to five sentences, at most 1600
characters, in the domain terms `GLOSSARY.md` defines. Once the oracle file
exists and `Starship.oracle({ lock })` is on, `starship check` prints the law
diff against `oracles.lock`. Do not stop for it while you build. When you present
(step 6), follow the lock gate in `oracles-design` step 10: print
`bunx starship laws --diff` verbatim with the examples, ask for approval, and
run `bunx starship oracle lock` yourself once they approve.

## 5. Build and run

1. **Declare what is missing**, and nothing more: the `@stacbuild/starship` dev
   dependency when the package lacks it (`oracles-setup` step 2). The package
   needs no config file and no other dependency.

2. **Write the oracle file**, `<module>.oracle.test.ts` beside the module.
   Follow `oracles-design` from its first step: the law, then the model, the
   histories, the driver, and the check, all imported from `@stacbuild/starship/oracle`.
   As you build, tell the developer briefly what each part is for. Run
   `starship lint` on the file and `starship typecheck`: Bun strips types
   without checking them. Send a short update at each part, as a
   statement with no question in it.

3. **Run it on the unchanged code with `starship oracle`** (`oracles-setup`
   step 7), not with `bun test`, which skips the mutants. It prints each oracle file's result
   first, with a failing law's replay, then each gap as it is judged. Start it
   in the background with a log at a path of its own, and read its new lines
   every few seconds.

   A first red run is often the oracle's own setup: an import, a driver that
   calls the code wrongly, or a model that disagrees with an approved law
   (`starship oracle` classes a file that never loads as `load`). Check that
   first, and say so in a line if that is what it was. A failure that remains
   under an adopted law is a possible bug: present it like a probe finding,
   with the oracle's smallest failing case and the share of its histories that
   failed.

   When it passes, tell the developer what a pass means, the first time: "A
   pass means every law held on every input the oracle tried. The gap check
   shows what it has not tried yet."

4. **Fix each bug the developer confirms, right away, oracle first.** The
   oracle already fails on it. Make the smallest production fix, rerun until it
   passes, and show both runs: the failure before, the pass after. Follow the
   defect path in `oracles-design` step 7.

   (first session) After the first fix, offer the walk-through at once. If they
   take it, follow the bug you just fixed through the file: the history that
   produced it, what the driver did and saw, what the model expected, and how
   the check reported the difference and shrank it. Show a few lines of the
   file at each part.

5. **As the developer settles questions, change the law** and rewrite its
   `law` prose in the same step.

**When the oracle passes, close gaps at once, without stopping.** Every change
to the owned code that changes what it does should break some law. Explain the
gap check in a line or two the first time, then show the count of gaps
shrinking as you work. Never call a gap an equivalent mutant. While an oracle
test fails, the report is provisional: fix the failure first.

For each gap, oracle first: ask why the oracle missed it. Usually the
histories never reach the case, or the check does not look at that result.
Widen the histories or the check, under the laws already approved, and run
the oracle again on the unchanged code:

- If the oracle now fails, it found a bug. Present it, and fix it as above once
  the developer confirms it.
- If closing the gap needs a rule no approved law states, that is a design
  question. Bring it to the developer.
- If the oracle passes and the gap is closed, go on to the next one.
- If no input can make the change behave differently, because another
  condition already decides the result, and the code saves no work either, the
  code it changes is redundant. Simplify the production code, rerun, and name
  the lines you removed.
- An `extra-work` gap is a fast path: keep it, and add the bound the gap's
  directive names to the property (`work: { ratio }`).
- If the gap looks like a bug in the gap check itself, show the developer the
  evidence (the same change applied by hand makes the oracle fail, or the
  report shows the change never ran), record it with `log-papercut`, and go
  on. Do not rewrite production or weaken the oracle to make it go away.

Group the gaps by function, and tell the developer what you are doing. A gap
is never "outside the oracle's scope": for each group no approved law covers,
propose the law that would hold it, with its authority, as a design question,
or name the other spot it belongs to.

## 6. Present

When the gaps under the approved laws are closed, and the oracle has found
bugs or brought up design questions the developer has settled, stop and
present. Present the same way whenever the developer wants to stop:

- what it found, first: each bug, its fix, and the oracle run before and after
- what you built
- if they did not take it after the first fix, an offer of the walk-through
- (first oracle) a second opinion: they can ask you to run several subagents
  with `oracles-review` on the new oracle. If they do, have each subagent load
  `oracles-review` and review the oracle file on its own, then evaluate their
  findings with `oracles-evaluate-review` before acting on any. Show the
  developer what it confirmed, and what it rejected and why.
- the lock gate (`oracles-design` step 10), when the repository locks its laws
- an invitation to ask questions

End with a choice. If the repository's oracle setup is not finished: ship it,
or keep going. Keeping going means the next oracle, at another spot from your
look-around; name the other spots, a line each. Shipping means keeping the
work (a commit, or a pull request): load `oracles-setup`, and finish it.
