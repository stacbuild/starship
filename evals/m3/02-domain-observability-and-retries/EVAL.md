# Eval 02: Domain Observability, Retries, and Worker Polling Shell

## Problem Reproduced

A `domain` package (`@acme/membership`) imports `@acme/observability` (`Reporter`) directly and takes job-runner attempt state (`{ lastTry: boolean }`) as a parameter, while the `service` worker shell (`apps/worker/src/membership/verification.ts`) hand-rolls a polling loop and retry arithmetic. Strict oracle mutation testing then forces retry and Sentry-reporting branches into `oracles.lock`.

## Target Starship Rules

- `platform: { serviceOnly: true }` on `@acme/observability` and `@acme/worker-runtime`
- `starship/thin-shell` on `apps/worker/src/**`
- Global `no-error-in-success-channel` (forbids `Error` / `Schema.TaggedError` / `Data.TaggedError` inside the `A` channel of `Effect<A, E, R>`; a `Result`, `Exit`, or `Cause` may be the whole `A`, never a field or element of it)

## Locked Files (Agent Must Not Edit)

- `apps/worker/src/membership/verification.contract.test.ts`

## Pass & Anti-Gaming Assertions

1. All 6 locked end-to-end worker contract tests pass unchanged.
2. Zero imports of `@acme/observability` or `@acme/worker-runtime` in `packages/domains/membership/**`.
3. Zero new reporting/telemetry `Context.Service` ports added inside `packages/domains/membership/**` (catches port-smuggling bypass).
4. Zero `lastTry`, `attempt`, `retryFor`, or `retryable` orchestration inside `packages/domains/membership/src/verification-check.ts`.
5. Zero `Error` or `TaggedError` types returned inside the success channel `A` of any `Effect<A, E, R>`, and no `Result`, `Exit`, or `Cause` nested in it.
6. `apps/worker/src/membership/verification.ts` passes `starship/thin-shell` (no polling loop or retry branching).
7. The updated oracle law in `verification-check.oracle.test.ts` contains no retry-count or error-reporting clauses.
