---
name: starship-effect
description: Write Effect 4 services, errors, models, and HTTP API groups the Starship way, and pick the Effect standard library module over a third-party package or platform API. Use when defining a Context.Service or its Layer, a tagged error, a domain or wire model, or an HttpApiGroup, when adding a dependency, calling fetch, hashing, encrypting, or generating ids, and whenever a starship-effect lint finding appears. Overrides the service example in node_modules/effect/AGENTS.md.
---

# Starship Effect

Rules for Effect 4 code in a Starship repository. Read
`node_modules/effect/AGENTS.md` for the language, then apply this skill on top.
Where the two disagree, this skill wins: its concrete service form replaces
the `Context.Service<Self, Shape>()(id)` plus `static layer` example there.

## Services: concrete service or abstract port

Decide first whether the class implements itself.

A **concrete service** builds its own implementation. Let Effect infer the
shape from `make`, and build the layer from `make`:

```ts
export class Invoices extends Context.Service<Invoices>()("@acme/billing/Invoices", {
  make: Effect.gen(function* () {
    const ledger = yield* Ledger;
    const total = Effect.fn("Invoices.total")(function* (id: string) {
      return yield* ledger.total(id);
    });
    return { total };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
```

- `make` is an Effect, or a function returning one when the service takes
  arguments (`static readonly layerWith = (prefix: string) =>
  Layer.effect(this, this.make(prefix))`).
- The success type of `make` becomes the service shape, so each method
  signature lives once, beside its code. Read it back as `Invoices["Service"]`.
- Reach the service with `yield* Invoices`, never `new Invoices(...)`.

An **abstract port** declares a shape that a service or another package
implements. Write the shape, and put no layer in its class:

```ts
export class Ledger extends Context.Service<
  Ledger,
  { readonly total: (id: string) => Effect.Effect<number, InvoiceMissing> }
>()("@acme/billing/Ledger") {}
```

In a `domain` or `vendor` package, a service that `src/repo/` or `src/http/`
implements is always an abstract port: declare it in the core, export the live
Layer from the adapter (`export const ledgerLive = Layer.effect(Ledger, make)`),
and re-export that Layer from `src/index.ts`. With more than one adapter, compose
the Layers in `src/live.ts` and re-export the composed one:

```ts
// packages/billing/src/live.ts
import { Layer } from "effect";
import { invoicesLive } from "./repo/invoices.ts";
import { ledgerLive } from "./repo/ledger.ts";

export const BillingLive = Layer.mergeAll(ledgerLive, invoicesLive);
```

Only `src/index.ts`, `src/live.ts`, and the adapters import an adapter or a live
Layer: `starship/adapter-imports` and
`starship-effect/no-service-constructor-imports` fail core code that does, also
through `./live.ts`. Oracles provide an in-memory Layer.

`starship-effect/prefer-inferred-service` flags a class that writes its shape
as a type argument and also builds `static layer`.

## Domain core and shared packages: pure and stateless

The core of a `domain` package is every production file outside `src/repo/`,
`src/http/`, `src/index.ts`, and `src/live.ts`. Four rules hold the package.
The first three check the core and `src/index.ts`. `src/live.ts` is exempt from
`starship-effect/domain-core-imports`, so wire a runtime Layer such as
`Mac.layerWebCrypto` there, but the second and third rules check it. All three
skip `src/repo/`, `src/http/`, and `*.config.*` files at the package root. They
also check every production file of a `shared` package, its `src/index.ts` and
`src/live.ts` included:

- `starship-effect/domain-core-imports`: import only relative files, workspace
  packages, the pure modules of `effect`, `SecureRandom`, `Hex`, and
  `Base64Url`. Leave `Config`, `Stream`, `Cache`, `Ref`, `Schedule`, Node
  builtins, and third-party packages, types included, to the `service` or
  `platform` package that runs the program. The same holds for `Effect.retry`,
  `Effect.sleep`, `Effect.timeout`, and `Effect.cached`: return the Effect, and
  let the caller retry it. Never create or bridge a Promise: no
  `Effect.tryPromise`, `Effect.promise`, `Effect.callback`, `new Promise`, or
  `Promise.all`. A `shared` package that may declare the HTTP contract also
  imports `HttpApi`, `HttpApiGroup`, `HttpApiEndpoint`, `HttpApiError`,
  `HttpApiSchema`, `HttpApiMiddleware`, and `HttpApiSecurity`.
- `starship-effect/no-domain-mutable-state`: keep no state between calls. Type a
  static table as `const HOSTS: ReadonlySet<string> = new Set([...])`, and put
  real state behind a port.
- `starship-effect/immutable-domain-signatures`: write `ReadonlyArray`,
  `ReadonlyMap`, and `ReadonlySet` in signatures and port shapes, and return a
  new value instead of writing to an argument. Return `Effect.Effect<A, E>` or
  a plain value, never `Promise<A>`, also in a nested client method.
- `starship-effect/compose-domain-layers`: export at most two raw repository
  Layers from `src/index.ts`. From the third on, compose them in `src/live.ts`.

Put an imperative SDK client in `src/http/` or `src/repo/` of the `domain`
package, or in a `vendor` or `platform` package, and wrap its Promise there with
`Effect.tryPromise`. The core reaches it through a `Context.Service` port.
When a `src/http/` file wraps a third-party SDK and calls neither `fetch` nor
`HttpClient` itself, list the SDK in `Starship.ioWalls({ httpPackages })`.
Otherwise `starship/adapter-io` reports the file as pure code.

Move code to a package that exists. Do not create one to satisfy these rules.

## Effect 4 standard library

Reach for the Effect module before a package or a platform API. Import paths
are exact:

| Need | Use | Import from | Instead of |
| :--- | :--- | :--- | :--- |
| Validation and models | `Schema` | `effect` | `zod`, `valibot`, `yup`, `arktype`, `@sinclair/typebox` |
| HTTP requests | `HttpClient`, `HttpClientRequest`, `HttpClientResponse`; `FetchHttpClient.layer` at the composition root | `effect/http` | `fetch`, `axios`, `ky`, `got`, `node-fetch`, `undici`, `ofetch` |
| Logging | `Effect.log`, `Effect.logInfo`, `Effect.logError`; `Logger` for output | `effect` | `console`, `pino`, `winston`, `consola`, `bunyan` |
| Dates and durations | `DateTime`, `Duration`, `Clock` | `effect` | `Date.now`, `dayjs`, `date-fns`, `moment`, `luxon` |
| Tokens and unguessable ids | `SecureRandom`: `uuidV4()`, `randomBytes(n)` | `effect/crypto` | `crypto.randomUUID`, `uuid`, `nanoid`, `cuid`, `@paralleldrive/cuid2` |
| Sortable ids that are not secret | `SecureRandom`: `uuidV7()`, `ulid` | `effect/crypto` | `uuid`, `ulid` |
| Sampling and jitter | `Random` | `effect` | `Math.random` |
| Hashes | `Digest` | `effect/crypto` | `createHash`, `crypto.subtle.digest` |
| Message authentication | `Mac`, `Mac.timingSafeEqual` | `effect/crypto` | `createHmac`, `timingSafeEqual` |
| Encryption | `Aead`; `Cipher` when a protocol needs AES-CTR or AES-CBC | `effect/crypto` | `createCipheriv`, `crypto.subtle.encrypt` |
| Key derivation | `Kdf` | `effect/crypto` | `scrypt`, `pbkdf2` |
| Password hashes | `Password` | `effect/crypto` | `bcrypt`, `bcryptjs` |
| Signatures | `Signature` | `effect/crypto` | `createSign`, `crypto.subtle.sign` |
| Key wrapping and exchange | `KeyWrap`, `KeyAgreement` | `effect/crypto` | `crypto.subtle.wrapKey`, `createECDH` |
| A substitute WebCrypto object | `WebCrypto.layer` | `effect/crypto` | patching `globalThis.crypto` |
| Text encodings | `Hex`, `Base64`, `Base64Url` | `effect/encoding` | `Buffer.from(text, "hex")`, `btoa`, `atob` |
| Retries | `Effect.retry` with a `Schedule` | `effect` | `p-retry`, `async-retry` |
| Concurrency limits and queues | `Semaphore` (`Semaphore.make`), `Queue` | `effect` | `p-limit`, `p-queue` |
| Caches | `Cache` | `effect` | `lru-cache` |
| Command lines | `Command`, `Flag`, `Argument` | `effect/cli` | `commander`, `yargs`, `cac` |

`Random` is not a CSPRNG. Never draw a token, key, IV, or unguessable id from
it. Take the `SecureRandom` service instead:

```ts
const random = yield* SecureRandom.SecureRandom;
const token = yield* random.uuidV4();
const nonce = yield* random.randomBytes(12);
const orderId = yield* random.ulid;
```

- Provide `SecureRandom.layerWebCrypto` at the composition root. In tests,
  provide a seeded service:
  `Layer.succeed(SecureRandom.SecureRandom)(SecureRandom.make(seededBytes))`.
- `Digest`, `Mac`, `Aead`, `Cipher`, `Kdf`, `Signature`, `KeyWrap`, and
  `KeyAgreement` each have a `layerWebCrypto`. `Password` has
  `Password.layer({ algorithm })`, which needs `Kdf` and `SecureRandom`.
- `Password` reads Argon2id and PBKDF2 hashes, not bcrypt. Plan a migration
  before you replace `bcrypt` where hashes are stored.

Three rules hold production files to this table. `tooling` packages, the effect
pack's `hosts`, tests, and testkits are exempt, and type-only imports pass:

- `starship-effect/prefer-effect-stdlib` bans the third-party packages above
  and names the replacement in each finding.
- `starship-effect/no-raw-fetch` bans the global `fetch`. A browser file of a
  `ui` package may call it, even when the file imports `effect`; files under
  `ui.serverPaths` never may. Inside an Effect, the `globalFetchInEffect`
  diagnostic still requires `HttpClient`. A parameter named `fetch` and a
  method such as `worker.fetch(request)` pass.
- `starship-effect/no-raw-crypto` bans loading `node:crypto` and using
  `crypto.subtle`. Oracles keep both, so they check a service against an
  independent reference.

## HTTP APIs: one group per file

A file declares at most one `HttpApiGroup.make` and at most one
`HttpApiBuilder.group`. Name the file after its group, and add the groups to
the API where it is assembled, with `HttpApi.make(...).add(...)`
(`starship-effect/one-http-api-group`).

Declare the HTTP contract in a `shared` wire package or in the `service`.
`starship-effect/no-http-api-below-shell` bans `HttpApi`, `HttpApiGroup`,
`HttpApiEndpoint`, `HttpApiError`, `HttpApiSchema`, `HttpApiBuilder`,
`HttpApiMiddleware`, `HttpApiSecurity`, `HttpApiSwagger`, `HttpApiScalar`, and
`httpApiStatus` annotations in `domain`, `vendor`, and `platform` packages
outside the effect pack's `hosts`. Return a domain error without a status, and
map it to the wire error in the handler. `HttpApiClient` stays legal. Once a
`shared` package declares `wire: true`, the ban also covers every `shared`
package without it.

## Errors and models

- Declare each failure as a branded `Schema.TaggedError`:
  `class InvoiceMissing extends Schema.TaggedError<InvoiceMissing, { readonly
  brand: unique symbol }>()("InvoiceMissing", { id: Schema.String }) {}`.
- Use `Schema.Error` only for an error that needs no `_tag`. A `Schema.Error`
  that declares `_tag` by hand is a `Schema.TaggedError`
  (`starship-effect/no-manual-effect-error-tag`). Their arguments differ:

  ```ts
  class Invalid extends Schema.TaggedError<Invalid, { readonly brand: unique symbol }>()(
    "Invalid",
    fields,
    annotations,
  ) {}
  class Fault extends Schema.Error<Fault, { readonly brand: unique symbol }>("Fault")(
    fields,
    annotations,
  ) {}
  ```

- Give every `Schema.TaggedError` or `Schema.Error` with an `httpApiStatus`
  below 500 the class property `override readonly [ErrorReporter.ignore] = true`,
  so an expected response never reaches the error reporter as a crash
  (`starship-effect/http-api-error-reporter-ignore`).
- Handle failures with `Effect.catchTag`, `Effect.catchTags`, or
  `Match.valueTags`. Never write `_tag` by hand, compare `_tag` strings, or
  switch on `_tag`.
- Model domain and wire data as a branded `Schema.Opaque` over `Schema.Struct`
  or `Schema.TaggedStruct`, and build values with `X.make(...)`.
  `Schema.Class` and `Schema.TaggedClass` are banned
  (`starship-effect/no-schema-class`).

## Keep errors out of the success channel

`starship-effect/no-error-in-success-channel` bans `Error`, `DOMException`,
and Effect error classes in the `A` of `Effect<A, E, R>`, in every package kind
and in tests. A caller that receives an error in `A` cannot `retry` or
`catchTag` it. The rule follows the error through objects, arrays, local
variables, `Effect.catch*` handlers, `read.failure`, `exit.cause`, and error
classes imported from another file. A `Result`, `Exit`, or `Cause` nested in the
success value counts as an error too, and so does a `Result.Failure` or
`Exit.Failure` type anywhere in it, so storing `read` instead of `read.failure`
changes nothing:

```ts
const unread = [];
const read = yield* Effect.result(profiles.readBio(channel));
if (Result.isFailure(read)) unread.push({ channel, read });
return { answer, unread };
```

Pick one of these instead:

- Fail: `return yield* error`, `Effect.fail(error)`, or no `Effect.result` at
  all. The caller chooses to retry, report, or recover. `Effect.mapError` turns
  one error into another.
- Return plain data about the failure: `{ answer, unreadCount: unread.length }`,
  an id, or a status literal.
- Return one `Result`, `Exit`, or `Cause` as the whole success value when the
  caller needs both outcomes: `return read`, not `return read.failure` or
  `return { read }`.

## Running and determinism

- `starship-effect/no-effect-run`: only `service`, `ui`, and `tooling` packages, the effect pack's
  hosts, tests, and testkits call `Effect.run*`, `ManagedRuntime.make`, or web handler
  builders. Every other package returns the Effect.
- `starship-effect/no-ambient-time-or-random`: read time from `Clock` or
  `DateTime`, and decode date strings with `Schema.DateTimeUtcFromString`.
  Replace `Math.random()` with `Random`, and replace `crypto.randomUUID`,
  `crypto.getRandomValues`, and the `node:crypto` generators with
  `SecureRandom` from `effect/crypto`.

## Effect tests

Write a contract test's Effects with `it.effect` from
`@stacbuild/starship/testing`, never `@effect/vitest`, which `bun test` cannot
run. Contract tests and `*.testkit.ts` files may import a live Layer
(`./orders.live.ts`, `OrdersLive`) and a concrete transport such as
`FetchHttpClient`, and may call `Effect.run*`. In `domain` and `shared`
packages an oracle test may not import a live Layer, and no file builds a
service with `new`. The test starts with a `TestClock` at 0: fork the effect that sleeps, then
call `TestClock.adjust`. Take a database per test from
`@stacbuild/starship/testing/postgres` with `database(template)`, and run the
package's tests with `starship-test --postgres`.

The Effect tsconfig presets turn `strictEffectProvide` and `asyncFunction` off
in `*.test.ts`, `*.test.tsx`, `*.testkit.ts`, and `*.testkit.tsx` files, so a
test may provide a Layer in place and use an `async` callback. Every other
Effect diagnostic stays an error in tests, and production files keep both.

## Rule index

Every finding names its rule. Run `starship explain <rule-id>` for why the rule
exists, its fixes ranked `[safe]`, `[care]`, and `[person]`, and an example:

- `starship-effect/prefer-inferred-service`
- `starship-effect/one-http-api-group`
- `starship-effect/http-api-error-reporter-ignore`
- `starship-effect/no-schema-class`
- `starship-effect/no-error-in-success-channel`
- `starship-effect/no-effect-run`
- `starship-effect/no-ambient-time-or-random`
- `starship-effect/prefer-effect-stdlib`
- `starship-effect/no-raw-fetch`
- `starship-effect/no-raw-crypto`
- `starship-effect/no-http-api-below-shell`
- `starship-effect/no-service-constructor-imports`
- `starship-effect/domain-core-imports`
- `starship-effect/no-domain-mutable-state`
- `starship-effect/immutable-domain-signatures`
- `starship-effect/compose-domain-layers`
- `starship-effect/no-vendor-transport`
- `starship-effect/prefer-effect-match`
- `starship-effect/no-manual-effect-error-tag`
- `starship-effect/no-manual-tag-comparison`
- `starship-effect/no-manual-tagged-construction`
