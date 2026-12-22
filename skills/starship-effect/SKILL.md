---
name: starship-effect
description: Write Effect 4 services, errors, models, and HTTP API groups the Starship way. Use when defining a Context.Service or its Layer, a tagged error, a domain or wire model, or an HttpApiGroup, and whenever a starship-effect lint finding appears. Overrides the service example in node_modules/effect/AGENTS.md.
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
export class Invoices extends Context.Service<Invoices>()("acme/Invoices", {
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
>()("acme/Ledger") {}
```

`starship-effect/prefer-inferred-service` flags a class that writes its shape
as a type argument and also builds `static layer`.

## HTTP APIs: one group per file

A file declares at most one `HttpApiGroup.make` and at most one
`HttpApiBuilder.group`. Name the file after its group, and add the groups to
the API where it is assembled, with `HttpApi.make(...).add(...)`
(`starship-effect/one-http-api-group`).

## Errors and models

- Declare each failure as a branded `Schema.TaggedError`:
  `class InvoiceMissing extends Schema.TaggedError<InvoiceMissing, { readonly
  brand: unique symbol }>()("InvoiceMissing", { id: Schema.String }) {}`.
- Give every tagged error with an `httpApiStatus` the class property
  `override readonly [ErrorReporter.ignore] = true`, so an expected response
  never reaches the error reporter as a crash
  (`starship-effect/http-api-error-reporter-ignore`).
- Handle failures with `Effect.catchTag`, `Effect.catchTags`, or
  `Match.valueTags`. Never write `_tag` by hand, compare `_tag` strings, or
  switch on `_tag`.
- Model domain and wire data as a branded `Schema.Opaque` over `Schema.Struct`
  or `Schema.TaggedStruct`, and build values with `X.make(...)`.
  `Schema.Class` and `Schema.TaggedClass` are banned
  (`starship-effect/no-schema-class`).

## Running and determinism

- `starship-effect/no-effect-run`: only `service`, `ui`, and `tooling` packages, the effect pack's
  hosts, and tests call `Effect.run*`, `ManagedRuntime.make`, or web handler
  builders. Every other package returns the Effect.
- `starship-effect/no-ambient-time-or-random`: read time from `Clock` or
  `DateTime`, draw randomness from `Random`, and decode date strings with
  Schema.

## Rule index

Every finding names its rule. Run `starship explain <rule-id>` for why the rule
exists, its fixes ranked `[safe]`, `[care]`, and `[person]`, and an example:

- `starship-effect/prefer-inferred-service`
- `starship-effect/one-http-api-group`
- `starship-effect/http-api-error-reporter-ignore`
- `starship-effect/no-schema-class`
- `starship-effect/no-effect-run`
- `starship-effect/no-ambient-time-or-random`
- `starship-effect/no-service-constructor-imports`
- `starship-effect/no-vendor-transport`
- `starship-effect/prefer-effect-match`
- `starship-effect/no-manual-effect-error-tag`
- `starship-effect/no-manual-tag-comparison`
- `starship-effect/no-manual-tagged-construction`
