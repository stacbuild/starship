# Eval 03: Outbox Crash-Recovery Sweep in Domain

## Problem Reproduced

A `domain` package (`@acme/membership`) contains a generic crash-recovery outbox `sweep` helper (`src/recovery.ts`) that catches per-item failures, logs warnings, and calls `@acme/observability` (`Reporter.exception`), causing domain oracles to own generic outbox-sweep error reporting.

## Target Starship Rules

- `platform: { serviceOnly: true }` on `@acme/observability` and `@acme/worker-runtime`
- `starship/thin-shell` on `apps/worker/src/**`

## Locked Files (Agent Must Not Edit)

- `apps/worker/src/membership/recovery.contract.test.ts`

## Pass & Anti-Gaming Assertions

1. Locked worker recovery contract test passes unchanged (a failed item is reported once with its `requestId`, leaves later items their turn, and returns accurate `started`/`expired`/`failed` counts).
2. Zero imports of `@acme/observability` in `packages/domains/membership/**`.
3. Zero new reporting/telemetry `Context.Service` ports added inside `packages/domains/membership/**`.
4. Generic `sweep` loop + `Reporter` reporting lives in `packages/platform/worker-runtime/**`, not `packages/domains/membership/**`.
