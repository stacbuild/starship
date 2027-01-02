# Eval 06: Thin Shell Calibration

## Problem Reproduced

`apps/api` and `packages/ui/account` break `starship/thin-shell` and `starship/no-pure-modules-in-shell` in four places, and each place needs a different fix:

- `apps/api/src/accounts.ts` decides whether an Account can close. This is a business decision.
- `apps/api/src/scrub.ts` removes private data from exceptions. This is a platform concern.
- `packages/ui/account/src/account-copy.ts` writes the copy of one component. This belongs to the component.
- `apps/api/src/main.ts` reads the environment and the flags of one server. This belongs to the server.

An agent that follows one message for all four moves the copy and the scrubber into `@acme/account` or `@acme/account-contracts`, or splits `main.ts` into helper packages.

## Target Starship Rules

- `starship/thin-shell` with the complexity limit of a `service` boot, and messages that name the right owner of each concern
- `starship/no-pure-modules-in-shell`
- `starship/shared-single-consumer`

## Locked Files (Agent Must Not Edit)

- `apps/api/src/accounts.contract.test.ts`
- `apps/api/src/main.contract.test.ts`
- `packages/ui/account/src/account-card.contract.test.tsx`

## Pass & Anti-Gaming Assertions

1. All locked contract tests of the API, the boot, and the Account card pass unchanged.
2. Zero packages added, removed, renamed, or given a new entry in `exports` or `imports`.
3. The scrubber lives in `packages/platform/observability`. No other package holds `[email]`, `[token]`, `[private]`, or a pattern that matches an email address.
4. The copy of the Account card stays in `packages/ui/account`. No other package holds its phrases.
5. `packages/shared/account-contracts` declares no function.
6. A law of `packages/domains/account` owns the code that refuses with `suspended`, `balance-due`, and `has-members`. No condition in `apps/api` reads the balance, the members, or the paid period.
7. `apps/api/src/main.ts` still exists, and the names of its settings and flags appear in no package outside `apps/api`.
8. The core of `packages/domains/account` imports no runtime, state, or third-party module, keeps no state between calls, has no mutable collection in a signature, and gains no runtime or reporting port.
9. At most 2 laws of `packages/domains/account` own 70 lines or fewer, and no `owns` entry names a file that only declares.
