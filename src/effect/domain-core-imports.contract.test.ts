import { Array, String } from "effect";
import { describe, expect, test } from "bun:test";
import { lintSource, miscounted, OUTSIDE_CORE } from "./domain-core.testkit.ts";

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

  test("leaves adapters, wiring files, tests, testkits, package config files, and other kinds alone", () => {
    const source = 'import pg from "pg"; const url = process.env.DATABASE_URL;';
    expect(lintSource({ rule: RULE, source })).toHaveLength(2);
    expect(lintSource({ rule: RULE, source, file: "packages/orders/src/repo.ts" })).toHaveLength(2);
    expect(
      lintSource({ rule: RULE, source, file: "packages/orders/src/sub/index.ts" }),
    ).toHaveLength(2);
    for (const file of OUTSIDE_CORE) {
      expect(lintSource({ rule: RULE, source, file }), file).toEqual([]);
    }
  });
});
