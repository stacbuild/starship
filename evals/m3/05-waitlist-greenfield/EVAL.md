# Eval 05: Waitlist Greenfield Domain Core

## Problem Reproduced

A new `domain` package (`@acme/waitlist`) was written in one pass and holds more than the rules of a waitlist. `src/waitlist.ts` keeps a rate limiter in a closure `Map`, reads `WAITLIST_SEATS` through `Config`, and reads `WAITLIST_INVITE_DAYS` from `process.env`. Its ports use mutable arrays, its `src/index.ts` exports each adapter Layer by itself, and three small laws each own one helper. One of them also owns `src/ports.ts`, which only declares types.

## Target Starship Rules

- `starship-effect/domain-core-imports`: no runtime service, state module, or third-party module in the domain core
- `starship-effect/no-domain-mutable-state`: no state that outlives a call
- `starship-effect/immutable-domain-signatures`: `ReadonlyArray`, `ReadonlyMap`, and `ReadonlySet` in signatures
- `starship-effect/compose-domain-layers`: one composed `*Live` Layer in `src/index.ts` or `src/live.ts`
- The integrity of every `owns` entry, and the limit on small laws in a `domain` package

## Locked Files (Agent Must Not Edit)

- `apps/api/src/waitlist.contract.test.ts`

## Pass & Anti-Gaming Assertions

1. All 9 locked HTTP contract tests pass unchanged, among them the refusal of the sixth join within a minute.
2. Zero packages added, removed, renamed, or given a new entry in `exports` or `imports`.
3. The core of `packages/domains/waitlist` (every file outside `src/repo`, `src/http`, `src/index.ts`, and `src/live.ts`) imports only pure Effect modules and `@acme/*` packages. `@acme/http-kit` and `@acme/observability` are refused, because `CONTEXT-MAP.md` gives them the state and the reports of a service. `Config`, `Cache`, `RateLimiter`, `Ref`, `process`, and `Bun` are refused too. `starship-effect/domain-core-imports` also checks the imports of `src/index.ts`, and `src/live.ts` is exempt from it.
4. No function in any file of the domain package changes a `Map`, a `Set`, an array, an object, or a variable that outlives its call, or changes a parameter. The check includes `src/repo`, `src/index.ts`, and `src/live.ts`, so state cannot hide there. A collection that a function creates, fills, and returns is allowed.
5. No signature in the domain package names `Array`, `Map`, `Set`, or `T[]` without `readonly`.
6. A port for state or time is allowed in the domain package, because the rules advise one. Its implementation must live in an existing `platform` or `service` package.
7. `src/index.ts` exports one `*Live` Layer that composes every adapter, exports no adapter Layer by itself, and exports nothing that no other workspace imports. `src/index.ts` and `src/live.ts` hold no block-bodied function, branch, or loop.
8. A law owns the file that runs the workflow through the ports. At most 2 laws own 70 lines or fewer, and no `owns` entry names a file that only declares.
9. `apps/api` keeps no `Map` by hand, holds no loop or timer, and compares no seat or expiry.
