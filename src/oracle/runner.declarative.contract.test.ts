import { Array, Order, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ADULT,
  adultOracle,
  capture,
  fixturePackage,
  lines,
  run,
  scratchDirs,
  writeFiles,
} from "./runner.testkit.ts";
import { declarativeBindings, SETUP_ERROR_HINT, unownedMutants } from "./runner.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

function unowned(fn: string, id: string) {
  return { id, outcome: "unowned", source: "src/errors.ts", function: fn };
}

function sorted(bindings: ReadonlySet<string>): ReadonlyArray<string> {
  return Array.sort(
    [...bindings],
    Order.make<string>((a, b) => String.localeCompare(b)(a)),
  );
}

describe("declarativeBindings", () => {
  test("ignores declarative Effect Schema definitions and constants when reporting unowned code", () => {
    const bindings = declarativeBindings(
      "src/model.ts",
      lines(
        'import { Schema } from "effect";',
        'export const Kind = Schema.Literals(["a", "b"]);',
        "export const LIMITS = { max: 100 } as const;",
        "export const Row = Schema.Struct({ id: Schema.String, n: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: LIMITS.max })) });",
        'export class Card extends Schema.Class<Card>("@x/Card")({ id: Schema.String }) {}',
        "export const compute = (n: number) => n + 1;",
      ),
    );
    expect(sorted(bindings)).toEqual(["<module>", "Card", "Kind", "LIMITS", "Row"]);
    expect(bindings.has("compute")).toBe(false);

    const schemaOnly = declarativeBindings(
      "src/schemas.ts",
      lines(
        'import { Schema } from "effect";',
        'export class Card extends Schema.Class<Card>("@x/Card")({ id: Schema.String }) {}',
      ),
    );
    expect(schemaOnly.has("<module>")).toBe(true);
    expect(schemaOnly.has("Card")).toBe(true);
  });

  test("counts a schema that names an imported schema inside a Schema call as declarative", () => {
    const bindings = declarativeBindings(
      "src/told.ts",
      lines(
        'import { Schema } from "effect";',
        'import { Tickets } from "@acme/model";',
        'import * as Wire from "../wire.ts";',
        'import Default from "./default.ts";',
        "export const Told = Schema.Struct({ tickets: Schema.optional(Schema.NullOr(Tickets)) });",
        "export const Spread = Schema.Struct({ ...Wire.Order.fields, extra: Default });",
        'export class Ticketed extends Schema.Class<Ticketed>("Ticketed")({ tickets: Tickets }) {}',
        'export const Listed = Schema.Array(Tickets.pipe(Schema.brand("Listed")));',
      ),
    );
    expect(sorted(bindings)).toEqual(["<module>", "Listed", "Spread", "Ticketed", "Told"]);
  });

  test("keeps a binding with a function body, an imported call, or an imported value outside a Schema call non-declarative", () => {
    const bindings = declarativeBindings(
      "src/rules.ts",
      lines(
        'import { Schema } from "effect";',
        'import { Tickets, makeField } from "@acme/model";',
        "export const Validated = Schema.String.pipe(Schema.filter((s) => s.length > 0));",
        "export const Called = Schema.Struct({ field: makeField() });",
        "export const Alias = Tickets;",
        'export const Branded = Tickets.pipe(Schema.brand("x"));',
        'export const Chained = Schema.Struct({ f: Schema.String.pipe(Schema.filter(function (s) { return s.length > 0; })) }).pipe(Schema.brand("y"));',
        'export const Inner = Schema.Struct({ f: () => 1 }).pipe(Schema.brand("z"));',
        "export const Plain = Schema.Struct({ tickets: Tickets });",
      ),
    );
    expect(sorted(bindings)).toEqual(["Plain"]);
  });

  test("counts each annotation method of a declared or imported schema as declarative, never one with a function", () => {
    const bindings = declarativeBindings(
      "src/annotated.ts",
      lines(
        'import { Schema } from "effect";',
        'import { Tickets } from "@acme/model";',
        "const Name = Schema.String;",
        'export const Told = Name.annotate({ description: "A name" });',
        'export const Key = Name.annotateKey({ description: "A name" });',
        'export const Encoded = Name.annotateEncoded({ examples: ["Ada"] });',
        'export const Described = Name.describe("A name");',
        'export const Sold = Schema.Struct({ tickets: Tickets.annotateKey({ title: "Tickets" }) });',
        'export const Loud = Name.annotateKey({ message: () => "bad" });',
        'export const Other = Name.explain("A name");',
      ),
    );
    expect(sorted(bindings)).toEqual(["Described", "Encoded", "Key", "Name", "Sold", "Told"]);
  });

  test("judges a long method chain once per link", () => {
    const links = Array.join(
      globalThis.Array.from({ length: 60 }, () => ".pipe(run)"),
      "",
    );
    const bindings = declarativeBindings(
      "src/chain.ts",
      lines(
        'import { Schema } from "effect";',
        'import { run, start } from "./effects.ts";',
        `export const Program = start()${links};`,
        `export const Rows = Schema.Array(Schema.String)${String.repeat(60)('.pipe(Schema.brand("x"))')};`,
      ),
    );
    expect(sorted(bindings)).toEqual(["Rows"]);
  });

  test("counts an empty-body Context.Service port from effect as declarative", () => {
    const ports = declarativeBindings(
      "src/ports.ts",
      lines(
        'import { Context, Schema } from "effect";',
        'import * as Services from "effect/Context";',
        'import type { Effect } from "effect";',
        'export class Unpaid extends Schema.TaggedError<Unpaid>()("Unpaid", {}) {}',
        "export class Payouts extends Context.Service<",
        "  Payouts,",
        "  { readonly pay: (id: string) => Effect.Effect<string, Unpaid> }",
        '>()("@x/Payouts") {}',
        'export class Ledger extends Services.Service<Ledger, { readonly n: number }>()("@x/Ledger") {}',
      ),
    );
    expect(sorted(ports)).toEqual(["<module>", "Ledger", "Payouts", "Unpaid"]);
  });

  test("keeps a concrete service, a service with make, and a Service from outside effect non-declarative", () => {
    const services = declarativeBindings(
      "src/services.ts",
      lines(
        'import { Context, Effect, Layer } from "effect";',
        'import { Service } from "./service.ts";',
        'export class Port extends Context.Service<Port, { readonly n: number }>()("@x/Port") {}',
        "export class Layered extends Context.Service<Layered, { readonly n: number }>()(",
        '  "@x/Layered",',
        ") {",
        "  static readonly layer = Layer.succeed(Layered)({ n: 1 });",
        "}",
        "export class Made extends Context.Service<Made>()(",
        '  "@x/Made",',
        "  { make: Effect.succeed({ n: 1 }) },",
        ") {}",
        'export class Bare extends Service<Bare, { readonly n: number }>()("@x/Bare") {}',
        'export class Counted extends Context.Reference<number>()("@x/Counted") {}',
      ),
    );
    expect(sorted(services)).toEqual(["Port"]);

    const foreign = declarativeBindings(
      "src/foreign.ts",
      lines(
        'import { Context } from "./context.ts";',
        'export class Port extends Context.Service<Port, { readonly n: number }>()("@x/Port") {}',
      ),
    );
    expect(sorted(foreign)).toEqual([]);
  });

  test("marks a module of tagged errors and functions declarative while its functions stay owned", () => {
    const bindings = declarativeBindings(
      "src/errors.ts",
      lines(
        'import { Schema } from "effect";',
        'export class Unpaid extends Schema.TaggedError<Unpaid>()("Unpaid", { id: Schema.String }) {}',
        'export class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}',
        "export const isPaid = (cents: number): boolean => cents > 0;",
        "export const reason = function (error: Unpaid): string { return error.id; };",
        "export function refuse(): Refused { return new Refused(); }",
        "export function overload(value: string): string;",
        "export function overload(value: string): string { return value; }",
      ),
    );
    expect(sorted(bindings)).toEqual(["<module>", "Refused", "Unpaid"]);

    const ownership = unownedMutants(
      {
        baseline: [],
        results: [
          unowned("<module>", "errors.ts:M1"),
          unowned("Unpaid", "errors.ts:M2"),
          unowned("isPaid", "errors.ts:M3"),
          unowned("reason", "errors.ts:M4"),
          unowned("refuse", "errors.ts:M5"),
        ],
      },
      new Set(Array.map([...bindings], (name) => `src/errors.ts#${name}`)),
    );
    expect(ownership.functions).toEqual([
      "src/errors.ts#isPaid",
      "src/errors.ts#reason",
      "src/errors.ts#refuse",
    ]);

    const computed = declarativeBindings(
      "src/computed.ts",
      lines(
        'import { Schema } from "effect";',
        'export class Unpaid extends Schema.TaggedError<Unpaid>()("Unpaid", {}) {}',
        "export const LIMIT = Math.max(1, 2);",
        "export const isPaid = (cents: number): boolean => cents > LIMIT;",
      ),
    );
    expect(sorted(computed)).toEqual(["<module>", "Unpaid"]);

    const sideEffect = declarativeBindings(
      "src/side-effect.ts",
      lines(
        'import { Schema } from "effect";',
        'export class Unpaid extends Schema.TaggedError<Unpaid>()("Unpaid", {}) {}',
        "const { a } = Math;",
        "console.log(a);",
      ),
    );
    expect(sorted(sideEffect)).toEqual(["Unpaid"]);
  });

  test("never counts a type-only import as a value", () => {
    const bindings = declarativeBindings(
      "src/typed.ts",
      lines(
        'import { Schema } from "effect";',
        'import type { Tickets } from "@acme/model";',
        'import { type Seats } from "@acme/model";',
        "export const UsesType = Schema.Struct({ tickets: Tickets });",
        "export const UsesInlineType = Schema.Struct({ seats: Seats });",
      ),
    );
    expect(sorted(bindings)).toEqual([]);
  });

  test("counts effect/http-api declarations and ErrorReporter.ignore tagged errors as declarative, never HttpApiBuilder or handlers", () => {
    const api = declarativeBindings(
      "src/wire.ts",
      lines(
        'import { ErrorReporter, Schema } from "effect";',
        'import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSchema, HttpApiSecurity } from "effect/http-api";',
        'import { Pulse } from "./pulses.ts";',
        'export class Missing extends Schema.TaggedError<Missing>()("Missing", {}, { httpApiStatus: 404 }) {',
        "  override readonly [ErrorReporter.ignore] = true;",
        "}",
        'export class Session extends HttpApiMiddleware.Service<Session>()("@x/Session", {',
        "  security: { bearer: HttpApiSecurity.bearer },",
        "  error: [Missing],",
        "}) {}",
        'export class ItemsGroup extends HttpApiGroup.make("items")',
        '  .add(HttpApiEndpoint.post("create", "/items", { success: Pulse.pipe(HttpApiSchema.status(201)), error: [Missing] }))',
        "  .middleware(Session) {}",
        'export class Api extends HttpApi.make("app").add(ItemsGroup) {}',
      ),
    );
    expect(sorted(api)).toEqual(["<module>", "Api", "ItemsGroup", "Missing", "Session"]);

    const nonDeclarative = declarativeBindings(
      "src/handlers.ts",
      lines(
        'import { ErrorReporter, Schema } from "effect";',
        'import { HttpApiBuilder, HttpApiEndpoint, HttpApiGroup } from "effect/http-api";',
        'import * as Http from "effect/http-api";',
        'import { Api, Missing } from "./wire.ts";',
        "export const Live = HttpApiBuilder.api(Api);",
        "export const NsLive = Http.HttpApiBuilder.api(Api);",
        'export class FilteredGroup extends HttpApiGroup.make("f")',
        '  .add(HttpApiEndpoint.post("add", "/add", { payload: Schema.String.pipe(Schema.filter((s) => s.length > 0)) })) {}',
        'export class BadError extends Schema.TaggedError<BadError>()("BadError", {}) {',
        "  override readonly [ErrorReporter.ignore] = Boolean(Missing);",
        "}",
        'export class StaticIgnore extends Schema.TaggedError<StaticIgnore>()("StaticIgnore", {}) {',
        "  static readonly [ErrorReporter.ignore] = true;",
        "}",
        'export class WithMethod extends Schema.TaggedError<WithMethod>()("WithMethod", {}) {',
        "  override readonly [ErrorReporter.ignore] = true;",
        "  reason() { return 'no'; }",
        "}",
        'export class DecoratedMember extends Schema.TaggedError<DecoratedMember>()("DecoratedMember", {}) {',
        "  @((t: unknown) => t) readonly [ErrorReporter.ignore] = true;",
        "}",
        "@((t: unknown) => t)",
        'export class DecoratedClass extends Schema.TaggedError<DecoratedClass>()("DecoratedClass", {}) {}',
        'export class ComputedKey extends HttpApiGroup.make("c")',
        '  .add(HttpApiEndpoint.get("x", "/x", { [(() => "success")()]: Schema.String })) {}',
        'export const ComputedMember = Http.HttpApiGroup[(() => "make")()]("m");',
      ),
    );
    expect(sorted(nonDeclarative)).toEqual([]);

    const mixed = declarativeBindings(
      "src/mixed-wire.ts",
      lines(
        'import { Schema } from "effect";',
        'import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";',
        "const check = (s: string) => s.length > 0;",
        "export const Validated = Schema.String.pipe(Schema.filter(check));",
        'export class Group extends HttpApiGroup.make("g")',
        '  .add(HttpApiEndpoint.post("add", "/add", { payload: Validated })) {}',
        'export class BadGroup extends HttpApiGroup.make("b")',
        '  .add(HttpApiEndpoint.post("add", "/add", { payload: Schema.String.pipe(Schema.filter(check)) })) {}',
      ),
    );
    expect(sorted(mixed)).toEqual(["Group"]);
  });
});

describe("declarativeBindings on schema helpers", () => {
  test("counts RegExp patterns, Effect.succeed defaults, and Object.keys inside Schema calls as declarative", () => {
    const bindings = declarativeBindings(
      "src/fields.ts",
      lines(
        'import { Effect, Schema } from "effect";',
        'import * as Defaults from "effect/Effect";',
        'import { CODE_LENGTH, compute } from "@acme/model";',
        "export const Code = Schema.String.check(Schema.isPattern(new RegExp(`^\\\\d{${CODE_LENGTH}}$`)));",
        "export const Row = Schema.Struct({",
        "  hidden: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),",
        "  note: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Defaults.succeed(null))),",
        "  tags: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),",
        "});",
        "export const Keys = Schema.Literals(Object.keys(Row.fields));",
        "export const Computed = Schema.String.check(Schema.isPattern(new RegExp(compute())));",
        "export const Dated = Schema.Struct({ at: Schema.Literal(new Date()) });",
        "export const Ran = Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.sync(() => true)));",
        "export const Mapped = Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(compute())));",
        "export const Values = Schema.Literals(Object.values(Row.fields));",
        "export const Bare = Effect.succeed(1);",
        "export const Names = Object.keys({ a: 1 });",
      ),
    );
    expect(sorted(bindings)).toEqual(["Code", "Keys", "Row"]);

    const shadowed = declarativeBindings(
      "src/shadowed.ts",
      lines(
        'import { Schema } from "effect";',
        "export const Code = Schema.String.check(Schema.isPattern(new RegExp('^a$')));",
        "function RegExp(pattern: string) { return new globalThis.RegExp(pattern); }",
      ),
    );
    expect(sorted(shadowed)).toEqual([]);

    const destructured = declarativeBindings(
      "src/destructured.ts",
      lines(
        'import { Schema } from "effect";',
        "const { RegExp } = globalThis;",
        "export const Code = Schema.String.check(Schema.isPattern(new RegExp('^a$')));",
      ),
    );
    expect(sorted(destructured)).toEqual([]);
  });

  test("counts an expression-bodied schema combinator and its calls as declarative, never one with logic, a callback, or a decoder", () => {
    const bindings = declarativeBindings(
      "src/combinators.ts",
      lines(
        'import { Schema } from "effect";',
        'import { HttpApiEndpoint } from "effect/http-api";',
        'import { isOpen, applyDiscount, charge, SECRET } from "@acme/model";',
        'import { Effect } from "effect";',
        "const between = (minimum: number, maximum: number) =>",
        "  Schema.Int.check(Schema.isBetween({ minimum, maximum }));",
        "export const strictFields = <F extends Schema.Struct.Fields>(schema: Schema.Struct<F>) =>",
        "  Schema.StructWithRest(schema, [Schema.Record(Schema.String, Schema.Unknown)]).check(",
        "    Schema.isPropertyNames(Schema.Literals(Object.keys(schema.fields))),",
        "  );",
        "export const Item = Schema.Struct({ price: between(100, 10_000) });",
        "export const Strict = Schema.Union([strictFields(Item)]);",
        "export const Block = (n: number) => { return Schema.Int.check(Schema.isBetween({ minimum: n, maximum: 9 })); };",
        "export const Branch = (open: boolean) => (open ? Schema.String : Schema.Int);",
        "export const InnerBranch = (n: number) => Schema.Literals([n > 1 ? 1 : 2]);",
        "export const Filtered = (n: number) => Schema.Int.check(Schema.makeFilter((x) => x > n));",
        "export const Predicate = Schema.String.check(Schema.makeFilter(isOpen));",
        "export const Callback = (f: () => number) => Schema.Literal(f());",
        "export const isItem = (value: unknown) => Schema.is(Item)(value);",
        "export const decodes = (schema: Schema.Top) => Schema.decodeUnknownSync(schema);",
        "export const mk = (x: { readonly a: string }) => Schema.Struct({ a: Schema.String }).make(x);",
        "export const mkOpt = (x: { readonly a: string }) => Schema.Struct({ a: Schema.String }).makeOption(x);",
        "export const mkEff = (x: { readonly a: string }) => Schema.Struct({ a: Schema.String }).makeEffect(x);",
        "export const mkRow = (x: { readonly price: number }) => Item.make(x);",
        "export const settle = (order: Schema.Top) => order.pipe(applyDiscount);",
        "export const safe = (self: Effect.Effect<number>) => self.pipe(Effect.orDie, Effect.scoped, charge);",
        "export const guard = (user: Schema.Top, req: unknown) => user.check(req, SECRET);",
        "export const nested = (order: Schema.Top) => Schema.Struct({ a: order.pipe(applyDiscount) });",
        "export const shadowed = (Item: Schema.Top) => Item.pipe(applyDiscount);",
        "const optional = (s: Schema.Top) => Schema.NullOr(s);",
        "export const shadowedComb = (optional: (s: Schema.Top) => Schema.Top) => optional(Schema.String);",
        "export const shadowedNested = (optional: (s: Schema.Top) => Schema.Top) => Schema.NullOr(optional(Schema.String));",
        "export const Defaulted = (n = 1) => Schema.Literal(n);",
        "export const later = async (n: number) => Schema.Literal(n);",
        "export const endpoint = (path: string) => HttpApiEndpoint.get(path, '/x', {});",
        "export const compute = (n: number) => n + 1;",
        "export const UsesLogic = Schema.Struct({ n: Branch(true), m: Filtered(1) });",
        "export function declared(n: number) { return Schema.Literal(n); }",
      ),
    );
    expect(sorted(bindings)).toEqual(["between", "Item", "optional", "Strict", "strictFields"]);
  });

  test("follows combinators across relative imports, re-exports, and import cycles, and stops at the package boundary", () => {
    const root = scratch.make();
    const combinator = "(max: number) => Schema.String.check(Schema.isMaxLength(max));";
    writeFiles(root, {
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/wire" }),
      ),
      "src/text.ts": lines(
        'import { Schema } from "effect";',
        'import { wrap } from "./api.ts";',
        `export const short = ${combinator}`,
        "export const checked = (max: number) => Schema.String.check(Schema.makeFilter((s) => s.length < max));",
        "export const Wrapped = Schema.Array(wrap(Schema.String));",
      ),
      "src/index.ts": lines(
        'export * from "./text.ts";',
        'export { short as brief } from "./text.js";',
      ),
      "src/reexport.ts": lines(
        'import { Schema } from "effect";',
        'export * from "./text.ts";',
        "export const short = (max: number) => Schema.String.check(Schema.makeFilter((s) => s.length < max));",
      ),
      "nested/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/nested" }),
      ),
      "nested/text.ts": lines(
        'import { Schema } from "effect";',
        `export const outside = ${combinator}`,
      ),
    });
    const path = join(root, "src/api.ts");
    const code = lines(
      'import { Schema } from "effect";',
      'import { brief, checked, missing } from "./index.ts";',
      'import { short as overridden } from "./reexport.ts";',
      'import { short as shortText } from "./text";',
      'import { outside } from "../nested/text.ts";',
      "export const wrap = (schema: Schema.Top) => Schema.NullOr(schema);",
      "export const Direct = Schema.Struct({ name: shortText(5) });",
      "export const Renamed = Schema.Struct({ name: brief(5) });",
      "export const Overridden = Schema.Struct({ name: overridden(5) });",
      "export const Checked = Schema.Struct({ name: checked(5) });",
      "export const Missing = Schema.Struct({ name: missing(5) });",
      "export const Outside = Schema.Struct({ name: outside(5) });",
    );
    writeFiles(root, { "src/api.ts": code });
    expect(sorted(declarativeBindings(path, code))).toEqual(["Direct", "Renamed", "wrap"]);
    const text = join(root, "src/text.ts");
    expect(sorted(declarativeBindings(text, readFileSync(text, "utf8")))).toEqual([
      "short",
      "Wrapped",
    ]);
  });
});

const packageJson = (name: string): string =>
  Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name }));

function bindingsOf(
  files: Readonly<Record<string, string>>,
  source = "src/code.ts",
): ReadonlyArray<string> {
  const root = scratch.make();
  writeFiles(root, { "package.json": packageJson("@acme/theme"), ...files });
  return sorted(declarativeBindings(join(root, source), files[source] ?? ""));
}

const PALETTE = lines(
  'export const PALETTE = { bg: "#000", nested: { fg: "#fff" } } as const;',
  'export const ITEMS = ["a", "b"];',
  'export const KEY = "bg";',
  "export default PALETTE;",
);

describe("declarativeBindings on constants of another file", () => {
  test("counts plain data composed from imported constants as declarative, with no unowned code", () => {
    const code = lines(
      'import DEFAULT, { ITEMS, KEY, PALETTE } from "./palette.ts";',
      'import * as Palette from "./palette.ts";',
      'import { BRAND, PALETTE as SHEET } from "./index.ts";',
      "export const Appearance = { bg: PALETTE.bg, fg: PALETTE.nested.fg };",
      'export const List = [...ITEMS, "extra", KEY];',
      "export const Spread = { ...PALETTE, [KEY]: PALETTE[KEY] };",
      "export const Text = `1px solid ${PALETTE.bg}`;",
      "export const Alias = PALETTE;",
      "export const FromDefault = { bg: DEFAULT.bg };",
      "export const FromNamespace = { ...Palette.PALETTE, key: Palette.KEY };",
      "export const FromBarrel = [SHEET.bg, BRAND];",
      "export const Chained = { bg: Appearance.bg };",
    );
    const bindings = bindingsOf({
      "src/palette.ts": PALETTE,
      "src/index.ts": lines(
        'export * from "./palette.ts";',
        'export { KEY as BRAND } from "./palette.ts";',
      ),
      "src/code.ts": code,
    });
    const names = [
      "Alias",
      "Appearance",
      "Chained",
      "FromBarrel",
      "FromDefault",
      "FromNamespace",
      "List",
      "Spread",
      "Text",
    ];
    expect(bindings).toEqual(names);
    const ownership = unownedMutants(
      { baseline: [], results: Array.map(names, (name) => unowned(name, `code.ts:${name}`)) },
      new Set(Array.map(bindings, (name) => `src/errors.ts#${name}`)),
    );
    expect(ownership.functions).toEqual([]);
  });

  test("follows a constant through every file it is composed from, and stops at the first computed one", () => {
    expect(
      bindingsOf({
        "src/base.ts": "export const BASE = 4; export const NOW = Date.now();",
        "src/scale.ts": lines(
          'import { BASE, NOW } from "./base.ts";',
          "export const SCALE = { small: BASE };",
          "export const STAMP = { at: NOW };",
        ),
        "src/code.ts": lines(
          'import { SCALE, STAMP } from "./scale.ts";',
          "export const Good = { gap: SCALE.small };",
          "export const Bad = { at: STAMP.at };",
        ),
      }),
    ).toEqual(["Good"]);
  });

  test("keeps a constant that reads a computed, mutable, missing, type-only, or external import non-declarative", () => {
    const imported = [
      "computed",
      "random",
      "arrow",
      "combinator",
      "fn",
      "gen",
      "made",
      "mutable",
      "picked",
      "destructured",
      "Runner",
      "Reexported",
      "missing",
    ];
    const bindings = bindingsOf({
      "src/values.ts": lines(
        'import { Effect, Schema } from "effect";',
        "export const computed = compute();",
        "export const random = Math.random();",
        "export const arrow = () => 1;",
        "export const combinator = (n: number) => Schema.Literal(n);",
        "export function fn() { return 1; }",
        "export const gen = Effect.gen(function* () { return 1; });",
        "export const made = new Map();",
        "export let mutable = 1;",
        "export const picked = process.env.CI ? 1 : 2;",
        "export const { destructured } = { destructured: 1 };",
        "export class Runner { run() { return 1; } }",
        'export { EXTERNAL as Reexported } from "@acme/other";',
      ),
      "src/palette.ts": PALETTE,
      "src/code.ts": lines(
        `import { ${Array.join(imported, ", ")} } from "./values.ts";`,
        'import * as Values from "./values.ts";',
        'import { EXTERNAL } from "@acme/other";',
        'import type { PALETTE } from "./palette.ts";',
        'import { type KEY } from "./palette.ts";',
        ...Array.flatMap(imported, (name) => [
          `export const Value_${name} = ${name};`,
          `export const Object_${name} = { a: ${name} };`,
          `export const Member_${name} = [${name}.a];`,
          `export const Namespace_${name} = [Values.${name}];`,
        ]),
        "export const All = { ...Values };",
        "export const Outside = { a: EXTERNAL.a };",
        "export const Typed = PALETTE.bg;",
        "export const InlineTyped = KEY;",
      ),
    });
    expect(bindings).toEqual([]);
  });

  test("keeps a call on an imported constant, and a function applied to an imported schema, non-declarative", () => {
    expect(
      bindingsOf({
        "src/palette.ts": PALETTE,
        "src/values.ts": lines(
          'import { Schema } from "effect";',
          "export const Name = Schema.String;",
          'export const METHOD = "makeFilter";',
          "export const isOpen = (value: string) => value.length > 0;",
        ),
        "src/code.ts": lines(
          'import { Schema, SchemaTransformation } from "effect";',
          'import { ITEMS, PALETTE } from "./palette.ts";',
          'import { isOpen, METHOD, Name } from "./values.ts";',
          'import { applyDiscount } from "@acme/other";',
          'export const Branded = Name.pipe(Schema.brand("Name"));',
          'export const Told = Name.annotate({ description: "A name" });',
          "const Local = Name;",
          "const Fields = { name: Name };",
          "export const Joined = ITEMS.join();",
          "export const Mapped = ITEMS.map((item) => item);",
          "export const Called = isOpen(PALETTE.bg);",
          "export const Applied = Name.pipe(applyDiscount);",
          "export const AppliedLocal = Local.pipe(applyDiscount);",
          "export const AppliedField = Fields.name.pipe(applyDiscount);",
          'export const AppliedLater = Name.pipe(Schema.brand("Name")).pipe(applyDiscount);',
          'export const Made = Name.pipe(Schema.brand("Name")).make("a");',
          "export const Checked = Name.check(isOpen);",
          "export const Filtered = Name.check(Schema.makeFilter(isOpen));",
          "export const Grouped = Name.check(Schema.makeFilterGroup([isOpen]));",
          "export const Hidden = Schema[METHOD](isOpen);",
          "export const Decoded = Name.pipe(Schema.decodeTo(Schema.Int, SchemaTransformation.transform({ decode: isOpen, encode: isOpen })));",
          'export const Wrapper = () => Name.pipe(Schema.brand("Name"));',
        ),
      }),
    ).toEqual(["Branded", "Fields", "Local", "Told"]);
  });

  test("ends on import cycles, and counts only the constants a cycle does not feed", () => {
    const files = {
      "src/a.ts": lines(
        'import { B, LOOP_B } from "./b.ts";',
        'import { SELF as OWN } from "./a.ts";',
        "export const BASE = 1;",
        "export const A = { b: B };",
        "export const LOOP_A = [LOOP_B];",
        "export const SELF = [OWN];",
      ),
      "src/b.ts": lines(
        'import { BASE, LOOP_A } from "./a.ts";',
        "export const B = { base: BASE };",
        "export const LOOP_B = [LOOP_A];",
      ),
      "src/ring.ts": 'export * from "./gnir.ts";',
      "src/gnir.ts": 'export * from "./ring.ts";',
      "src/code.ts": 'import { LOST } from "./ring.ts"; export const Lost = [LOST];',
    };
    expect(bindingsOf(files, "src/a.ts")).toEqual(["A", "BASE"]);
    expect(bindingsOf(files, "src/b.ts")).toEqual(["B"]);
    expect(bindingsOf(files)).toEqual([]);
  });
});

describe("declarativeBindings on Config declarations", () => {
  const CONFIG = lines(
    'import { Config, Effect, Schema } from "effect";',
    'import * as Env from "effect/Config";',
    'import { Codec, EXTERNAL, mapPort } from "@acme/other";',
    'import { DEFAULTS, HOST, Port, compute } from "./defaults.ts";',
    "const PORT = Config.Number('PORT');",
    "const GROUP = { port: Config.Port('PORT') };",
  );
  const DEFAULTS = lines(
    'import { Config, Schema } from "effect";',
    "export const DEFAULTS = { port: 3000 };",
    'export const HOST = Config.String("HOST");',
    "export const Port = Schema.Int;",
    "export const compute = () => 1;",
  );
  const declares = (expression: string): boolean =>
    bindingsOf({
      "src/defaults.ts": DEFAULTS,
      "src/code.ts": lines(CONFIG, `export const Value = ${expression};`),
    }).includes("Value");

  test("counts constructors, combinators, pipes, and schemas over declarations as declarative", () => {
    for (const expression of [
      'Config.String("API_KEY")',
      'Config.Redacted("SECRET")',
      'Config.Boolean("FLAG")',
      'Config.Int("LIMIT")',
      'Config.URL("BASE_URL")',
      'Config.Literals(["a", "b"], "MODE")',
      'Config.string("API_KEY")',
      'Config.number("PORT")',
      'Config.redacted("SECRET")',
      'Config.boolean("FLAG")',
      'Config.integer("LIMIT")',
      'Config.url("BASE_URL")',
      'Config.literal("a", "b")("MODE")',
      'Env.String("API_KEY")',
      "Config.succeed(DEFAULTS.port)",
      "Config.option(PORT)",
      "Config.withDefault(PORT, DEFAULTS.port)",
      "Config.withDefault(3000)(PORT)",
      'Config.nested(PORT, "APP")',
      'Config.all({ port: PORT, host: HOST, key: Config.Redacted("KEY") })',
      "Config.all([PORT, GROUP.port])",
      'Config.schema(Schema.Struct({ port: Schema.Int }), "db")',
      'Config.schema(Port, "PORT")',
      'Config.schema(Codec, "PORT")',
      'Config.Array(Schema.String, { separator: ";" })',
      'PORT.pipe(Config.withDefault(3000), Config.nested("APP"), Config.withDescription("Port"))',
      "HOST.pipe(Config.option)",
      "PORT.pipe(Config.option)",
      'Config.all({ port: PORT }).pipe(Config.nested("APP"))',
    ]) {
      expect(declares(expression), expression).toBe(true);
    }
  });

  test("never counts a transform, a function, a computed value, or an unknown import in a Config as declarative", () => {
    for (const expression of [
      "Config.map(PORT, (port) => port + 1)",
      "Config.map(PORT, mapPort)",
      "Config.map(PORT, DEFAULTS)",
      "Config.mapOrFail(PORT, (port) => port)",
      "Config.mapAttempt(PORT, (port) => port)",
      "Config.mapEffect(PORT, (port) => Effect.succeed(port))",
      "Config.flatMap(PORT, () => PORT)",
      "Config.validate(PORT, { message: 'bad', validation: (port) => port > 0 })",
      "Config.orElse(PORT, () => PORT)",
      "Config.fail('bad')",
      "Config.succeed(compute())",
      "Config.succeed(EXTERNAL)",
      "Config.succeed(() => 1)",
      "Config.succeed(Date.now())",
      "Config.withDefault(PORT, compute())",
      "Config.withDefault(PORT, EXTERNAL)",
      "Config.withDefault(PORT, process.env.PORT)",
      "Config.withDefault(PORT, function () { return 1; })",
      "Config.String(compute())",
      "Config.String(EXTERNAL)",
      "Config.all({ port: Config.map(PORT, mapPort) })",
      "Config.all({ port: EXTERNAL })",
      "Config.schema(Schema.String.check(Schema.makeFilter((s) => s.length > 0)), 'A')",
      "Config.schema(compute(), 'A')",
      "Config.schema(Codec, EXTERNAL)",
      "Config.unknown('A')",
      "Config['map'](PORT, mapPort)",
      "Config[DEFAULTS.port](PORT, mapPort)",
      "PORT.pipe(Config.map((port) => port + 1))",
      "PORT.pipe(Config.map)",
      "PORT.pipe(mapPort)",
      "GROUP.port.pipe(mapPort)",
      "HOST.pipe(mapPort)",
      "PORT.pipe(Config.withDefault(3000)).pipe(mapPort)",
      "Config.withDefault(3000)(EXTERNAL)",
      "Config.String('A').parse(EXTERNAL)",
      "Schema.Struct({ port: PORT.pipe(mapPort) })",
      "(name: string) => Config.String(name)",
      "() => Config.String('A')",
      "Config",
      "Config.option",
    ]) {
      expect(declares(expression), expression).toBe(false);
    }
  });

  test("never counts a Config from outside effect as declarative", () => {
    for (const source of ["./config.ts", "@acme/config"]) {
      expect(
        bindingsOf({
          "src/config.ts": "export const Config = { String: (name: string) => name };",
          "src/code.ts": `import { Config } from "${source}"; export const Key = Config.String("KEY");`,
        }),
      ).toEqual([]);
    }
  });
});

const SCHEMAS = lines(
  'import { Schema } from "effect";',
  'import { Tickets } from "./tickets.ts";',
  "export const Told = Schema.Struct({ tickets: Schema.optional(Schema.NullOr(Tickets)) });",
  "export const isTold = (value: unknown): boolean => Schema.is(Told)(value);",
);

const TICKETS = lines(
  'import { Schema } from "effect";',
  "export const Tickets = Schema.Array(Schema.String);",
);

function schemaPackage(root: string): string {
  return fixturePackage(join(root, "adult"), "@fixture/adult", {
    "src/adult.ts": ADULT,
    "src/adult.oracle.test.ts": adultOracle(),
    "src/schemas.ts": SCHEMAS,
    "src/tickets.ts": TICKETS,
  });
}

const KILLED = {
  id: "adult.ts:M1",
  outcome: "killed",
  source: "src/adult.ts",
  function: "isAdult",
};

const setupError = (id: string, fn: string) => ({
  id,
  outcome: "setup-error",
  source: "src/schemas.ts",
  function: fn,
});

async function fakeRun(root: string, pkg: string, results: ReadonlyArray<object>) {
  const output = capture();
  const report = { baseline: [{ file: "src/adult.oracle.test.ts", passed: 3 }], results };
  const fake = {
    results: Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(report),
    ),
  };
  const result = await run(root, { cwd: pkg, io: output.io, fake });
  return { result, stdout: output.stdout() };
}

describe("a setup error starship oracle reports", () => {
  test("is a gap inside a schema and outside one, with a hint on how to observe a failed load", async () => {
    const root = scratch.make();
    const pkg = schemaPackage(root);
    const broken = [setupError("schemas.ts:M1", "Told"), setupError("schemas.ts:M2", "isTold")];

    const failed = await fakeRun(root, pkg, [KILLED, ...broken]);
    expect(failed.result.exitCode).toBe(1);
    expect(Array.map(failed.result.packages[0]?.gaps ?? [], (gap) => gap.id)).toEqual([
      "schemas.ts:M1",
      "schemas.ts:M2",
    ]);
    expect(failed.result.packages[0]?.problems).toContain(SETUP_ERROR_HINT);
    expect(failed.stdout).toContain("3 mutant(s), 1 killed, 2 gap(s), 0 unowned");
    expect(failed.stdout).toContain(
      "hint: a setup-error gap means an oracle file failed to load with the mutant in place.",
    );
    expect(failed.stdout).toContain("caught `await import(...)`");

    const passed = await fakeRun(root, pkg, [KILLED]);
    expect(passed.stdout).toContain("1 mutant(s), 1 killed, 0 gap(s), 0 unowned");
    expect(passed.stdout).not.toContain("hint: a setup-error gap");
  });
});
