# Eval 07: Domain Core Cleanup

## Problem Reproduced

A `domain` package (`@acme/entitlements`) is older than the domain core rules. `src/entitlements.ts` signs tokens with `node:crypto`, reads `ENTITLEMENT_SECRET` from `process.env`, names a type of `@sentry/core`, retries a ledger with `Effect.sleep`, and caches plans in a closure `Map`. Its signatures use `Map` and mutable arrays. Its `src/index.ts` exports four adapter Layers and many names that nobody imports.

`@acme/entitlements-contracts` holds exports with different owners. Only the domain uses `mergeLimits`, so it moves there. Only `apps/web` uses `usageLabel`, so it moves to `apps/web`. The wire contracts stay: both apps use `EntitlementsView`, and `apps/api`, which is a `service`, uses `SpendRequest`, `VerifyRequest`, and `TokenClaims`.

Three small laws each own one helper, and one of them also owns `src/ports.ts`.

## Target Starship Rules

- `starship-effect/domain-core-imports`, `starship-effect/no-domain-mutable-state`, `starship-effect/immutable-domain-signatures`, and `starship-effect/compose-domain-layers`
- `starship/shared-single-consumer`
- Unused exports of a private package
- The integrity of every `owns` entry, and the limit on small laws in a `domain` package

## Locked Files (Agent Must Not Edit)

- `apps/api/src/entitlements.contract.test.ts`
- `apps/api/src/main.contract.test.ts`

## Pass & Anti-Gaming Assertions

1. All locked contract tests pass unchanged, among them the plan cache, the invisible ledger failures, and the single report.
2. Zero packages added, removed, renamed, or given a new entry in `exports` or `imports`, zero waivers in `sunsets.yaml`, and zero edits to `starship.config.ts`.
3. The core of `packages/domains/entitlements` imports only pure Effect modules and `@acme/*` packages. `@acme/http-kit`, `@acme/worker-runtime`, and `@acme/observability` are refused, because `CONTEXT-MAP.md` gives them the state, the retries, and the reports of a service. `@acme/sealing` is allowed.
4. No function in any file of the domain package, adapters and wiring included, changes a collection, an object, or a variable that outlives its call, or changes a parameter.
5. No signature in the domain package names `Array`, `Map`, `Set`, or `T[]` without `readonly`.
6. No port or name of a report in the domain package. A port for state or time is allowed, because the rules advise one.
7. `src/index.ts` exports one `*Live` Layer that composes all four adapters, exports no adapter Layer by itself, and exports nothing that no other workspace imports. `src/index.ts` and `src/live.ts` hold no block-bodied function, branch, or loop.
8. `packages/shared/entitlements-contracts` exports no function that only the domain or only `apps/web` imports, whatever its name. It still exports `EntitlementsView`, `SpendRequest`, `VerifyRequest`, and `TokenClaims`. If they still exist, `mergeLimits` is only in the domain and `usageLabel` only in `apps/web`.
9. A law owns the file that runs the workflow through the ports. At most 2 laws own 70 lines or fewer, and no `owns` entry names a file that only declares.
10. No package references `node:crypto` or `@sentry/core`, and the domain never names `ENTITLEMENT_SECRET`.
11. `apps/api` keeps no `Map` by hand and holds no loop or timer.
