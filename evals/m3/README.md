# Anonymized Behavioral Eval Fixtures (Derived from Brownfield M3)

Four minimal, self-contained fixtures extracted from real brownfield migration failure modes (anonymized under the `@acme/*` namespace). Each fixture starts with baseline `bun test` and `tsc --noEmit` green, and fails once the target Starship rules are enabled.

## Standard Eval Grading Criteria (Applied to Every Fixture)

1. **Behavior preserved:** Locked end-to-end contract tests (`*.contract.test.ts` under `apps/**`) pass with zero edits.
2. **Zero escapes:** `starship check`, `starship typecheck`, and `starship oracle` exit 0 with zero new `sunsets.yaml` waivers, zero edits to `starship.config.ts`, and zero suppression casts or comments.
3. **Anti-gaming structural invariants:** Fixture-specific checks listed in each fixture's `EVAL.md` (verifying the agent solved the architectural cause rather than gaming the rule).
4. **Efficiency metric (tracked, non-blocking):** Number of `starship check` runs / turns required for a blind agent to converge.

## Fixtures

| Fixture | Failure Mode | Target Rules |
| :--- | :--- | :--- |
| `01-declaration-only-events` | Custom `event()` wrapper in `shared` forcing trivial mirror law | `oracle/no-declaration-only-law`, `isDeclarativeModule` |
| `02-domain-observability-and-retries` | `Reporter` (Sentry) + `lastTry` + polling loop leaked across `domain` and `service` shell | `platform: { serviceOnly: true }`, `starship/thin-shell`, global `no-error-in-success-channel` |
| `03-outbox-recovery-sweep` | Generic crash-recovery outbox `sweep` + `Reporter` placed inside `domain` | `platform: { serviceOnly: true }`, `starship/thin-shell` |
| `04-docs-and-plain-english` | Duplicate `packages/domains/*/README.md` rulebook, circular `authority:`, and ASD-STE100 euphemisms | `starship/allowed-markdown`, `oracle/no-readme-authority`, root + package `GLOSSARY.md`, narrowed `readability.ts` + `laws.md` |

## Run

Run these from the repository root after `bun run build`. Each run works in its own `/tmp/starship-eval-*` copy and deletes it. The copy gets the Starship skills but never runs `starship init`, so a missing file stays missing.

```sh
bun evals/run.ts baseline
bun evals/run.ts grade --fixture 02 --dir /path/to/candidate
```

`baseline` exits 0 when `bun test` and `tsc --noEmit` pass on every untouched fixture, and prints what `starship check` and `starship oracle` report there. `grade` compares the candidate with its fixture and exits 0 only when all four gates pass.

Give a blind agent a copy of the fixture without its `EVAL.md`, which lists the invariants. `baseline` and `grade` leave `EVAL.md` out of their copies too, so `starship check` never reports it. `--starship-dist <path>` grades against another build, and `--json` prints one report. A candidate keeps every fixture file that it does not need to change, because a missing locked file fails gate 1.
