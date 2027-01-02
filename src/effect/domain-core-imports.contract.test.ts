import { Array, String } from "effect";
import { describe, expect, test } from "bun:test";
import {
  DOMAIN_LIVE,
  lintSource,
  miscounted,
  OUTSIDE_CORE,
  PURE_CORE,
  VENDOR_PARSERS,
} from "./domain-core.testkit.ts";

const RULE = "domain-core-imports";

const PURE_MODULES = String.split(
  "Array BigDecimal BigInt Boolean Brand Cause Chunk Clock Context Data DateTime Duration Effect Either Equal Equivalence Exit Formatter Function Hash HashMap HashSet Iterable JSONSchema JsonSchema Layer Match NonEmptyArray Number Option Order Ordering ParseResult Pipe Pipeable Predicate Random Record Redacted RegExp Result Schema SchemaAST SchemaGetter SchemaIssue SchemaTransformation ServiceMap String Struct Symbol Tuple Types UnknownException absurd dual flow identity pipe",
  " ",
);

const BLOCKED_MODULES = String.split(
  "Stream Cache RateLimiter Schedule Config Ref Queue Semaphore PubSub Scope Fiber Deferred Latch SynchronizedRef SubscriptionRef",
  " ",
);

const misjudged = (count: number, sources: ReadonlyArray<string>): ReadonlyArray<string> =>
  miscounted({ rule: RULE, count, sources });

describe("domain-core-imports", () => {
  test("allows relative files, # subpaths, workspace packages, and the pure Effect modules, as values and as types", () => {
    expect(
      misjudged(0, [
        'import { total } from "./total.ts";',
        'import type { Line } from "../line.ts";',
        'import * as tax from "..";',
        'import { rules } from "#rules";',
        'export * from "./total.ts";',
        'import { Order } from "@example/model";',
        'import type { Order } from "@example/model/order";',
        'export { Charge } from "@example/stripe/ports";',
        'type Line = import("./line.ts").Line;',
        ...Array.map(PURE_MODULES, (name) => `import { ${name} } from "effect";`),
        ...Array.map(PURE_MODULES, (name) => `import type { ${name} } from "effect";`),
        ...Array.map(PURE_MODULES, (name) => `import * as M from "effect/${name}";`),
        'type Program = import("effect").Effect.Effect<number>;',
        'import { map } from "effect/Effect"; export const doubled = map((n: number) => n * 2);',
        'import { Base64Url, Hex } from "effect/encoding";',
        'import * as Hex from "effect/encoding/Hex";',
      ]),
    ).toEqual([]);
  });

  test("refuses the runtime Effect modules by barrel, subpath, re-export, and type import", () => {
    expect(
      misjudged(1, [
        ...Array.map(BLOCKED_MODULES, (name) => `import { ${name} } from "effect";`),
        ...Array.map(BLOCKED_MODULES, (name) => `import type { ${name} } from "effect";`),
        ...Array.map(BLOCKED_MODULES, (name) => `import * as M from "effect/${name}";`),
        'import { Effect, type Stream } from "effect";',
        'import { Stream as S } from "effect";',
        'export { Stream } from "effect";',
        'export type { Stream } from "effect";',
        'type Rows = import("effect").Stream.Stream<number>;',
        'import * as E from "effect";',
        'import type * as E from "effect";',
        'export * from "effect";',
        'export * as E from "effect";',
        'const load = import("effect");',
        'import { HttpClient } from "effect/http";',
        'import type { HttpClient } from "effect/http";',
        'import { Jwt } from "effect/jose";',
        'import { SqlClient } from "effect/sql";',
        'import { Base64 } from "effect/encoding";',
        'import * as Encoding from "effect/encoding";',
        'import * as Base64 from "effect/encoding/Base64";',
      ]),
    ).toEqual([]);
  });

  test("refuses Node builtins and every third-party package, type imports included", () => {
    expect(
      misjudged(1, [
        'import { readFileSync } from "node:fs";',
        'import type { Buffer } from "node:buffer";',
        'import fs from "fs";',
        'import "node:fs";',
        'import type * as Sentry from "@sentry/node";',
        'import type { Event } from "@sentry/node";',
        'import { type Event } from "@sentry/node";',
        'export type { Event } from "@sentry/node";',
        'export type * from "@sentry/node";',
        'type Event = import("@sentry/node").Event;',
        'type Sentry = typeof import("@sentry/node");',
        'import Sentry = require("@sentry/node");',
        'const Sentry = require("@sentry/node");',
        'const Sentry = import("@sentry/node");',
        "const Sentry = import(`@sentry/node`);",
        "const load = (name: string) => import(name);",
        'import { NodeRuntime } from "@effect/platform-node";',
        'import { near } from "@example/models";',
        'import { x } from "effectful";',
      ]),
    ).toEqual([]);
  });

  test("allows the SecureRandom service and refuses its Unsafe functions and the other crypto services", () => {
    expect(
      misjudged(0, [
        'import { SecureRandom } from "effect/crypto"; const id = Effect.gen(function* () { const random = yield* SecureRandom.SecureRandom; return yield* random.uuidV4(); });',
        'import * as SecureRandom from "effect/crypto/SecureRandom"; type R = SecureRandom.SecureRandom;',
        'import { SecureRandom } from "effect/crypto"; const f = (SecureRandom: Fake) => SecureRandom.drawUnsafe();',
        'import { DateTime } from "effect"; export const epoch = DateTime.makeUnsafe(0);',
      ]),
    ).toEqual([]);
    expect(
      misjudged(1, [
        'import { Mac } from "effect/crypto";',
        'import { Digest } from "effect/crypto";',
        'import type { Signature } from "effect/crypto";',
        'import * as Crypto from "effect/crypto";',
        'import * as Mac from "effect/crypto/Mac";',
        'import { SecureRandom } from "effect/crypto"; const bytes = SecureRandom.randomBytesUnsafe(8);',
        'import { SecureRandom as Random } from "effect/crypto"; const draw = Random["uuidV4Unsafe"];',
        'import { SecureRandom } from "effect/crypto"; const { randomBytesUnsafe } = SecureRandom;',
        'import * as SecureRandom from "effect/crypto/SecureRandom"; const id = SecureRandom.uuidV4Unsafe();',
        'import { randomBytesUnsafe } from "effect/crypto/SecureRandom";',
      ]),
    ).toEqual([]);
  });

  test("refuses every combinator that waits, retries, repeats, caches, forks, or holds a resource, however Effect is named", () => {
    const effects = String.split(
      "sleep delay timeout timeoutOption timeoutOrElse retry retryOrElse repeat repeatOrElse schedule scheduleFrom cached cachedWithTTL cachedFunction cachedInvalidateWithTTL fork forkChild forkDaemon forkDetach forkScoped forkIn makeSemaphore makeLatch acquireRelease",
      " ",
    );
    const layers = ["scoped", "scopedDiscard", "unwrapScoped", "effectDiscard"];
    expect(
      misjudged(1, [
        ...Array.map(
          effects,
          (name) => `import { Effect } from "effect"; const x = Effect.${name};`,
        ),
        ...Array.map(
          layers,
          (name) => `import { Layer } from "effect"; const x = Layer.${name}(y);`,
        ),
        'import { Clock } from "effect"; const x = Clock.sleep(1);',
        'import { Effect as Fx } from "effect"; const x = task.pipe(Fx.retry(policy));',
        'import * as Effect from "effect/Effect"; const x = Effect["sleep"](1);',
        'import { sleep } from "effect/Effect";',
        'import { Effect } from "effect"; const { sleep } = Effect;',
      ]),
    ).toEqual([]);
    expect(
      misjudged(0, [
        'import { Effect, Layer, Clock } from "effect"; const x = [Effect.gen, Effect.succeed, Layer.effect, Layer.succeed, Clock.currentTimeMillis];',
        "const x = jobs.schedule(1);",
        'import { Effect } from "effect"; const f = (Effect: Fake) => Effect.sleep(1);',
      ]),
    ).toEqual([]);
  });

  test("refuses crypto.subtle, process.env, and process.argv, and passes local bindings of those names", () => {
    expect(
      misjudged(1, [
        "const key = process.env.KEY;",
        'const key = globalThis.process.env["KEY"];',
        "const { env } = process;",
        "const args = process.argv.slice(2);",
        'const hash = crypto.subtle.digest("SHA-256", bytes);',
      ]),
    ).toEqual([]);
    expect(
      misjudged(0, ["const run = (process: Job) => process.env;", "const id = order.process.env;"]),
    ).toEqual([]);
  });

  test("refuses the Effect combinators that bridge a Promise, however Effect is named", () => {
    const bridges = String.split(
      "tryPromise promise callback callbackResume async asyncOption asyncEffect",
      " ",
    );
    expect(
      misjudged(1, [
        ...Array.map(
          bridges,
          (name) => `import { Effect } from "effect"; const x = Effect.${name}(load);`,
        ),
        ...Array.map(bridges, (name) => `import { ${name} } from "effect/Effect";`),
        'import { Effect as Fx } from "effect"; const x = Fx["tryPromise"](load);',
        'import * as Effect from "effect/Effect"; const x = Effect.promise(load);',
        'import { Effect } from "effect"; const { tryPromise } = Effect;',
      ]),
    ).toEqual([]);
    expect(
      misjudged(0, [
        'import { Effect } from "effect"; const x = [Effect.try(load), Effect.sync(load), Effect.suspend(load)];',
        "const x = client.promise(load); const y = queue.callback(load);",
      ]),
    ).toEqual([]);
  });

  test("refuses the global Promise as a constructor, for its static methods, and under another name", () => {
    expect(
      misjudged(1, [
        "const x = new Promise((resolve) => resolve(1));",
        "const x = new globalThis.Promise(run);",
        ...Array.map(
          ["resolve", "reject", "all", "allSettled", "race", "any", "try", "withResolvers"],
          (name) => `const f = () => Promise.${name}(x);`,
        ),
        "const { resolve } = Promise;",
        "const P = Promise;",
        "class Job extends Promise<string> {}",
      ]),
    ).toEqual([]);
    expect(
      misjudged(0, [
        "const f = (Promise: Fake) => Promise.resolve(1);",
        'import { Promise } from "./promise.ts"; const x = Promise.all([]);',
        "const x = jobs.Promise.all([]);",
        "const x = { Promise: 1 };",
      ]),
    ).toEqual([]);
  });

  test("sends a Promise to an adapter, vendor, or platform package", () => {
    for (const source of [
      'import { Effect } from "effect"; const x = Effect.tryPromise(load);',
      "const x = Promise.resolve(1);",
    ]) {
      const [message = ""] = lintSource({ rule: RULE, source });
      expect(message).toContain(
        "into src/http/ or src/repo/ of a `domain` package, or into an existing `vendor` or `platform` package",
      );
    }
  });

  test("lets a shared package declare the HTTP contract while it may hold it, and no other HTTP module", () => {
    const contract = [
      'import { HttpApi, HttpApiEndpoint, HttpApiError, HttpApiGroup, HttpApiMiddleware, HttpApiSchema, HttpApiSecurity } from "effect/http-api";',
      'import type { HttpApiGroup } from "effect/unstable/httpapi";',
      'import * as HttpApiSchema from "effect/http-api/HttpApiSchema";',
      'import * as HttpApiEndpoint from "effect/unstable/httpapi/HttpApiEndpoint";',
      'export { HttpApiGroup } from "effect/http-api";',
    ];
    const other = [
      'import { HttpApiBuilder } from "effect/http-api";',
      'import * as HttpApiClient from "effect/http-api/HttpApiClient";',
      'import * as Api from "effect/http-api";',
      'import { HttpClient } from "effect/http";',
    ];
    const file = "packages/wire/src/index.ts";
    for (const linted of [{ file }, { file, wire: "@example/wire" }]) {
      expect(miscounted({ rule: RULE, count: 0, sources: contract, ...linted })).toEqual([]);
      expect(miscounted({ rule: RULE, count: 1, sources: other, ...linted })).toEqual([]);
    }
    const sources = [...contract.slice(1), ...other];
    expect(
      miscounted({
        rule: RULE,
        count: 1,
        sources,
        file: "packages/model/src/index.ts",
        wire: "@example/wire",
      }),
    ).toEqual([]);
    expect(misjudged(1, sources)).toEqual([]);
  });

  test("judges a shared HTTP contract as no-http-api-below-shell does", () => {
    const source = 'import { HttpApiGroup } from "effect/http-api";';
    for (const linted of [
      { file: "packages/wire/src/index.ts" },
      { file: "packages/wire/src/index.ts", wire: "@example/wire" },
      { file: "packages/model/src/index.ts", wire: "@example/wire" },
    ]) {
      expect(lintSource({ rule: RULE, source, ...linted })).toHaveLength(
        lintSource({ rule: "no-http-api-below-shell", source, ...linted }).length,
      );
    }
  });

  test("steers to an existing package in repository-neutral words", () => {
    for (const source of [
      'import type * as Sentry from "@sentry/node";',
      'import { Stream } from "effect";',
      'import * as E from "effect";',
      "const key = process.env.KEY;",
    ]) {
      const [message = ""] = lintSource({ rule: RULE, source });
      expect(message).toContain("The domain core of @example/orders (domain) must not");
      expect(message).toContain("existing `platform` or `service` package");
      expect(message).toContain(
        "Do not create a new package. Any previously locked law removed during cleanup still goes through oracles.lock human review.",
      );
      expect(message).toContain("starship explain starship-effect/domain-core-imports");
    }
  });

  test("reads src/index.*, and leaves adapters, src/live.*, tests, testkits, package config files, and other kinds alone", () => {
    const source =
      'import PostalMime from "postal-mime"; import type { Template } from "liquidjs"; import { Effect } from "effect"; const url = process.env.DATABASE_URL; const x = Effect.tryPromise(() => Promise.resolve(1));';
    expect(lintSource({ rule: RULE, source, file: "packages/orders/src/repo.ts" })).toHaveLength(5);
    for (const [file, subject] of PURE_CORE) {
      const messages = lintSource({ rule: RULE, source, file });
      expect(messages, file).toHaveLength(5);
      for (const message of messages) {
        expect(message).toStartWith(`${subject} must not `);
      }
    }
    for (const [file, subject] of VENDOR_PARSERS) {
      const messages = lintSource({ rule: RULE, source, file });
      expect(messages, file).toHaveLength(3);
      for (const message of messages) {
        expect(message).toStartWith(`${subject} must not `);
      }
    }
    for (const file of [...OUTSIDE_CORE, DOMAIN_LIVE[0]]) {
      expect(lintSource({ rule: RULE, source, file }), file).toEqual([]);
    }
  });
});
