import { Array, Option, Record, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lines, scratchDirs, writeFiles } from "./runner.testkit.ts";
import { SCHEMA_MISTAKES, schemaMistakes, writeSchemaMistakes } from "./schema-mistakes.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

type Mistakes = ReadonlyArray<readonly [operator: string, replacement: string]>;

const mistakesIn = (code: string): Readonly<Record<string, Mistakes>> =>
  Record.fromEntries(
    Array.map(schemaMistakes("schemas.ts", code).sites, ({ start, end, mistakes }) => [
      String.slice(start, end)(code),
      Array.map(mistakes, ({ operator, replacement }): readonly [string, string] => [
        operator,
        replacement,
      ]),
    ]),
  );

const declaring = (schema: string, ...before: ReadonlyArray<string>): string =>
  lines('import { Effect, Schema } from "effect";', ...before, `export const Told = ${schema};`);

const mistakesOf = (schema: string, ...before: ReadonlyArray<string>): Mistakes | undefined =>
  mistakesIn(declaring(schema, ...before))[schema];

describe("the mistakes of a schema that wraps or holds others", () => {
  test.each([
    ["Schema.optional(Name)", "schema-wrapper-gone", "Name"],
    ["Schema.optionalKey(Name)", "schema-wrapper-gone", "Name"],
    ["Schema.NullOr(Schema.String)", "schema-wrapper-gone", "Schema.String"],
    ["Schema.NullishOr(Name)", "schema-wrapper-gone", "Name"],
    ["Schema.UndefinedOr(Name)", "schema-wrapper-gone", "Name"],
    ["Schema.Array(Name)", "schema-any-value", "Schema.Array(Schema.Unknown)"],
    ["Schema.NonEmptyArray(Name)", "schema-limit-gone", "Schema.Array(Name)"],
    ["Schema.Literal(1)", "schema-any-value", "Schema.Number"],
    ['Schema.Literal("a")', "schema-any-value", "Schema.String"],
    ["Schema.Literal(FIRST)", "schema-any-value", "Schema.Unknown"],
    ['Schema.Literals(["a", "b"])', "schema-member-gone", 'Schema.Literals(["a"])'],
    ['Schema.Literals(["a"])', "schema-any-value", "Schema.String"],
    ["Schema.Literals(NAMES)", "schema-member-gone", "Schema.Literals(NAMES.slice(0, -1))"],
    ["Schema.Union([Name, Age])", "schema-member-gone", "Schema.Union([Name])"],
    [
      "Schema.Record(Schema.String, Age)",
      "schema-any-value",
      "Schema.Record(Schema.String, Schema.Unknown)",
    ],
    ["Schema.Tuple([Name, Age])", "schema-any-value", "Schema.Tuple([Name, Schema.Unknown])"],
    ["Schema.TemplateLiteral([Name])", "schema-any-value", "Schema.String"],
  ])("%s becomes a looser or stricter schema, never undefined", (schema, operator, replacement) => {
    expect(mistakesOf(schema)).toEqual([[operator, replacement]]);
  });

  test.each([
    "Schema.Struct({ name: Name })",
    "Schema.Array(Schema.Unknown)",
    "Schema.Record(Schema.String, Schema.Unknown)",
    "Schema.Literal(null)",
    "Schema.Union([Name])",
    "Name.annotate({ title: 'a name' })",
  ])("%s has none, because its parts or nothing at all can be wrong", (schema) => {
    expect(mistakesOf(schema, "const Name = Schema.String;")).toEqual([]);
  });

  test("a list from a constant of the file loses its last member too", () => {
    const code = declaring("Schema.Literals(KINDS)", 'const KINDS = ["a", "b"] as const;');
    expect(mistakesIn(code)["Schema.Literals(KINDS)"]).toEqual([
      ["schema-member-gone", 'Schema.Literals(["a"])'],
    ]);
  });
});

describe("the mistakes of a check", () => {
  test.each([
    ["Schema.isGreaterThan(0)", "schema-limit-moved", "Schema.isGreaterThanOrEqualTo(0)"],
    ["Schema.isLessThanOrEqualTo(9)", "schema-limit-moved", "Schema.isLessThan(9)"],
    ["Schema.isMinLength(1)", "schema-limit-moved", "Schema.isMinLength(0)"],
    ["Schema.isMaxLength(LONGEST)", "schema-limit-moved", "Schema.isMaxLength((LONGEST) + 1)"],
    ["Schema.isUUID()", "schema-check-gone", "Schema.makeFilter(() => true)"],
    ["Schema.isPattern(/a|b/)", "schema-check-gone", "Schema.makeFilter(() => true)"],
    ["Schema.isPattern(/^a/)", "schema-pattern-start", "Schema.isPattern(/a/)"],
    [
      globalThis.String.raw`Schema.isPattern(/a\$/)`,
      "schema-check-gone",
      "Schema.makeFilter(() => true)",
    ],
  ])("%s becomes a check that is slightly wrong", (check, operator, replacement) => {
    const found = mistakesIn(declaring(`Schema.String.check(${check})`));
    expect(found[check]).toEqual([[operator, replacement]]);
    expect(found[`Schema.String.check(${check})`]).toEqual([]);
  });

  test("a pattern loses its start, then its end, also when a constant holds it", () => {
    const code = declaring(
      "Schema.String.check(Schema.isPattern(LAST4))",
      globalThis.String.raw`const LAST4 = /^\d{4}$/u;`,
    );
    expect(mistakesIn(code)["Schema.isPattern(LAST4)"]).toEqual([
      ["schema-pattern-start", globalThis.String.raw`Schema.isPattern(/\d{4}$/u)`],
      ["schema-pattern-end", globalThis.String.raw`Schema.isPattern(/^\d{4}/u)`],
    ]);
  });

  test("a check that is no plain filter, or a step that changes the value, goes as a whole", () => {
    expect(mistakesOf("Name.check(isKnown)", "const Name = Schema.String;")).toEqual([
      ["schema-check-gone", "Name"],
    ]);
    expect(
      mistakesOf("Schema.String.pipe(Schema.decodeTo(Age, trim), Schema.brand('Age'))"),
    ).toEqual([["schema-step-gone", "Schema.String.pipe(Schema.brand('Age'))"]]);
  });
});

describe("the calls that keep the undefined mutant", () => {
  test("are the ones that run a schema or are no part of one", () => {
    const code = lines(
      'import { Effect, Schema } from "effect";',
      "const Name = Schema.String;",
      "export const isName = (value: unknown): boolean => Schema.is(Name)(value);",
      "export const read = Schema.decodeUnknownSync(Name);",
      "export const total = (prices: ReadonlyArray<number>): number => Math.max(...prices);",
      "export const run = Effect.succeed(1);",
    );
    expect(schemaMistakes("read.ts", code)).toEqual({ sites: [] });
  });

  test("are all calls of a file without a schema", () => {
    const code = lines("export const list = Array(3);", "export const first = String(1);");
    expect(schemaMistakes("plain.ts", code)).toEqual({ sites: [] });
  });
});

const stepsGone = (code: string): ReadonlyArray<string> =>
  Array.flatMap(schemaMistakes("schemas.ts", code).sites, ({ mistakes }) =>
    Array.flatMap(mistakes, ({ operator, replacement }) =>
      operator === "schema-step-gone" ? [replacement] : [],
    ),
  );

const running = (body: string): string =>
  lines(
    'import { Effect, Schema } from "effect";',
    "const S = Schema.Struct({ name: Schema.String });",
    "const readJson = Schema.decodeUnknownEffect(Schema.fromJsonString(S));",
    "const decode = Schema.decodeUnknownEffect;",
    `export const run = (x: unknown) => ${body};`,
  );

describe("the steps after a call that leaves the schema", () => {
  test.each([
    "Schema.decodeUnknownEffect(S)(x).pipe(Effect.orDie)",
    "readJson(x).pipe(Effect.orDie)",
    "decode(S)(x).pipe(Effect.orDie)",
    "Schema.encodeEffect(S)(x).pipe(Effect.mapError(String), Effect.orDie)",
    "Schema.decodeUnknownEffect(S)(x).pipe(Effect.orDie).pipe(Effect.asVoid)",
    "Schema.decodeUnknownOption(S)(x).pipe(Option.getOrThrow)",
    "Schema.toEncoderXml(S)(x).pipe(Effect.orDie)",
    "S.makeEffect(x).pipe(Effect.orDie)",
    "S.makeOption(x).pipe(Option.getOrThrow)",
    "x.pipe(Schema.decodeUnknownEffect(S), Effect.orDie)",
  ])("%s keeps them", (body) => {
    expect(stepsGone(running(body))).toEqual([]);
  });

  test.each([
    ["Schema.String.pipe(Schema.check(isKnown))", "Schema.String"],
    ["S.pipe(custom)", "S"],
    ["S.pipe(custom, Schema.brand('S'))", "S.pipe(Schema.brand('S'))"],
    ["Schema.make(ast).pipe(custom)", "Schema.make(ast)"],
  ])("%s still loses the step that changes the schema", (body, replacement) => {
    expect(stepsGone(running(body))).toEqual([replacement]);
  });
});

const skippedIn = (code: string): ReadonlyArray<string> | undefined => {
  const { skipSpans } = schemaMistakes("run.ts", code);
  return skipSpans === undefined
    ? undefined
    : Array.map(skipSpans, ({ start, end }) => String.slice(start, end)(code));
};

const skipped = (call: string): ReadonlyArray<string> | undefined =>
  skippedIn(
    lines(
      'import { Effect, Schema } from "effect";',
      'import * as other from "./other.ts";',
      'import { Colour, tracer } from "./colour.ts";',
      "const Name = Schema.String;",
      'const Shade = Colour.pipe(Schema.brand("Shade"));',
      "const opt = (schema: Schema.Top) => Schema.optionalKey(schema);",
      "class Row extends Schema.Opaque<Row>()(Schema.Struct({ name: Name })) {}",
      "class Plain extends Base {}",
      `export const città = ${call};`,
    ),
  );

describe("the concurrency of an Effect call", () => {
  test.each([
    ["Effect.forEach(items, fn, { concurrency: 1 })", "concurrency: 1"],
    ["Effect.forEach(items, fn, { concurrency: 64 })", "concurrency: 64"],
    ['Effect.forEach(items, fn, { concurrency: "unbounded" })', 'concurrency: "unbounded"'],
    ['Effect.forEach(items, fn, { concurrency: "inherit" })', 'concurrency: "inherit"'],
    ["Effect.forEach(items, fn, { concurrency: LIMIT })", "concurrency: LIMIT"],
    ["Effect.forEach(items, fn, { concurrency })", "concurrency"],
    ["Effect.forEach(items, fn, { concurrency: cores * 2 + 1 })", "concurrency: cores * 2 + 1"],
    ["Effect.forEach(fn, { concurrency: 3 })", "concurrency: 3"],
    ["Effect.forEach(fn, { concurrency: 3 })(items)", "concurrency: 3"],
    ["items.pipe(Effect.forEach(fn, { concurrency: 3 }))", "concurrency: 3"],
    ["Effect.forEach(items, fn, { discard: true, 'concurrency': 2 })", "'concurrency': 2"],
    ["Effect.forEach(items, fn, { ...rest, concurrency: 1 })", "concurrency: 1"],
    ["Effect.forEach(items, fn, { concurrency: 1, ...rest })", "concurrency: 1"],
    ["Effect.forEach(items, fn, { concurrency: 2, discard: true } as const)", "concurrency: 2"],
    ['Effect.all(xs, { concurrency: 2, mode: "result" })', "concurrency: 2"],
    ["Effect.filter(xs, fn, { concurrency: 2 })", "concurrency: 2"],
    ["Effect.filter(fn, { concurrency: 2 })", "concurrency: 2"],
    ["Effect.partition(xs, fn, { concurrency: 2 })", "concurrency: 2"],
    ["Effect.partition(fn, { concurrency: 2 })", "concurrency: 2"],
    ["Effect.validate(xs, fn, { concurrency: 2 })", "concurrency: 2"],
    ["Effect.validate(fn, { concurrency: 2 })", "concurrency: 2"],
  ])("%s skips %s and no other option", (call, field) => {
    expect(skipped(call)).toEqual([field]);
  });

  test.each([
    'Effect.forEach(items, fn, { discard: true, batching: true, mode: "result" })',
    "Effect.forEach(items, fn, { [concurrency]: 1 })",
    "Effect.forEach([{ concurrency: 1 }], fn)",
    "Effect.forEach(items, () => ({ concurrency: 1 }), { discard: true })",
    "Effect.all({ concurrency: 1 })",
    "Effect.succeed(fn, { concurrency: 1 })",
    "other.forEach(items, fn, { concurrency: 1 })",
  ])("%s skips none", (call) => {
    expect(skipped(call)).toBeUndefined();
  });
});

const DOCS = [
  'description: "A name"',
  'title: "Name"',
  'documentation: "Told."',
  "examples: [{ a: 1, ok: true }]",
  'identifier: "Name"',
  'summary: "Short."',
  "deprecated: true",
];

const BEHAVIOR = [
  'message: () => "bad"',
  'messageMissingKey: "missing"',
  'messageUnexpectedKey: "extra"',
  'expected: "a name"',
  'default: "Ada"',
  "jsonSchema: { a: 1 }",
  "toJsonSchema: () => ({})",
  "decodingFallback: fallback",
  "equivalence: same",
  "arbitrary: names",
  "pretty: print",
  "readOnly: true",
  "writeOnly: true",
  'format: "email"',
  'contentEncoding: "base64"',
  'contentMediaType: "text/plain"',
  "contentSchema: Name",
];

describe("the documentation of a schema", () => {
  test.each([
    "Schema.String.annotate(%)",
    "Schema.String.annotateKey(%)",
    "Schema.String.annotateEncoded(%)",
    "Name.annotate(%)",
    "Schema.Struct({ name: Name }).annotate(%)",
    "Name.pipe(Schema.annotate(%))",
    "Name.pipe(Schema.annotateKey(%))",
    "Name.pipe(Schema.annotateEncoded(%))",
    "Schema.annotate(%)(Name)",
    "Colour.annotate(%)",
    "Colour.annotateKey(%)",
    "Colour.annotateEncoded(%)",
    "Colour.fields.red.annotate(%)",
    "Colour.pipe(Schema.optionalKey).annotate(%)",
    "Colour.check(isKnown).annotate(%)",
    "Shade.annotate(%)",
    "other.Colour.annotate(%)",
    "Row.annotate(%)",
    "Schema.Struct({ colour: Colour.annotateKey(%) })",
    "(what: string) => Colour.annotate(%)",
    "Schema.isMaxLength(3, %)",
    "Schema.isTrimmed(%)",
    "Schema.makeFilter(isKnown, %)",
    "Schema.String.check(Schema.isPattern(/^a/, %))",
  ])("%s skips each documentation key and keeps each key that changes behavior", (form) => {
    const annotated = (fields: ReadonlyArray<string>): string =>
      String.replace("%", `{ ${Array.join(fields, ", ")} }`)(form);
    expect(skipped(annotated([...BEHAVIOR, ...DOCS]))).toEqual(DOCS);
    expect(skipped(annotated(BEHAVIOR))).toBeUndefined();
  });

  test.each([
    'Name.describe("A name")',
    'Schema.String.describe("A name")',
    'Name.pipe(Schema.describe("A name"))',
    'Schema.describe("A name")(Name)',
  ])("%s skips the text, and the call has no mistake", (call) => {
    expect(skipped(call)).toEqual(['"A name"']);
    const sites = mistakesIn(declaring(call, "const Name = Schema.String;"));
    expect(Array.flatten(Record.values(sites))).toEqual([]);
    expect(Record.keys(sites)).toContain(call);
  });

  test.each([
    ["Schema.String.annotate({ description })", "description"],
    ["Colour.annotate({ message, title })", "title"],
    [
      'Schema.Struct({ colour: opt(Colour).annotate({ format: "hex", title: "Colour" }) })',
      'title: "Colour"',
    ],
    ["Schema.isTrimmed({ expected, description })", "description"],
    ["Colour.annotate({ description: what })", "description: what"],
  ])("%s skips only %s", (call, field) => {
    expect(skipped(call)).toEqual([field]);
  });

  test.each([
    "Colour.annotate({ description: what })",
    "Colour.annotate(docs)",
    "other.Colour.annotateKey({ description: what })",
    "Row.annotateEncoded({ description: what })",
  ])("%s never becomes undefined inside a function", (call) => {
    const code = lines(
      'import { Schema } from "effect";',
      'import * as other from "./other.ts";',
      'import { Colour } from "./colour.ts";',
      "class Row extends Schema.Opaque<Row>()(Schema.Struct({ name: Schema.String })) {}",
      `export const told = (what: string) => ${call};`,
    );
    expect(mistakesIn(code)[call]).toEqual([]);
    const plain = String.replace('import { Schema } from "effect";', "")(code);
    expect(schemaMistakes("run.ts", plain)).toEqual({ sites: [] });
  });

  test.each([
    'tracer.annotate("title", { description: "A name" })',
    'tracer.start().annotate({ description: "A name" })',
    'Plain.annotate({ description: "A name" })',
    'Row.make(raw).annotate({ description: "A name" })',
    'Schema.isSchema({ description: "A name" })',
    'other.annotate({ description: "A name" })',
    'other.describe("A name", { description: "A name" })',
    'Schema.decodeUnknownSync(Name)(raw).annotate({ description: "A name" })',
    'Schema.Struct({ description: Name, title: Schema.Literal("a") })',
    'Name.annotate({ [description]: "A name" })',
  ])("%s skips none", (call) => {
    expect(skipped(call)).toBeUndefined();
  });
});

describe("the list that the mutation step reads", () => {
  test("holds a source with only spans to skip", () => {
    const pkg = scratch.make();
    const code = lines(
      'import { Effect } from "effect";',
      "export const run = Effect.all([], { concurrency: 1 });",
    );
    writeFiles(pkg, { "src/run.ts": code });

    writeSchemaMistakes(pkg, ["src/run.ts"]);

    const start = Option.getOrElse(String.indexOf("concurrency")(code), () => -1);
    expect(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(
        readFileSync(join(pkg, SCHEMA_MISTAKES), "utf8"),
      ).pipe(Result.getOrThrow),
    ).toEqual({
      "src/run.ts": {
        hash: createHash("sha1").update(code).digest("hex"),
        sites: [],
        skipSpans: [{ start, end: start + "concurrency: 1".length }],
      },
    });
  });

  test("holds each source with a schema, by the hash of its text and the place of each call", () => {
    const pkg = scratch.make();
    const code = declaring("Schema.NullOr(Schema.String)", 'export const città = "Forlì 🏛";');
    writeFiles(pkg, { "src/told.ts": code, "src/plain.ts": "export const one = 1;\n" });

    writeSchemaMistakes(pkg, ["src/told.ts", "src/plain.ts", "src/gone.ts"]);

    const start = Option.getOrElse(String.indexOf("Schema.NullOr")(code), () => -1);
    expect(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(
        readFileSync(join(pkg, SCHEMA_MISTAKES), "utf8"),
      ).pipe(Result.getOrThrow),
    ).toEqual({
      "src/told.ts": {
        hash: createHash("sha1").update(code).digest("hex"),
        sites: [
          {
            start,
            end: start + "Schema.NullOr(Schema.String)".length,
            mistakes: [{ operator: "schema-wrapper-gone", replacement: "Schema.String" }],
          },
        ],
      },
    });
  });
});
