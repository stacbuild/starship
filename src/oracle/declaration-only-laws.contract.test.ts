import { Array, Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { declarativeBindings, isDeclarativeModule } from "./declarative.ts";
import { parseProgram } from "./law-calls.ts";
import { ORACLE_RULES } from "./lint.ts";
import { clearOraclePluginCaches, oraclePlugin } from "./plugin.ts";
import { lines, scratchDirs, writeFiles } from "./runner.testkit.ts";

const scratch = scratchDirs();

afterEach(() => {
  clearOraclePluginCaches();
  scratch.dispose();
});

const RULE = "no-declaration-only-law";

const json = (value: unknown): string =>
  Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(value));

function findings(
  files: Readonly<Record<string, string>>,
  owns: ReadonlyArray<string>,
  oracleFile = "src/laws.oracle.test.ts",
): ReadonlyArray<string> {
  const dir = scratch.make();
  writeFiles(dir, {
    "package.json": json({ name: "@acme/membership-contracts" }),
    ...files,
    [oracleFile]: lines(
      'import { oracleProperty } from "@stacbuild/starship/oracle";',
      `oracleProperty({ id: "law", owns: ${json(owns)}, law: { statement: "It holds." } });`,
    ),
  });
  const path = join(dir, oracleFile);
  const program = parseProgram(path, readFileSync(path, "utf8"));
  if (program === undefined) {
    throw new Error("the oracle file does not parse");
  }
  const messages: Array<string> = [];
  oraclePlugin.rules[RULE]?.create({
    filename: path,
    report: ({ message }) => messages.push(message),
  }).Program?.(program);
  return messages;
}

const flags = (code: string, owns: ReadonlyArray<string> = ["src/code.ts"]): boolean =>
  findings({ "src/code.ts": code }, owns).length > 0;

const EFFECT = 'import { Layer, Schema } from "effect";';

const annotated = (call: string): string =>
  lines(EFFECT, "const Name = Schema.String;", `export const Told = ${call};`);

const EVENTS = lines(
  'import { event } from "@acme/event-contracts";',
  "export const started = event<{ requestId: string; code: string }>()(",
  '  "membership-request/verification.started",',
  ");",
  "export const checkRequested = event<{ requestId: string }>()(",
  '  "membership-request/verification.check-requested",',
  ");",
);

describe("oracle/no-declaration-only-law", () => {
  test("is on by default, and rejects the law over custom event wrappers while they stay non-declarative", () => {
    expect(ORACLE_RULES[`oracle/${RULE}`]).toBe("error");
    expect(isDeclarativeModule("/repo/src/events.ts", EVENTS)).toBe(false);
    expect([...declarativeBindings("/repo/src/events.ts", EVENTS)]).toEqual([]);

    const [message = "", ...rest] = findings({ "src/events.ts": EVENTS }, ["src/events.ts"]);
    expect(rest).toEqual([]);
    expect(message).toContain('Law "law" owns only declarations: src/events.ts holds no function');
    expect(message).toContain('delete "law"');
    expect(message).toContain("Schema.TaggedStruct, Schema.Struct, or a static Layer.mergeAll");
    expect(message).toEndWith(`(run \`starship explain oracle/${RULE}\`)`);
  });

  test("steers to a standard form that needs no owner and no law", () => {
    const tagged = lines(
      EFFECT,
      'export const Started = Schema.TaggedStruct("membership-request/verification.started", { requestId: Schema.String, code: Schema.String });',
      'export const CheckRequested = Schema.TaggedStruct("membership-request/verification.check-requested", { requestId: Schema.String });',
    );
    expect(isDeclarativeModule("/repo/src/events.ts", tagged)).toBe(true);
    expect(flags(tagged)).toBe(true);
  });

  test("rejects constants, schemas without checks, static Layers, types, and barrels", () => {
    for (const code of [
      'export const EVENT = "started";',
      "export const LIMITS = { max: 3, names: ['a'] } as const;",
      `${EFFECT} export const Row = Schema.Struct({ id: Schema.String, kind: Schema.Literals(["a"]) });`,
      `${EFFECT} export class Row extends Schema.Opaque<Row>()(Schema.Struct({ id: Schema.String })) {}`,
      `${EFFECT} import { A, B } from "./layers.ts"; export const Live = Layer.mergeAll(A, B);`,
      "export type Check = (value: string) => boolean; export interface Port { run(): void }",
      "export declare function run(): void;",
      'export * from "./other.ts";',
      'export const path = "/not/a/regex";',
      "export const checked = policy.check;",
    ]) {
      expect(flags(code), code).toBe(true);
    }
  });

  test("allows a function, a method, a regular expression, a schema check, or a schema filter", () => {
    for (const code of [
      "export function run() { return 1; }",
      "export const run = () => 1;",
      "export const run = Effect.fn('run')(function* () { yield* step; });",
      "export const TABLE = { run() { return 1; } };",
      "export const TABLE = { get size() { return 1; } };",
      "export class Runner { run() { return 1; } }",
      "export const CODE = /^ACME-[A-Z0-9]{5}$/;",
      'export const CODE = new RegExp("^ACME-");',
      'export const CODE = RegExp("^ACME-");',
      `${EFFECT} export const Age = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 }));`,
      `${EFFECT} export const Row = Schema.Struct({ n: Schema.String.check(isCode) });`,
      `${EFFECT} export const Row = Schema.String.pipe(Schema.check(isCode));`,
      `${EFFECT} export const Row = Schema.String.pipe(Schema.filter(isCode));`,
      `${EFFECT} export const isCode = Schema.makeFilter(matches);`,
      'import * as S from "effect/Schema"; export const isShort = S.isMaxLength(5);',
      ...Array.map(
        [
          "isPattern",
          "isGreaterThan",
          "isGreaterThanOrEqualTo",
          "isLessThan",
          "isLessThanOrEqualTo",
          "isLengthBetween",
          "isMinLength",
          "isMaxLength",
          "isInt",
          "isFinite",
          "isNonEmpty",
        ],
        (name) => `${EFFECT} export const rule = Schema.${name}(1);`,
      ),
    ]) {
      expect(flags(code), code).toBe(false);
    }
  });

  test("rejects a schema with documentation only, and allows one whose annotation or check holds a function", () => {
    const docs = 'description: "A name", title: "Name", examples: ["Ada"], deprecated: true';
    for (const call of [
      `Name.annotate({ ${docs} })`,
      `Name.annotateKey({ ${docs} })`,
      `Name.annotateEncoded({ ${docs} })`,
      `Name.pipe(Schema.annotateKey({ ${docs} }))`,
      'Name.describe("A name")',
      'Name.pipe(Schema.describe("A name"))',
    ]) {
      expect(flags(annotated(call)), call).toBe(true);
      expect(isDeclarativeModule("/repo/src/told.ts", annotated(call)), call).toBe(true);
      expect(
        findings({ "src/told.ts": annotated(call), "src/run.ts": "export const run = () => 1;" }, [
          "src/run.ts",
          "src/told.ts",
        ]),
        call,
      ).toEqual([expect.stringContaining('Law "law" lists src/told.ts in owns')]);
    }
    for (const call of [
      `Name.annotate({ ${docs}, message: () => "bad" })`,
      `Name.annotateKey({ ${docs}, message: () => "bad" })`,
      `Name.annotateEncoded({ ${docs}, message: () => "bad" })`,
      `Name.annotate({ ${docs} }).check(isKnown)`,
      'Name.describe("A name").check(isKnown)',
    ]) {
      expect(flags(annotated(call)), call).toBe(false);
    }
  });

  test("allows an HttpApiSchema annotation, which states a wire contract, only from effect/http-api", () => {
    const HTTP =
      'import { HttpApiSchema } from "effect/http-api"; import { NotFound } from "@acme/model";';
    for (const code of [
      `${HTTP} export const error = [NotFound.pipe(HttpApiSchema.status(404))];`,
      `${HTTP} export const Empty = HttpApiSchema.NoContent;`,
      'import { HttpApiSchema as Wire } from "effect/http-api"; export const missing = NotFound.pipe(Wire.status(404));',
      'import * as Http from "effect/http-api"; export const missing = NotFound.pipe(Http.HttpApiSchema.status(404));',
    ]) {
      expect(flags(code), code).toBe(false);
    }
    expect(
      findings(
        {
          "src/errors.ts": `${HTTP} export const error = [NotFound.pipe(HttpApiSchema.status(404))];`,
          "src/params.ts": 'import { Id } from "@acme/model"; export const params = { id: Id };',
        },
        ["src/errors.ts", "src/params.ts"],
      ),
    ).toEqual([]);
    for (const code of [
      'import { HttpApiSchema } from "./http.ts"; export const missing = NotFound.pipe(HttpApiSchema.status(404));',
      'import { HttpApiSchema } from "effect/http-api"; export const NAME = "started";',
      'import { HttpApiGroup } from "effect/http-api"; export const group = HttpApiGroup.make("orders");',
      'import * as Http from "effect/http-api"; export const group = Http.HttpApiGroup.make("orders");',
    ]) {
      expect(flags(code), code).toBe(true);
    }
  });

  test("resolves a file#export entry to its own declaration and what that declaration refers to", () => {
    const code = lines(
      EFFECT,
      'import { Code } from "./code-schema.ts";',
      'export const NAME = "started";',
      "export const run = () => NAME;",
      "const Age = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 9 }));",
      "export const Person = Schema.Struct({ age: Age });",
      "export const Request = Schema.Struct({ code: Code });",
      "export const Plain = Schema.Struct({ run: Schema.String, age: Schema.Int });",
      "export class Runner { static label = 'x'; run() { return 1; } }",
      "export const [first] = [1];",
      "export default { name: NAME };",
    );
    const verdict = (...owns: ReadonlyArray<string>): boolean =>
      findings(
        {
          "src/code.ts": code,
          "src/code-schema.ts": lines(
            EFFECT,
            "export const Code = Schema.String.check(Schema.isPattern(/^ACME/));",
          ),
        },
        owns,
      ).length > 0;

    expect(verdict("src/code.ts#NAME")).toBe(true);
    expect(verdict("./src/code.ts#Plain")).toBe(true);
    expect(verdict("src/code.ts#first")).toBe(true);
    expect(verdict("src/code.ts#default")).toBe(true);
    expect(verdict("src/code.ts#NAME", "src/code.ts#Plain")).toBe(true);

    expect(verdict("src/code.ts#run")).toBe(false);
    expect(verdict("src/code.ts#Person")).toBe(false);
    expect(verdict("src/code.ts#Request")).toBe(false);
    expect(verdict("src/code.ts#Runner.run")).toBe(false);
    expect(verdict("src/code.ts#NAME", "src/code.ts#run")).toBe(true);
    expect(verdict("src/code.ts#Person", "src/code-schema.ts")).toBe(false);
  });

  test("names each declarative owns entry of a law that also owns logic, and only that entry", () => {
    const files = {
      "src/settle.ts": "export const settle = (paid: number): number => Math.max(0, paid);",
      "src/ledger.ts":
        'import { Context } from "effect"; export class Ledger extends Context.Service<Ledger, { readonly total: number }>()("@acme/Ledger") {}',
      "src/clock.ts":
        'import { Context, Effect, Layer } from "effect"; export class Clock extends Context.Service<Clock>()("@acme/Clock", { make: Effect.gen(function* () { return { now: 1 }; }) }) { static readonly layer = Layer.effect(this, this.make); }',
      "src/types.ts": "export type Paid = number; export interface Bill { readonly paid: Paid }",
      "src/row.ts": `${EFFECT} export const Row = Schema.Struct({ id: Schema.String });`,
      "src/live.ts": `${EFFECT} import { A, B } from "./layers.ts"; export const Live = Layer.mergeAll(A, B);`,
      "src/wire.ts":
        'import { HttpApiSchema } from "effect/http-api"; import { Gone } from "@acme/model"; export const gone = Gone.pipe(HttpApiSchema.status(410));',
      "src/seconds.ts": "export const WINDOW = 5 * 60;",
    };
    const named = (...owns: ReadonlyArray<string>): ReadonlyArray<string> =>
      Array.map(
        findings(files, owns),
        (message) => /^Law "law" lists (\S+) in owns/.exec(message)?.[1] ?? message,
      );
    expect(
      named(
        "src/settle.ts",
        "src/ledger.ts",
        "src/clock.ts",
        "src/types.ts",
        "src/types.ts#Bill",
        "src/row.ts#Row",
        "src/live.ts",
        "src/wire.ts",
        "src/seconds.ts",
      ),
    ).toEqual([
      "src/ledger.ts",
      "src/types.ts",
      "src/types.ts#Bill",
      "src/row.ts#Row",
      "src/live.ts",
    ]);
    expect(named("src/settle.ts", "src/clock.ts", "src/wire.ts")).toEqual([]);
    expect(findings(files, ["src/settle.ts", "src/ledger.ts"])[0]).toContain(
      'Remove src/ledger.ts from the owns list of "law"',
    );
  });

  test("names a constant composed from another file and a Config declaration, never one that computes", () => {
    const files = {
      "src/settle.ts": "export const settle = (paid: number): number => Math.max(0, paid);",
      "src/palette.ts": 'export const PALETTE = { bg: "#000" }; export const NOW = Date.now();',
      "src/theme.ts":
        'import { PALETTE } from "./palette.ts"; export const THEME = { bg: PALETTE.bg };',
      "src/stamp.ts": 'import { NOW } from "./palette.ts"; export const STAMP = { at: NOW };',
      "src/env.ts":
        'import { Config } from "effect"; export const PORT = Config.Number("PORT").pipe(Config.withDefault(3000));',
      "src/mapped.ts":
        'import { Config } from "effect"; export const PORT = Config.map(Config.Number("PORT"), (port) => port + 1);',
    };
    const owns = ["theme", "stamp", "env", "mapped"];
    const named = Array.map(
      findings(files, [
        "src/settle.ts",
        ...Array.map(owns, (name) => `src/${name}.ts`),
        "src/theme.ts#THEME",
        "src/env.ts#PORT",
      ]),
      (message) => /^Law "law" lists (\S+) in owns/.exec(message)?.[1] ?? message,
    );
    expect(named).toEqual(["src/theme.ts", "src/env.ts", "src/theme.ts#THEME", "src/env.ts#PORT"]);
  });

  test("stays silent when it cannot read the owned code, when no owns list exists, and outside oracle files", () => {
    const constant = 'export const NAME = "started";';
    expect(flags(constant, ["src/missing.ts"])).toBe(false);
    expect(flags(constant, ["src/code.ts#gone"])).toBe(false);
    expect(flags(constant, ["src/missing.ts", "src/code.ts#gone"])).toBe(false);
    expect(flags(constant, ["../other/src/code.ts"])).toBe(false);
    expect(flags("export const = 1;")).toBe(false);
    expect(flags(constant, [])).toBe(false);
    expect(
      findings({ "src/code.ts": constant }, ["src/code.ts"], "src/laws.contract.test.ts"),
    ).toEqual([]);
  });
});

describe("static Layer composition", () => {
  const HEADER = lines(
    'import { Effect, Layer } from "effect";',
    'import { ApiLive, DbLive, Mail, makeLive } from "./layers.ts";',
  );
  const declarative = (expression: string, header = HEADER): boolean =>
    isDeclarativeModule("/repo/src/live.ts", `${header}export const Live = ${expression};\n`);

  test("counts the four combinators over names, members, and each other as declarative", () => {
    for (const expression of [
      "Layer.mergeAll(ApiLive, DbLive, Mail.Live)",
      "Layer.merge(ApiLive, DbLive)",
      "Layer.provide(ApiLive, DbLive)",
      "Layer.provideMerge(ApiLive, Mail.layers.Live)",
      "Layer.provide(Layer.mergeAll(ApiLive, Mail.Live), DbLive)",
      "Layer.mergeAll(ApiLive, Mail.Live).pipe(Layer.provide(DbLive))",
      "ApiLive.pipe(Layer.provideMerge(Mail.Live), Layer.provide(Layer.merge(DbLive, Mail.Live)))",
      "Layer.merge(ApiLive.pipe(Layer.provide(DbLive)), Mail.Live) satisfies Layer.Layer<never>",
    ]) {
      expect(declarative(expression), expression).toBe(true);
      expect(flags(`${HEADER}export const Live = ${expression};`), expression).toBe(true);
    }
    expect(
      declarative(
        "L.mergeAll(ApiLive, DbLive)",
        'import * as L from "effect/Layer";\nimport { ApiLive, DbLive } from "./layers.ts";\n',
      ),
    ).toBe(true);
    expect([
      ...declarativeBindings(
        "/repo/src/live.ts",
        `${HEADER}export const Live = Layer.merge(ApiLive, DbLive);\nexport const Made = Layer.effect(Mail, Effect.void);\n`,
      ),
    ]).toEqual(["Live"]);
  });

  test("never counts a Layer constructor, a function, a condition, or another call as declarative", () => {
    for (const expression of [
      "Layer.effect(Mail, Effect.void)",
      "Layer.scoped(Mail, Effect.void)",
      "Layer.sync(Mail, make)",
      "Layer.succeed(Mail, ApiLive)",
      "Layer.unwrapEffect(ApiLive)",
      "Layer.unwrap(ApiLive)",
      "Layer.mergeAll()",
      "Layer.mergeAll(ApiLive, Layer.effect(Mail, Effect.void))",
      "Layer.mergeAll(ApiLive, makeLive())",
      "Layer.mergeAll(ApiLive, makeLive().Live)",
      "Layer.mergeAll(...[ApiLive, DbLive])",
      "Layer.mergeAll(ApiLive, new Mail())",
      "Layer.mergeAll(ApiLive, process.env.CI ? DbLive : Mail.Live)",
      "Layer.mergeAll(ApiLive, Mail[process.env.CI])",
      "Layer.mergeAll(ApiLive, Mail?.Live)",
      "Layer.provide(ApiLive, () => DbLive)",
      "Layer.provide(ApiLive, function () { return DbLive; })",
      "Layer[process.env.CI](ApiLive, DbLive)",
      "ApiLive.pipe(Layer.provide(DbLive), Layer.orDie)",
      "ApiLive.pipe(Layer.provide(DbLive), (live) => live)",
      "ApiLive.pipe(Layer.provide(makeLive()))",
      "ApiLive.pipe()",
      "makeLive().pipe(Layer.provide(DbLive))",
      "process.env.CI ? ApiLive : DbLive",
      "ApiLive.provide(DbLive)",
      "Effect.merge(ApiLive, DbLive)",
    ]) {
      expect(declarative(expression), expression).toBe(false);
    }
    expect(
      declarative(
        "Layer.mergeAll(ApiLive, DbLive)",
        'import { ApiLive, DbLive, Layer } from "./layers.ts";\n',
      ),
    ).toBe(false);
  });
});
