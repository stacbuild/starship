# Starship: why and how we got here

Starship did not appear out of thin air. Every pillar and loop in
`docs/manifesto.md` grew out of real pain running a fast-moving, agent-heavy
TypeScript monorepo, combined with the best ideas from engineers solving the
exact same failure modes in public.

This document records **where each idea came from** so future contributors know
the lineage and can revisit primary sources.

---

## 1. The inverted pyramid and zero comment slop

- **Lauren Tan (`@poteto`), *"All Code Is Slop (Except Mine)"* and comment-ban
  post:**
  - Source: `https://x.com/poteto/status/2110149626133438732`
  - Key insight: Coding agents treat the existing codebase as memory and copy
    patterns indiscriminately. A single workaround excused by an inline comment
    spreads like a virus across the repo. Constraints must move **up** the
    inverted pyramid: **Code & API design → Static checks → Runtime / executable
    verification → Minimal prose**.
- **`pstack` (`/no-comments` and `comment-sicko`):**
  - Prompted treating inline narration, tautological JSDoc essays, and inline
    changelogs as active context poison rather than harmless noise.
- **`przytrzask/pi-anti-slop` (`no-ai-comments`):**
  - Inspired Starship's allow-list comment lint rule
    (`starship/no-prose-comments`: no JSDoc or prose, only compiler, linter,
    formatter, and coverage directives) with an **instructive error message**
    telling the agent where each kind of fact belongs instead.

## 2. Strict, fast native linting (Oxlint on `bun lint`)

- **`@cloudflare/oxlint-config` and `@nkzw/oxlint-config`:**
  - Source: `https://github.com/cloudflare/oxlint-config`
  - Showed that a curated type-aware Oxlint preset catches real bugs
    (`no-floating-promises`, `no-misused-promises`, `rules-of-hooks`,
    `set-state-in-effect`, `no-unsafe-type-assertion`, `no-misused-spread`,
    `oxc/no-accumulating-spread`) alongside 12 `quality/*` anti-slop rules in
    sub-second native execution, running cleanly under `bun lint
    --flavor=oxlint --type-aware` with zero ESLint packages.
- **`dmmulroy/anti-slop`:**
  - Evaluated empirically against `@cloudflare/oxlint-config` (which already
    covers the high-signal generic rules); contributed the 5 syntactic **Effect**
    hygiene rules (`no-manual-effect-error-tag`, `no-manual-tag-comparison`,
    `no-manual-tagged-construction`, `no-service-constructor-imports`,
    `prefer-effect-match`).

## 3. Executable specifications, oracles, and mutation checking

- **TanStack DB, *"Going All In on Oracles"* and `TanStack/oracles`:**
  - Source: `https://tanstack.com/blog/tanstack-db-1.0-rc1-going-all-in-on-oracles`
  - Core architecture for replacing vague prose rules with independent pure-TS
    reference models (`oracle.ts`), property-based `campaign`s (`fast-check`),
    deterministic work counting (instead of flaky wall-clock timers or
    `equivalent.yaml`), and `oracle-gaps` mutation testing.
- **Max von Hippel, formal verification reality check:**
  - *Lies, Damned Lies, and Proofs*, *Reflections from Vibecheck*, and
    `verus-spec-check`.
  - Key insight: Vibe-translating application code into theorem provers drifts
    ("performative security"). The real bottleneck is **specification
    elicitation and preventing drift**. Solve it with executable specs tested
    against real code, mandatory per-rule **calibrations** (the smoke-detector
    test button), mutation testing, protecting the entire verification chain,
    and using **Quint / TLA+** surgically for multi-actor concurrency protocols
    (exporting concrete traces replayed against real code, never compiled to
    TS).
- **Effect 4 services, layers, and typed errors:**
  - Effect's `Context.Service` / `Layer` / `Effect<A, E, R>` / `TestClock`
    architecture eliminates custom mocking and clock hacks. A domain's Effect
    Service interface and typed error union act *directly* as its
    transport-free `_oracle/contract.ts`, and external vendors become stateful
    vendor oracle `Layer`s.

## 4. Honest, low-bloat testing and E2E separation

- **The *"only breaks if I intentionally make changes"* razor and provider
  boundary audit:**
  - Auditing mature agent-written test suites exposed how quickly permanent
    suites fill with config mirrors, tombstones, provider self-tests, and
    review-driven micro-races, crystallizing the **four hard bans** (no
    change-detector mirrors/tombstones, no testing providers/Postgres/OS/SDKs,
    no speculative multi-fault micro-races, no `mock.module`) and the **mirror
    vs. tripwire** distinction.
- **Run-once vs. permanent suites and three-layer verification:**
  - Separating fast local **Oracles** (business & UI state laws), real-runtime
    **E2E** (browser/device driving deployed PR previews or a full local stack
    with DB-seeded fixtures and `retries: 0`), and tiny **Post-deploy smoke**
    canaries stops E2E from bloating into hundreds of slow formatting tests
    while keeping real runtime regressions caught before merge.

## 5. Context plane, papercuts, and sunsets

- **Uber Engineering, *"How Uber Evals 1 Million Agent Skill Invocations a
  Month"*:**
  - Source: `https://x.com/UberEng/status/2125008806249930999`
  - Inspired progressive disclosure for context docs, metadata-only agent
    telemetry, and the **`log-papercut`** skill (turning unplanned agent
    friction into a structured inbox for permanent fixes rather than silent
    workarounds), upgraded in Starship into schema-validated `papercuts.yaml`.
- **Expiring TODOs and time-bombed deprecations (`sunsets.yaml`):**
  - Synthesized from Sindre Sorhus's `unicorn/expiring-todo-comments` (date +
    `package.json` semver conditions) and `todo_or_die` / `todo-or-die`, moved
    out of banned inline comments into a single schema-validated `sunsets.yaml`
    ledger with `semver`/`command`/`state` triggers, mandatory `expires` TTLs on
    `state`/`command` entries, orphan path checks, `quarantine: true` import
    locks, and a hard "hand back to the human owner on CI failure" loop.

## 6. Low-noise code review

- **Empirical review-gate benchmarks:**
  - Proved five rules that govern Starship's review layer:
    1. Separate wide-net finding from strict ship-stopper materiality filtering
       (never give written prose docs a zero-harm trump card).
    2. Enforce follow-up round scope structurally (strip full diff from prompt
       and disk; filter Round 2+ on `caused_by` in `since.patch`).
    3. Give every defect a stable ID (`R1.D1`) and full cross-round memory; cap
       auto-fix rounds at 2.
    4. Give authority to the warm author agent: report-only local review plus
       fast no-push dismissals verified by `main`'s copy of a code-grounded
       judge over `git show <head>:<file>`.
    5. Use cheap metered decision APIs for mechanical screening/rebuttals (never
       exhausting subscription quota, never self-validating on fallback) paired
       with periodic strong-model quality spot-checks.

## 7. Human-sounding engineering prose and anti-slop writing

- **WikiProject AI Cleanup (`WP:AISIGNS`):**
  - Source: `https://en.wikipedia.org/wiki/Wikipedia:Signs_of_AI_writing`
  - Showed that banned-word lists rot quickly while structural patterns
    (negative parallelism, inflated copulas, trailing `-ing` commentary, rule of
    three padding) remain durable signals of machine-generated prose.
- **Joseph Kato (`vale.sh`) and PostHog's Vale handbook:**
  - Sources: `https://docs.vale.sh/guides/agents`, `https://posthog.com/handbook/wizard-and-docs/vale`
  - Core architectural split: *"Never send an LLM to do a linter's job."* Keep
    deterministic tells in a markup-aware linter (`starship check`) and keep
    only judgment heuristics in a short skill.
- **Siqi Chen (`blader/humanizer`), Peter Yang (`petergyang/no-ai-slop`),
  `krishnasunkam/vale-ai-tells`, `Syntaf/vale-llm-slop`, and
  `zaman-emm/write-better`:**
  - Contributed the portability test, minimum-edit discipline, three
    false-positive guards (skip code spans/fences, skip quotes, skip lines
    naming banned phrases), and the 3-fixture linter test harness (dirty, clean,
    and self-naming).
- **Google Developer Documentation Style Guide, Daniele Procida (`Diataxis`),
  and Growth Method's writing-skill bake-off:**
  - Sources: `https://developers.google.com/style`, `https://diataxis.fr/`,
    `https://growthmethod.com/ai-writing-skills-avoid-slop/`
  - Established the engineering writing floor (sentence-case headings,
    condition-first procedures, single Diataxis doc type) and proved that
    preserving factual claims matters more than aggressive tell-erasure.
