import { Array } from "effect";
import { describe, expect, test } from "bun:test";
import { lintSource, miscounted } from "./domain-core.testkit.ts";

const INDEX_FILES = ["index.ts", "index.tsx"];

const WIRING_FILES = [...INDEX_FILES, "live.ts"];

const PURE_CORE_RULES = [
  "domain-core-imports",
  "no-domain-mutable-state",
  "immutable-domain-signatures",
];

const miscountedInWiring = (
  rule: string,
  count: number,
  sources: ReadonlyArray<string>,
  files: ReadonlyArray<string> = WIRING_FILES,
): ReadonlyArray<string> =>
  Array.flatMap(files, (name) =>
    miscounted({ rule, count, sources, file: `packages/orders/src/${name}` }),
  );

const lines = (...source: ReadonlyArray<string>): string => Array.join(source, "\n");

describe("pure core rules in src/index.* and src/live.* of a domain package", () => {
  test("refuse a Promise, a mutable collection, and a changed parameter in a signature", () => {
    expect(
      miscountedInWiring("immutable-domain-signatures", 1, [
        "export async function charge(id: string): Promise<string> { return id; }",
        "export const charge = (id: string): PromiseLike<string> => send(id);",
        "export type Client = { readonly create: (id: string) => Promise<string> };",
        "export const total = (rows: Map<string, number>) => rows.size;",
        "export const ids = (): Array<string> => [];",
        "export type Order = { readonly lines: string[] };",
        "export const close = (order: Order) => { order.status = 'closed'; };",
      ]),
    ).toEqual([]);
  });

  test("refuse module-scope state", () => {
    expect(
      miscountedInWiring("no-domain-mutable-state", 1, [
        "const cache = new Map();",
        "export const seen = new Set<string>();",
        "let count = 0;",
        "export var count = 0;",
      ]),
    ).toEqual([]);
  });

  test("refuse Promise bridges, waits, and runtime imports in src/index.*", () => {
    expect(
      miscountedInWiring(
        "domain-core-imports",
        1,
        [
          'import { Mac } from "effect/crypto";',
          'import { Effect } from "effect"; export const charge = Effect.promise(send);',
          'import { Effect } from "effect"; export const charge = Effect.tryPromise(send);',
          'import { Effect } from "effect"; export const wait = Effect.sleep(1);',
          "export const charge = new Promise(send);",
          "export const charge = () => Promise.all(sends);",
          "export const key = process.env.KEY;",
          'import Stripe from "stripe";',
          'export { Stripe } from "stripe";',
          'import { readFileSync } from "node:fs";',
          'import { Config } from "effect";',
          'import { Layer } from "effect"; export const OrdersLive = Layer.effectDiscard(poll);',
        ],
        INDEX_FILES,
      ),
    ).toEqual([]);
  });

  test("let src/live.* wire runtime Layers", () => {
    const sources = [
      lines(
        'import { Layer } from "effect";',
        'import { Mac, Signature } from "effect/crypto";',
        'import { identityServices } from "./identity.ts";',
        "const webCrypto = Layer.mergeAll(Mac.layerWebCrypto, Signature.layerWebCrypto);",
        "export const identityServicesLive = identityServices.pipe(Layer.provide(webCrypto));",
      ),
      lines(
        'import { Config, Layer } from "effect";',
        'import type { HttpClient } from "effect/http";',
        'import { stripeLive } from "./http/stripe.ts";',
        "export const StripeLive: Layer.Layer<Stripe, Config.ConfigError, HttpClient.HttpClient> = Layer.unwrap(stripeLive);",
      ),
    ];
    for (const rule of PURE_CORE_RULES) {
      expect(miscountedInWiring(rule, 0, sources, ["live.ts"]), rule).toEqual([]);
    }
  });

  test("pass re-export barrels and static Layer wiring", () => {
    const sources = [
      lines(
        'export { Orders, placeOrder } from "./orders.ts";',
        'export type { Order } from "./order.ts";',
        'export * from "./ports.ts";',
        'export { Money } from "@example/model";',
        'export { OrdersLive } from "./live.ts";',
      ),
      'export { OrdersRepoLive } from "./repo/orders.ts";',
      lines(
        'import { Layer } from "effect";',
        'import { StripeLive } from "./http/stripe.ts";',
        'import { OrdersRepoLive } from "./repo/orders.ts";',
        "export const OrdersLive = Layer.mergeAll(OrdersRepoLive, StripeLive);",
      ),
      lines(
        'import * as Layer from "effect/Layer";',
        'import { DatabaseLive } from "@example/db";',
        'import type { Orders } from "./ports.ts";',
        'import { OrdersRepoLive } from "./repo/orders.ts";',
        "export const OrdersLive: Layer.Layer<Orders> = OrdersRepoLive.pipe(Layer.provide(DatabaseLive));",
        "export const layerWith = (prefix: string) => Layer.provideMerge(OrdersRepoLive, prefixed(prefix));",
      ),
    ];
    for (const rule of PURE_CORE_RULES) {
      expect(miscountedInWiring(rule, 0, sources), rule).toEqual([]);
    }
  });

  test("leave src/index.* and src/live.* of a vendor package alone", () => {
    const source = lines(
      'import { Effect } from "effect";',
      "const cache = new Map();",
      "export const charge = (): Promise<string> => Effect.promise(send);",
    );
    for (const rule of PURE_CORE_RULES) {
      for (const name of WIRING_FILES) {
        const file = `packages/stripe/src/${name}`;
        expect(lintSource({ rule, source, file }), `${rule} ${file}`).toEqual([]);
      }
    }
  });
});
