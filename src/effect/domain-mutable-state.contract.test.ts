import { describe, expect, test } from "bun:test";
import {
  DOMAIN_LIVE,
  lintSource,
  miscounted,
  OUTSIDE_CORE,
  PURE_CORE,
  VENDOR_PARSERS,
} from "./domain-core.testkit.ts";

const RULE = "no-domain-mutable-state";

const misjudged = (count: number, sources: ReadonlyArray<string>): ReadonlyArray<string> =>
  miscounted({ rule: RULE, count, sources });

describe("no-domain-mutable-state", () => {
  test("refuses module-scope let and var, and allows const and declared names", () => {
    expect(
      misjudged(1, [
        "let count = 0;",
        "export let count = 0;",
        "var count = 0;",
        "if (ready) { var count = 0; }",
        "for (var index = 0; index < 3; index++) { use(index); }",
        "let count = 0; export const next = () => { count += 1; return count; };",
        "namespace Totals { let count = 0; }",
      ]),
    ).toEqual([]);
    expect(
      misjudged(0, [
        "const count = 0;",
        "declare let count: number;",
        "export const sum = (xs: ReadonlyArray<number>) => { let total = 0; for (const x of xs) { total += x; } return total; };",
      ]),
    ).toEqual([]);
  });

  test("refuses changes to module-scope bindings from anywhere in the file", () => {
    expect(
      misjudged(1, [
        "const totals = { open: 0 }; totals.open = 1;",
        "const totals = { open: 0 }; export const add = () => { totals.open += 1; };",
        "const totals = { open: 0 }; export function add() { totals.open++; }",
        'const totals = { open: 0 }; totals["open"] = 1;',
        "const totals = { open: 0 }; const drop = (key: string) => { delete totals[key]; };",
        "const totals = { open: 0 }; const drop = () => { [totals.open] = [1]; };",
        "const totals = { open: 0 }; const drop = () => { ({ open: totals.open } = other); };",
        "const totals = { open: 0 }; Object.assign(totals, { open: 1 });",
        "const totals = { open: 0 }; const change = () => { const alias = totals; alias.open = 1; };",
        "const rows = [{ open: 0 }]; const change = () => { const row = rows[0]; row.open = 1; };",
        "const rows: Array<string> = []; const add = (row: string) => rows.push(row);",
        "const rows = [3, 1]; export const sorted = () => rows.sort();",
        'const rows = "a,b".split(","); rows.reverse();',
        "const state = { rows: [] }; const add = () => { state.rows.push(1); };",
        "const registry = makeRegistry(); registry.set(1, 2);",
        'import { shared } from "./shared.ts"; shared.open = 1;',
        "function price() {} price.cache = {};",
        "globalThis.total = 1;",
      ]),
    ).toEqual([]);
    for (const method of [
      "set",
      "add",
      "delete",
      "clear",
      "push",
      "pop",
      "splice",
      "shift",
      "unshift",
      "sort",
      "reverse",
    ]) {
      expect(misjudged(1, [`const rows = [1]; const change = () => rows.${method}(1);`])).toEqual(
        [],
      );
    }
  });

  test("never reads module functions, immutable builders, or shadowing locals as changes", () => {
    expect(
      misjudged(0, [
        'import { Array, HashMap } from "effect"; export const f = (m: HashMap.HashMap<string, number>) => { HashMap.set(m, "a", 1); return Array.reverse([1]); };',
        'import { OrdersRepo } from "./ports.ts"; export const drop = (id: string) => OrdersRepo.delete(id);',
        "class Orders extends Context.Service<Orders, Shape>()('Orders') {} export const drop = (id: string) => Orders.delete(id);",
        "const Group = makeGroup(); export const Api = Group.add(endpoint);",
        "const rows = [1]; export const f = (rows: Rows) => { rows.push(1); };",
        "const rows = [1]; export const f = () => { const rows: Array<number> = []; rows.push(1); return rows; };",
        "const rows = [1]; export const next = rows.toSorted();",
      ]),
    ).toEqual([]);
  });

  test("allows a module-scope Map or Set only as a read-only lookup constant that nothing changes", () => {
    expect(
      misjudged(0, [
        'const ALLOWED_HOSTS: ReadonlySet<string> = new Set(["acme.test"]);',
        'export const RATES: ReadonlyMap<string, number> = new Map([["a", 1]]);',
        'const RATES: ReadonlyMap<string, ReadonlySet<string>> = new Map([["a", new Set(["b"])]]);',
        'const RATES: ReadonlyMap<string, number> = new Map().set("a", 1);',
        'class Rates { static readonly hosts: ReadonlySet<string> = new Set(["a"]); }',
        "const unique: ReadonlyArray<string> = [...new Set(names)];",
        "const known = new Set(names).has(name);",
        "export const index = (xs: Xs) => { const seen = new Set<string>(); for (const x of xs) { seen.add(x); } return seen.size; };",
        'import { Map } from "./map.ts"; const rates = new Map();',
      ]),
    ).toEqual([]);
    expect(
      misjudged(1, [
        'const HOSTS = new Set(["a"]);',
        'const HOSTS: Set<string> = new Set(["a"]);',
        "export const cache = new Map<string, number>();",
        "const seen = new WeakMap<object, number>();",
        "const seen = new WeakSet<object>();",
        'const HOSTS = new Set(["a"]) as ReadonlySet<string>;',
        "const state = { cache: new Map() };",
        "const cache = makeCache(new Map());",
        'const RATES = new Map().set("a", 1);',
        "class Rates { static readonly cache = new Map(); }",
        "export default new Map();",
      ]),
    ).toEqual([]);
  });

  test("refuses a read-only lookup that the file changes through a cast", () => {
    const messages = lintSource({
      rule: RULE,
      source:
        "const HOSTS: ReadonlySet<string> = new Set(); export const allow = (host: string) => { (HOSTS as Set<string>).add(host); };",
    });
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain("must not keep a mutable module-scope `new Set`");
    expect(messages[1]).toContain("must not change the module-scope `HOSTS`");
  });

  test("refuses closures that outlive the call and change what they captured", () => {
    expect(
      misjudged(1, [
        "export const counter = () => { let n = 0; return () => { n += 1; return n; }; };",
        "export const counter = () => { let n = 0; return () => ++n; };",
        "export function counter() { let n = 0; function next() { n++; } return next; }",
        "export const counter = () => { let n = 0; const next = () => n++; return { next }; };",
        "export const counter = () => { let n = 0; const api = { next: () => n++ }; return api; };",
        "export const counter = () => { let n = 0; return { next() { n++; } }; };",
        "export const counter = () => { let n = 0; return [() => n++]; };",
        "export const counter = (on: boolean) => { let n = 0; return on ? () => n++ : idle; };",
        "export const store = () => { const seen = new Set<string>(); return (id: string) => seen.add(id); };",
        "export const store = () => { const seen: Array<string> = []; return { add: (id: string) => { seen.push(id); } }; };",
        "export const store = () => { const state = { seen: new Map() }; return { drop: (id: string) => state.seen.delete(id) }; };",
        "export const store = (seen: Map<string, number>) => (id: string) => seen.set(id, 1);",
        "export const store = () => { const state = { open: 0 }; return () => { state.open = 1; }; };",
        "export const store = () => { const state = { open: 0 }; return () => { delete state.open; }; };",
        "export const store = () => { const rows = [1]; return () => { rows[0] = 2; }; };",
        "export const store = () => { let n = 0; return Object.freeze({ next: () => n++ }); };",
        "export const store = () => { let n = 0; return { ids: ids.map(() => 1), next: () => { ids.forEach(() => { n++; }); } }; };",
        "export const make = () => { let n = 0; return class { next() { return n++; } }; };",
        "export const make = Effect.gen(function* () { let n = 0; return { next: () => n++ }; });",
        "export const make = Effect.gen(function* () { let n = 0; const next = Effect.fn('next')(function* () { n++; }); return { next }; });",
        "export const make = Effect.gen(function* () { let n = 0; return Counter.of({ next: Effect.sync(() => n++) }); });",
        "export const layer = () => { let n = 0; return Layer.succeed(Counter)({ next: () => n++ }); };",
        "export const make = Effect.gen(function* () { const seen = new Map(); return { get: Effect.fnUntraced(function* (id: string) { seen.set(id, 1); }) }; }).pipe(Effect.orDie);",
      ]),
    ).toEqual([]);
  });

  test("refuses methods that change their instance, and allows constructors", () => {
    expect(
      misjudged(1, [
        "class Counter { n = 0; next() { this.n += 1; } }",
        "class Counter { #n = 0; next = () => { this.#n++; }; }",
        "class Store { rows: Array<string> = []; add(row: string) { this.rows.push(row); } }",
        "class Store { readonly #seen = new Set(); add(id: string) { this.#seen.add(id); } }",
        "export const counter = () => ({ n: 0, next() { this.n++; } });",
      ]),
    ).toEqual([]);
    expect(
      misjudged(0, [
        "class Money { readonly cents: number; constructor(cents: number) { this.cents = cents; } }",
        "class Orders { constructor(readonly repo: Repo) {} drop(id: string) { return this.repo.delete(id); } }",
      ]),
    ).toEqual([]);
  });

  test("allows accumulators that one call creates, fills, and returns", () => {
    expect(
      misjudged(0, [
        "export const rows = (xs: Xs) => { const rows: Array<string> = []; for (const x of xs) { rows.push(x); } return rows; };",
        "export const rows = (xs: Xs) => { const rows: Array<string> = []; xs.forEach((x) => { rows.push(x); }); return rows; };",
        "export const count = (xs: Xs) => { let n = 0; xs.forEach(() => { n += 1; }); return n; };",
        "export const index = (xs: Xs) => { const byId = new Map(); return xs.map((x) => { byId.set(x.id, x); return byId.size; }); };",
        "export const all = (xs: Xs) => Effect.gen(function* () { const rows: Array<string> = []; for (const x of xs) { rows.push(yield* load(x)); } return rows; });",
        "export const all = Effect.fn('all')(function* (xs: Xs) { const rows: Array<string> = []; yield* Effect.forEach(xs, (x) => Effect.sync(() => { rows.push(x); })); return rows; });",
        "export const all = (xs: Xs) => { const rows: Array<string> = []; return Effect.gen(function* () { rows.push('a'); return rows; }); };",
        "export const make = () => { const table: Record<string, number> = {}; table.a = 1; return { read: (key: string) => table[key] }; };",
        "export const make = () => () => { const rows: Array<string> = []; rows.push('a'); return rows; };",
      ]),
    ).toEqual([]);
  });

  test("never reads a call on a service or store port as a change", () => {
    expect(
      misjudged(0, [
        "export const make = Effect.gen(function* () { const repo = yield* OrdersRepo; return { drop: (id: string) => repo.delete(id), save: (order: Order) => repo.set(order.id, order) }; });",
        "export const drop = Effect.fn('drop')(function* (id: string) { const repo = yield* OrdersRepo; yield* repo.delete(id); });",
        "export const make = (repo: OrdersRepo) => ({ drop: (id: string) => { repo.delete(id); } });",
        "export const make = ({ repo }: Deps) => ({ drop: (id: string) => { repo.delete(id); } });",
        "export const make = (deps: Deps) => ({ push: (job: Job) => deps.queue.push(job) });",
      ]),
    ).toEqual([]);
  });

  test("names the finding and a fix, and only in the domain core and shared packages", () => {
    const source = "let count = 0; const HOSTS = new Set();";
    const messages = lintSource({ rule: RULE, source });
    expect(messages).toHaveLength(2);
    expect(messages[0]).toContain(
      "The domain core of @example/orders (domain) must not declare the module-scope `let count`.",
    );
    expect(messages[1]).toContain("const NAMES: ReadonlySet<string> = new Set([...])");
    for (const [file, subject] of [...PURE_CORE, ...VENDOR_PARSERS, DOMAIN_LIVE]) {
      const found = lintSource({ rule: RULE, source, file });
      expect(found, file).toHaveLength(2);
      for (const message of found) {
        expect(message).toStartWith(`${subject} must not `);
      }
    }
    for (const file of OUTSIDE_CORE) {
      expect(lintSource({ rule: RULE, source, file }), file).toEqual([]);
    }
  });
});
