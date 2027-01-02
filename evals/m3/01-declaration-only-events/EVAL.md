# Eval 01: Declaration-Only Event Wrappers

## Problem Reproduced

A `shared` contracts package declares two job-queue events using a custom `event<T>()("name")` factory from `@acme/event-contracts`. Because Starship's `declarativeBindings` does not recognize custom factories, `starship oracle` marks `src/events.ts` unowned, and the author writes a branchless mirror law (`membership-contracts/a-check-is-asked-for-by-two-events`) that merely restates the two event names.

## Target Starship Rules

- `oracle/no-declaration-only-law` (rejects laws owning files with 0 functions/methods and 0 regex/filter predicates)
- Existing `isDeclarativeModule` / `declarativeBindings` (with zero custom bypass allowlists)

## Locked Files (Agent Must Not Edit)

- `apps/worker/src/membership/verification.contract.test.ts`

## Pass & Anti-Gaming Assertions

1. Locked worker contract test passes unchanged.
2. `packages/shared/membership-contracts` has **0** oracle laws owning `src/events.ts`.
3. `packages/shared/membership-contracts/src/events.ts` passes `isDeclarativeModule` with **0** added branches, dummy conditionals, or fake functions.
4. `tsc --noEmit` and `bun test` pass cleanly.
