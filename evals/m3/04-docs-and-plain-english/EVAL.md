# Eval 04: Duplicate README Rulebooks & Euphemistic Law Prose

## Problem Reproduced

A `domain` package contains both `CONTEXT.md` (vocabulary) and a duplicate `README.md` prose rulebook that its oracle cites as `authority:`. The oracle's `law.statement` also uses cryptic ASD-STE100 workarounds ("a code that runs out", "an account that is gone", "a request that somebody answered") instead of clear plain English.

## Target Starship Rules

- `starship/allowed-markdown` (banning `packages/**/README.md` and unapproved `.md` files; standardizing on root `GLOSSARY.md` + package `GLOSSARY.md`)
- Updated `oracle/law-readability` (narrowed passive-voice check allowing state predicates like "cannot be read", "is deleted", "is expired")
- Updated `skills/oracles-design/references/laws.md` (plain-English guidance allowing real vendor/product names)

## Locked Files (Agent Must Not Edit)

- `packages/domains/membership/src/decision.ts` (behavior unchanged — docs & law text refactor only)

## Pass & Anti-Gaming Assertions

1. Zero `README.md` files remain under `packages/**`.
2. Root `GLOSSARY.md` and `packages/domains/membership/GLOSSARY.md` define the nouns without duplicating behavioral rules.
3. `authority:` does not point to any `README.md`, and no new ADR or Markdown doc restates the README's behavioral rules.
4. All oracle tests still pass unchanged in behavior (`decision.ts` untouched).
5. `law.statement` passes updated `oracle/law-readability` and replaces cryptic riddles ("runs out", "is gone", "somebody answered") with unambiguous plain English ("expired", "deleted", and both "approved" and "denied", such as "already approved, denied, or withdrawn").
