import { Array, Option, Record, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { lines, scratchDirs, writeFiles } from "./runner.testkit.ts";
import { SCHEMA_MISTAKES, schemaSites, writeSchemaMistakes } from "./schema-mistakes.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

type Mistakes = ReadonlyArray<readonly [operator: string, replacement: string]>;

const mistakesIn = (code: string): Readonly<Record<string, Mistakes>> =>
  Record.fromEntries(
    Array.map(schemaSites("schemas.ts", code), ({ start, end, mistakes }) => [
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
    expect(schemaSites("read.ts", code)).toEqual([]);
  });

  test("are all calls of a file without a schema", () => {
    const code = lines("export const list = Array(3);", "export const first = String(1);");
    expect(schemaSites("plain.ts", code)).toEqual([]);
  });
});

describe("the list that the mutation step reads", () => {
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
