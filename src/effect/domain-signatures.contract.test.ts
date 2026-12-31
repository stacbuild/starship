import { describe, expect, test } from "bun:test";
import {
  DOMAIN_LIVE,
  lintSource,
  miscounted,
  OUTSIDE_CORE,
  PURE_CORE,
  VENDOR_PARSERS,
} from "./domain-core.testkit.ts";

const RULE = "immutable-domain-signatures";

const misjudged = (count: number, sources: ReadonlyArray<string>): ReadonlyArray<string> =>
  miscounted({ rule: RULE, count, sources });

describe("immutable-domain-signatures", () => {
  test("refuses mutable collections in parameters and return types of every kind of function", () => {
    expect(
      misjudged(1, [
        "export const f = (rows: string[]) => rows.length;",
        "const f = (rows: Array<string>) => rows.length;",
        "function f(rows: Map<string, number>) {}",
        "function f(rows: Set<string>) {}",
        "function f(rows: WeakMap<object, string>) {}",
        "function f(rows: WeakSet<object>) {}",
        "function f(): string[] { return []; }",
        "const f = (): Set<string> => new Set();",
        "function f(rows: string[] = []) {}",
        "function f(...rows: string[]) {}",
        "function f({ rows }: { readonly rows: string[] }) {}",
        "class Prices { list(rows: string[]) {} }",
        "class Prices { constructor(readonly rows: string[]) {} }",
        "abstract class Prices { abstract list(): string[]; }",
        "function f(rows: string[]): void;",
        "const f = Effect.fn('f')(function* (rows: string[]) {});",
        "const f = () => { const inner = (rows: string[]) => rows; return inner; };",
      ]),
    ).toEqual([]);
  });

  test("finds mutable collections at any depth", () => {
    expect(
      misjudged(1, [
        "const f = (): Effect.Effect<Array<Foo>> => x;",
        "const f = (): Effect.Effect<{ items: T[] }> => x;",
        "const f = (x: { readonly items: string[] }) => x;",
        "const f = (x: readonly [string, Set<string>]) => x;",
        "const f = (x: string | string[]) => x;",
        "const f = (x: Base & { readonly items: Set<string> }) => x;",
        "const f = (x: ReadonlyArray<string[]>) => x;",
        "const f = (x: readonly string[][]) => x;",
        "const f = (x: (rows: string[]) => void) => x;",
        "const f = (x: { list(): string[] }) => x;",
        "const f = (x: Readonly<Record<string, string[]>>) => x;",
        "const f = (x: Readonly<Map<string, string>>) => x;",
        "const f = (): Effect.fn.Return<Array<string>, Missing> => x;",
        "const f = (x: import('./line.ts').Page<string[]>) => x;",
        "const f = (x: unknown): x is string[] => true;",
      ]),
    ).toEqual([]);
    expect(
      lintSource({ rule: RULE, source: "const f = (x: Map<string, Array<number>>) => x;" }),
    ).toHaveLength(2);
  });

  test("allows read-only and persistent collections, and mutable ones inside a function body", () => {
    expect(
      misjudged(0, [
        "export const f = (rows: ReadonlyArray<string>): readonly string[] => rows;",
        "export const f = (rows: ReadonlyMap<string, ReadonlySet<string>>) => rows;",
        "export const f = (rows: HashMap.HashMap<string, number>, seen: HashSet.HashSet<string>) => rows;",
        "export const f = (rows: Readonly<string[]>, more: Readonly<Array<string>>) => rows;",
        "export const f = (rows: readonly [string, ...string[]], more: readonly [string, ...Array<string>]) => rows;",
        "export const f = (...rows: ReadonlyArray<string>) => rows;",
        "export const f = () => { const rows: Array<string> = []; const seen = new Map<string, string[]>(); return rows.length + seen.size; };",
        "export type Item<T> = T extends Array<infer U> ? U : never;",
        "type Rows = string[]; const count = 1;",
        'import type { Map } from "./map.ts"; export const f = (rows: Map<string>) => rows;',
        "interface Set { readonly size: number } export const f = (rows: Set) => rows;",
      ]),
    ).toEqual([]);
  });

  test("reads Array as the global type when effect's Array module is imported", () => {
    expect(
      misjudged(1, [
        'import { Array } from "effect"; export const f = (rows: Array<string>) => rows;',
      ]),
    ).toEqual([]);
  });

  test("refuses mutable collections in exported types, interfaces, and constants, and in local types a signature uses", () => {
    expect(
      misjudged(1, [
        "export type Rows = string[];",
        "export type Page = { readonly rows: ReadonlyArray<{ readonly tags: Set<string> }> };",
        "export interface Page { readonly rows: string[] }",
        "export interface Page { list(): Array<string> }",
        "export interface Rows extends Array<string> {}",
        "export default interface Page { readonly rows: string[] }",
        "interface Page { readonly rows: string[] } export type { Page };",
        "type Rows = string[]; export type { Rows as Lines };",
        "export const rows: string[] = [];",
        "export const load: (id: string) => Effect.Effect<Array<Row>> = make;",
        "const rows: Set<string> = make(); export { rows };",
        "type Rows = string[]; export const f = (rows: Rows) => rows;",
        "interface Page { readonly rows: string[] } export const f = (): Effect.Effect<Page> => x;",
        "type Rows = string[]; export type Page = { readonly rows: Rows };",
        "export type Rows = string[]; export const f = (rows: Rows) => rows;",
        "export type Tree = { readonly parts: Tree[] };",
      ]),
    ).toEqual([]);
  });

  test("refuses mutable collections in Context.Service shapes, however Context is imported", () => {
    expect(
      misjudged(1, [
        'class Orders extends Context.Service<Orders, { readonly all: () => Effect.Effect<Array<Order>> }>()("Orders") {}',
        'import { Context as C } from "effect"; class Orders extends C.Service<Orders, { save(rows: Order[]): void }>()("Orders") {}',
        'import { ServiceMap } from "effect"; class Orders extends ServiceMap.Service<Orders, { readonly all: () => string[] }>()("Orders") {}',
        'import * as Context from "effect/Context"; const Orders = Context.Service<Orders, { readonly all: Set<string> }>("Orders");',
        'interface Shape { readonly all: () => string[] } class Orders extends Context.Service<Orders, Shape>()("Orders") {}',
      ]),
    ).toEqual([]);
    expect(
      misjudged(0, [
        'class Orders extends Context.Service<Orders, { readonly all: () => Effect.Effect<ReadonlyArray<Order>>; readonly delete: (id: string) => Effect.Effect<void> }>()("Orders") {}',
      ]),
    ).toEqual([]);
  });

  test("refuses Promise and PromiseLike in signatures, exported types, and ports, at any depth", () => {
    expect(
      misjudged(1, [
        "export const f = (id: string): Promise<Order> => load(id);",
        "async function f(id: string): Promise<Order> { return load(id); }",
        "const f = (order: PromiseLike<Order>) => order;",
        "const f = (order: globalThis.Promise<Order>) => order;",
        "const f = (order: Order | Promise<Order>) => order;",
        "const f = (orders: ReadonlyArray<Promise<Order>>) => orders;",
        "const f = (orders: readonly [string, Promise<Order>]) => orders;",
        "const f = (): Effect.Effect<Promise<Order>> => x;",
        "const f = (load: (id: string) => Promise<Order>) => load;",
        "const f = (client: { readonly orders: { create(params: Foo): Promise<Bar> } }) => client;",
        "export type Client = { readonly create: (params: Foo) => Promise<Bar> };",
        "export interface Client { readonly orders: { readonly create: (params: Foo) => Promise<Bar> } }",
        "export interface Pending extends Promise<Bar> {}",
        "interface Client { create(params: Foo): Promise<Bar> } export const f = (client: Client) => client;",
        "export const load: (id: string) => Promise<Order> = make;",
        'class Orders extends Context.Service<Orders, { readonly create: (params: Foo) => Promise<Bar> }>()("Orders") {}',
        'import { ServiceMap } from "effect"; class Orders extends ServiceMap.Service<Orders, { create(params: Foo): Promise<Bar> }>()("Orders") {}',
        'interface Client { create(params: Foo): Promise<Bar> } class Orders extends Context.Service<Orders, { readonly client: Client }>()("Orders") {}',
      ]),
    ).toEqual([]);
    expect(
      misjudged(0, [
        'class Orders extends Context.Service<Orders, { readonly create: (params: Foo) => Effect.Effect<Bar, Missing> }>()("Orders") {}',
        "export type Settled<T> = T extends Promise<infer U> ? U : T;",
        'import type { Promise } from "./promise.ts"; export const f = (): Promise<Order> => x;',
        "export type Payment = { readonly promise: PromiseId };",
      ]),
    ).toEqual([]);
  });

  test("tells a Promise signature to speak Effect and where the client goes", () => {
    const [message = ""] = lintSource({
      rule: RULE,
      source: "export type Client = { readonly create: (params: Foo) => Promise<Bar> };",
    });
    expect(message).toStartWith(
      "The domain core of @example/orders (domain) exposes the raw `Promise` in an exported type; pure signatures speak Effect or synchronous values. [care] Write `Effect.Effect<A, E>`",
    );
    expect(message).toContain(
      "into src/http/ or src/repo/ of a `domain` package, or into an existing `vendor` or `platform` package",
    );
    for (const file of OUTSIDE_CORE) {
      expect(
        lintSource({ rule: RULE, source: "export const f = (): Promise<string> => x;", file }),
        file,
      ).toEqual([]);
    }
  });

  test("refuses writes to and deletes on parameters, and allows reassigning one and changing locals", () => {
    expect(
      misjudged(1, [
        "const f = (order: Order) => { order.total = 1; };",
        "const f = (order: Order, key: string) => { order[key] = 1; };",
        "const f = (order: Order) => { delete order.total; };",
        "const f = (order: Order) => { order.total++; };",
        "const f = (order: Order) => { order.lines.total += 1; };",
        "const f = ({ order }: Input) => { order.total = 1; };",
        "const f = (order: Order) => { [order.total] = [1]; };",
        "const f = (order: Order) => { const alias = order; alias.total = 1; };",
        "const f = (order: Order) => () => { order.total = 1; };",
        "const f = (order: Order) => { (order as Draft).total = 1; };",
        "const f = (order: Order) => { Object.assign(order, { total: 1 }); };",
        "class Prices { set(order: Order) { order.total = 1; } }",
      ]),
    ).toEqual([]);
    expect(
      misjudged(0, [
        "const f = (total: number) => { total = 1; return total; };",
        "const f = (order: Order) => { const next = { ...order }; next.total = 1; return next; };",
        "const f = (order: Order) => { const order2 = Object.assign({}, order); return order2; };",
        "const f = (order: Order) => { { const order = make(); order.total = 1; } };",
      ]),
    ).toEqual([]);
  });

  test("never reads a method call on a port or a parameter as a write", () => {
    expect(
      misjudged(0, [
        "const f = Effect.fn('f')(function* (id: string) { const repo = yield* OrdersRepo; yield* repo.delete(id); yield* repo.set(id, 1); });",
        "const f = (repo: OrdersRepo, id: string) => repo.delete(id);",
        "const f = (store: Store) => { store.set('a', 1); store.delete('a'); store.clear(); };",
        "const f = (deps: Deps) => deps.repo.delete('a');",
      ]),
    ).toEqual([]);
  });

  test("names the type, the place, and the read-only form, and only in the domain core and shared packages", () => {
    const source = "export const f = (rows: Map<string, number>) => rows;";
    expect(lintSource({ rule: RULE, source })).toEqual([
      "The domain core of @example/orders (domain) exposes the mutable `Map` in a function signature; use ReadonlyMap or HashMap. [safe] Write the read-only type in the signature, and keep mutable collections local to one function body. (run `starship explain starship-effect/immutable-domain-signatures`)",
    ]);
    for (const [file, subject] of [...PURE_CORE, ...VENDOR_PARSERS, DOMAIN_LIVE]) {
      const messages = lintSource({
        rule: RULE,
        source:
          "export const f = (rows: Map<string, Set<string>>, more: Array<string>, last: string[]): Promise<void> => save(rows);",
        file,
      });
      expect(messages, file).toHaveLength(5);
      for (const message of messages) {
        expect(message).toStartWith(`${subject} exposes the `);
      }
    }
    for (const file of OUTSIDE_CORE) {
      expect(lintSource({ rule: RULE, source, file }), file).toEqual([]);
    }
  });
});
