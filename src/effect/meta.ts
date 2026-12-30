import { Function, Predicate } from "effect";
import { DOMAIN_RULE_META } from "./domain-meta.ts";

export type EffectFixSafety = "safe" | "care" | "person";

export type EffectFixWay = {
  readonly safety: EffectFixSafety;
  readonly text: string;
};

export type EffectRuleMeta = {
  readonly id: string;
  readonly why: string;
  readonly ways: readonly [EffectFixWay, ...Array<EffectFixWay>];
  readonly example?: { readonly finding: string; readonly fixed: string };
};

export type AmbientRead = "time" | "parse" | "random" | "crypto-random";

export const AMBIENT_WAYS = {
  time: { safety: "safe", text: "Read time from Clock or DateTime.now." },
  parse: {
    safety: "safe",
    text: "Parse dates with DateTime.make, or decode date strings at the boundary with Schema.DateTimeUtcFromString.",
  },
  random: {
    safety: "safe",
    text: "Draw the non-cryptographic randomness Math.random() gave from Random, which tests seed with Random.withSeed.",
  },
  "crypto-random": {
    safety: "safe",
    text: "Take SecureRandom from effect/crypto: `yield* SecureRandom.SecureRandom`, then `uuidV4()`, `randomBytes(n)`, or `ulid`, provided by SecureRandom.layerWebCrypto or, in tests, a Layer over a seeded SecureRandom.make. Random from effect is not cryptographically secure, so never use it for tokens, keys, or unguessable ids.",
  },
} satisfies Readonly<Record<AmbientRead, EffectFixWay>>;

export const SCHEMA_ERROR_TAG_WAY: EffectFixWay = {
  safety: "safe",
  text: 'Extend Schema.TaggedError instead, `class X extends Schema.TaggedError<X, { readonly brand: unique symbol }>()("X", fields, annotations) {}`, and drop the _tag field.',
};

export const EFFECT_RULE_META = {
  "starship-effect/no-manual-effect-error-tag": {
    id: "starship-effect/no-manual-effect-error-tag",
    why: "Schema.TaggedError and Data.TaggedError own the _tag, so a hand-written one can only drift from the class name. Schema.Error defines no _tag, so a Schema.Error that declares one is a Schema.TaggedError written by hand.",
    ways: [
      { safety: "safe", text: "Delete the _tag field and let the tagged base class define it." },
      SCHEMA_ERROR_TAG_WAY,
      { safety: "care", text: "Turn the `extends Error` class into a Schema.TaggedError." },
    ],
    example: {
      finding: 'class Missing extends Error { readonly _tag = "Missing" }',
      fixed:
        'class Missing extends Schema.TaggedError<Missing, { readonly brand: unique symbol }>()("Missing", {}) {}',
    },
  },
  "starship-effect/no-manual-tag-comparison": {
    id: "starship-effect/no-manual-tag-comparison",
    why: "Effect's tag-aware combinators narrow the type and stay exhaustive; comparing _tag strings by hand does neither.",
    ways: [
      {
        safety: "safe",
        text: "Use Effect.catchTag, Match.valueTags, Schema.is, or Predicate.isTagged.",
      },
    ],
    example: {
      finding: 'if (error._tag === "Missing")',
      fixed: 'Effect.catchTag("Missing", () => fallback)',
    },
  },
  "starship-effect/no-manual-tagged-construction": {
    id: "starship-effect/no-manual-tagged-construction",
    why: "Tagged values built by hand skip their schema and constructor, so they can carry fields the type never allows.",
    ways: [
      {
        safety: "safe",
        text: "Construct the value with its TaggedError, TaggedClass, Option, or Result constructor.",
      },
    ],
    example: {
      finding: 'Effect.fail({ _tag: "Missing" } as const)',
      fixed: "Effect.fail(Missing.make())",
    },
  },
  "starship-effect/no-service-constructor-imports": {
    id: "starship-effect/no-service-constructor-imports",
    why: "Services arrive through Layers, so deterministic packages name only the service tag and the service chooses the live implementation. Contract tests and testkits may import a live Layer, because they check the real adapter. The wiring files src/index.* and src/live.* of a domain or vendor package may import their own Layers from ./repo/*, ./http/*, and ./live*, because they only compose and export them. Oracle tests may not, and `new` on a service class stays banned everywhere.",
    ways: [
      { safety: "safe", text: "Access the service with `yield* Service` instead of `new`." },
      {
        safety: "care",
        text: "Import the service tag, and provide the live Layer in the service package. Compose a package's own live Layers in its src/live.ts or src/index.ts.",
      },
    ],
    example: {
      finding: 'import { MailerLive } from "./mailer.live.ts"',
      fixed: "yield* Mailer, with Mailer.layer provided by the service package",
    },
  },
  "starship-effect/prefer-effect-match": {
    id: "starship-effect/prefer-effect-match",
    why: "Match and catchTags check every case at compile time; a switch on _tag silently misses new variants.",
    ways: [{ safety: "safe", text: "Use Match.valueTags, Match.typeTags, or Effect.catchTags." }],
    example: {
      finding: "switch (event._tag) { ... }",
      fixed: "Match.valueTags(event, { Created: ..., Deleted: ... })",
    },
  },
  "starship-effect/no-schema-class": {
    id: "starship-effect/no-schema-class",
    why: "Schema.Class and Schema.TaggedClass decode into class instances that spread, compare, and serialize unlike the plain values every other schema yields; Schema.Opaque over a Struct keeps a nominal type on plain data. Errors keep Schema.TaggedError.",
    ways: [
      {
        safety: "safe",
        text: "Declare `class X extends Schema.Opaque<X, { readonly brand: unique symbol }>()(Schema.Struct({ ... })) {}` with the same fields.",
      },
      {
        safety: "care",
        text: "Wrap a Schema.TaggedStruct in Schema.Opaque for a tagged value, and build values with `X.make(...)` instead of `new X(...)`.",
      },
    ],
    example: {
      finding: 'class Pulse extends Schema.Class<Pulse>("Pulse")({ at: Schema.Finite }) {}',
      fixed:
        "class Pulse extends Schema.Opaque<Pulse, { readonly brand: unique symbol }>()(Schema.Struct({ at: Schema.Finite })) {}",
    },
  },
  "starship-effect/no-error-in-success-channel": {
    id: "starship-effect/no-error-in-success-channel",
    why: "An error in the success channel A of Effect<A, E, R> hides a failure from the type checker: retry, catchTag, and the error reporter read only E, so each caller has to inspect the value to learn that the call failed. The rule reads Effect.Effect and Effect.fn.Return annotations, Effect.succeed, and the returns of Effect.gen, Effect.fn, and Effect.fnUntraced. It follows errors through objects, arrays, local variables, Effect.catch* handlers, the `.failure` of a Result, the `.cause` of an Exit, and error classes imported from the repository. A Result, Exit, or Cause may be the whole success value, because the type then states both outcomes to the caller. Nested in an object, array, tuple, Record, or Option it hides the failure again, so the rule rejects it there, and it rejects `Result.Failure` and `Exit.Failure` types everywhere.",
    ways: [
      {
        safety: "care",
        text: "Fail with the error, `return yield* error` or `Effect.fail(error)`, so it stays in E and the caller chooses to retry, report, or recover.",
      },
      {
        safety: "care",
        text: "Return plain data about the failure, such as a count, an id, or a status literal.",
      },
      {
        safety: "care",
        text: "Return the Result from Effect.result, or the Exit from Effect.exit, as the whole success value when the caller needs both outcomes: `return read`, never `return { read }`.",
      },
    ],
    example: {
      finding:
        "const read = yield* Effect.result(readBio(channel)); return { bio: null, failure: Result.isFailure(read) ? read.failure : null }",
      fixed: "return { bio: yield* readBio(channel) }",
    },
  },
  "starship-effect/no-effect-run": {
    id: "starship-effect/no-effect-run",
    why: "Only composition roots, Effect hosts, tooling, and tests run Effects, so every other package returns a value the caller can compose, retry, and test.",
    ways: [
      { safety: "safe", text: "Return the Effect and let the service or ui package run it." },
      {
        safety: "person",
        text: "Ask the owner to list the package under the effect pack's hosts.",
      },
    ],
    example: {
      finding: "Effect.runPromise(program) in @acme/orders",
      fixed: "@acme/orders returns program, and @acme/api runs it",
    },
  },
  "starship-effect/no-vendor-transport": {
    id: "starship-effect/no-vendor-transport",
    why: "Vendor clients depend on HttpClient.HttpClient, so the service package picks the transport and tests swap it for a fake.",
    ways: [
      {
        safety: "safe",
        text: "Depend on HttpClient.HttpClient and let the service package provide the transport Layer.",
      },
    ],
    example: {
      finding: 'import { FetchHttpClient } from "effect/http"',
      fixed:
        "yield* HttpClient.HttpClient, with FetchHttpClient.layer provided by the service package",
    },
  },
  "starship-effect/no-ambient-time-or-random": {
    id: "starship-effect/no-ambient-time-or-random",
    why: "Domain, shared, vendor, and non-host platform packages read time and randomness from Effect services, so TestClock and seeded tests control them. The rule bans new Date(), Date.now(), Math.random(), crypto.randomUUID, crypto.getRandomValues, crypto.subtle.generateKey, and the node:crypto random and key generators (randomBytes, randomUUID, randomInt, randomFill, generateKey, generateKeyPair, generatePrime), in tests too. Outside tests it also bans Date.parse and new Date(string), whose lenient parser accepts engine-specific formats. Random from effect replaces only Math.random(): it is not cryptographically secure, so tokens, keys, IVs, and unguessable ids come from SecureRandom in effect/crypto. starship-effect/no-raw-crypto bans the rest of node:crypto and crypto.subtle in production files.",
    ways: [
      AMBIENT_WAYS.time,
      AMBIENT_WAYS.parse,
      AMBIENT_WAYS.random,
      AMBIENT_WAYS["crypto-random"],
      {
        safety: "care",
        text: "Generate keys with generateKey on Mac, Aead, Cipher, or KeyWrap, and key pairs with generateKeyPair on Signature, KeyAgreement, or KeyWrap, all from effect/crypto.",
      },
      {
        safety: "care",
        text: "Build fixed dates from epoch milliseconds with new Date(ms).",
      },
      {
        safety: "person",
        text: "Ask the owner to list a runtime platform package under the effect pack's hosts.",
      },
    ],
    example: {
      finding: "const token = crypto.randomUUID()",
      fixed:
        "const random = yield* SecureRandom.SecureRandom; const token = yield* random.uuidV4()",
    },
  },
  "starship-effect/prefer-inferred-service": {
    id: "starship-effect/prefer-inferred-service",
    why: "A concrete service that writes its shape as a type argument and builds it in `static layer` states every method signature twice; Effect 4's `Context.Service<Self>()(id, { make })` infers the shape from `make`, so the signatures live once, beside their code. An abstract port, `Context.Service<Port, Shape>()(id)` with no layer in its class, keeps the written shape because a composition root provides its implementation.",
    ways: [
      {
        safety: "safe",
        text: "Declare `class X extends Context.Service<X>()(id, { make })` with the Effect that builds the service as `make`, and write `static readonly layer = Layer.effect(this, this.make)`.",
      },
      {
        safety: "care",
        text: "Keep the written shape and move the layer to the service or a vendor package when the class is a port that other packages implement.",
      },
    ],
    example: {
      finding:
        'class Invoices extends Context.Service<Invoices, { total: ... }>()("@acme/billing/Invoices") { static readonly layer = Layer.effect(Invoices, make) }',
      fixed:
        'class Invoices extends Context.Service<Invoices>()("@acme/billing/Invoices", { make }) { static readonly layer = Layer.effect(this, this.make) }',
    },
  },
  "starship-effect/one-http-api-group": {
    id: "starship-effect/one-http-api-group",
    why: "One HttpApiGroup per file keeps each group's endpoints, schemas, and handlers together, so a change to one group touches one file and no file grows into a grab bag of unrelated endpoints.",
    ways: [
      {
        safety: "care",
        text: "Move each extra HttpApiGroup.make into its own file named after the group, and add the groups to the API with HttpApi.make(...).add(...).",
      },
      {
        safety: "care",
        text: "Move each extra HttpApiBuilder.group into a handler file named after its group, and merge the group layers where the service package builds the API.",
      },
    ],
    example: {
      finding: "src/api.ts declares the Orders and Refunds groups",
      fixed:
        "src/orders-api.ts declares Orders, src/refunds-api.ts declares Refunds, and src/api.ts adds both",
    },
  },
  "starship-effect/http-api-error-reporter-ignore": {
    id: "starship-effect/http-api-error-reporter-ignore",
    why: "A Schema.TaggedError or Schema.Error with an httpApiStatus below 500 is an expected client response, such as a 404 or a 409. Without `[ErrorReporter.ignore] = true`, Effect hands it to the error reporter, so normal refusals page people and bury real faults. Errors with a 5xx status stay up to the service so server faults can still report.",
    ways: [
      {
        safety: "safe",
        text: "Add `override readonly [ErrorReporter.ignore] = true;` to the class body and import ErrorReporter from effect.",
      },
      {
        safety: "care",
        text: "Remove httpApiStatus from an error no endpoint returns, so it stays a reported fault.",
      },
    ],
    example: {
      finding:
        'class Missing extends Schema.TaggedError<Missing, { readonly brand: unique symbol }>()("Missing", {}, { httpApiStatus: 404 }) {}',
      fixed:
        'class Missing extends Schema.TaggedError<Missing, { readonly brand: unique symbol }>()("Missing", {}, { httpApiStatus: 404 }) { override readonly [ErrorReporter.ignore] = true; }',
    },
  },
  "starship-effect/no-raw-crypto": {
    id: "starship-effect/no-raw-crypto",
    why: "effect/crypto wraps WebCrypto in services with typed errors and Layers, so tests inject a double and one composition root picks the implementation. The rule bans loading node:crypto and any use of crypto.subtle in production files outside tooling packages and the effect pack's hosts. Tests and testkits keep both, so an oracle can check a service against an independent reference. Type-only imports pass.",
    ways: [
      {
        safety: "care",
        text: "Use the effect/crypto service for the job (Digest, Mac, Aead, Cipher, Kdf, Password, Signature, KeyWrap, KeyAgreement, or SecureRandom), and provide its layerWebCrypto at the composition root (Password.layer for Password) and an injected Layer in tests.",
      },
      {
        safety: "care",
        text: "Replace timingSafeEqual with Mac.timingSafeEqual, or check a tag with the Mac service's verify.",
      },
      {
        safety: "person",
        text: "Ask the owner to list a runtime package under the effect pack's hosts.",
      },
    ],
    example: {
      finding: 'createHash("sha256").update(bytes).digest("hex")',
      fixed:
        "const digest = yield* Digest.Digest; const hex = yield* digest.digestHex(Digest.sha256, bytes)",
    },
  },
  "starship-effect/no-raw-fetch": {
    id: "starship-effect/no-raw-fetch",
    why: "HttpClient returns an Effect with typed errors, interruption, retries, and tracing, and tests swap its Layer; the global fetch gives none of that. The rule bans the global fetch in production files outside tooling packages and the effect pack's hosts. A browser file of a ui package may call fetch, even when it imports effect; a server file (ui.serverPaths) may not. Local bindings named fetch and methods such as worker.fetch(request) pass.",
    ways: [
      {
        safety: "care",
        text: "Call HttpClient.HttpClient from effect/http, and provide FetchHttpClient.layer at the composition root.",
      },
      {
        safety: "person",
        text: "Ask the owner to list a runtime package under the effect pack's hosts.",
      },
    ],
    example: {
      finding: "Effect.tryPromise(() => fetch(url))",
      fixed: "const client = yield* HttpClient.HttpClient; const response = yield* client.get(url)",
    },
  },
  "starship-effect/prefer-effect-stdlib": {
    id: "starship-effect/prefer-effect-stdlib",
    why: "Effect 4 ships schemas, an HTTP client, logging, dates, secure ids, retries, concurrency limits, caches, password hashing, and a CLI parser. A second library for the same job adds a dependency whose errors, time, and randomness no Layer controls. The rule bans value imports of those packages in production files outside tooling packages and the effect pack's hosts, and each finding names the replacement. Type-only imports pass.",
    ways: [
      {
        safety: "care",
        text: "Replace the package with the Effect module the finding names, then remove the dependency.",
      },
      {
        safety: "person",
        text: "Ask the owner before you replace bcrypt: Password verifies Argon2id and PBKDF2 hashes only, so stored bcrypt hashes need a migration.",
      },
    ],
    example: {
      finding: 'import { z } from "zod"',
      fixed: 'import { Schema } from "effect"',
    },
  },
  "starship-effect/no-http-api-below-shell": {
    id: "starship-effect/no-http-api-below-shell",
    why: "Domain, vendor, and platform packages stay transport-neutral, so the same logic serves a queue, a CLI, or another API. The rule bans HttpApi declarations and httpApiStatus error annotations there, outside the effect pack's hosts. Once any workspace declares `wire: true`, it also covers shared packages without it, so the wire contract lives in one place. Services, ui packages, tooling, wire packages, tests, and testkits may declare them.",
    ways: [
      {
        safety: "care",
        text: "Move the HTTP API declaration or the httpApiStatus error to the shared wire package or the service, and map the domain error to it in the handler.",
      },
      {
        safety: "person",
        text: "Ask the owner to declare `wire: true` on the shared package that holds the HTTP contract.",
      },
    ],
    example: {
      finding:
        'class Missing extends Schema.TaggedError<Missing, { readonly brand: unique symbol }>()("Missing", {}, { httpApiStatus: 404 }) {} in @acme/orders',
      fixed:
        'class Missing extends Schema.TaggedError<Missing, { readonly brand: unique symbol }>()("Missing", {}) {} in @acme/orders, and the service maps it to a wire error with status 404',
    },
  },
  ...DOMAIN_RULE_META,
} satisfies { readonly [id: string]: EffectRuleMeta };

export type EffectRuleId = keyof typeof EFFECT_RULE_META;

export const formatEffectMessage: {
  (meta: EffectRuleMeta, way?: EffectFixWay): (detail: string) => string;
  (detail: string, meta: EffectRuleMeta, way?: EffectFixWay): string;
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  (detail: string, meta: EffectRuleMeta, way: EffectFixWay = meta.ways[0]): string =>
    `${detail} [${way.safety}] ${way.text} (run \`starship explain ${meta.id}\`)`,
);

export const effectMessage: {
  (id: EffectRuleId, way?: EffectFixWay): (detail: string) => string;
  (detail: string, id: EffectRuleId, way?: EffectFixWay): string;
} = Function.dual(
  (args) => Predicate.isString(args[0]),
  (detail: string, id: EffectRuleId, way?: EffectFixWay): string =>
    formatEffectMessage(detail, EFFECT_RULE_META[id], way),
);
