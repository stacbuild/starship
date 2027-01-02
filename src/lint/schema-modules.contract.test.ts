import { Array, Record } from "effect";
import { afterAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import type { StarshipConfigInput } from "../core/index.ts";
import { Starship } from "../core/index.ts";
import { toOxlintConfig } from "./config.ts";
import { LINT_RULE_META } from "./meta.ts";
import { starshipPlugin } from "./plugin.ts";
import {
  hitsFrom,
  lines,
  lintTogether,
  messageOf,
  pkg,
  removeProjects,
  ROOT,
  scratchProject,
  starshipConfig,
  TSCONFIG,
} from "./project.testkit.ts";
import { isSharedSchemaPath } from "./rules/scope.ts";

const ONLY = "starship(schema-module-only)";
const COVERAGE = "starship(require-schema-tests)";
const PURITY = "starship(oracle-purity)";
const BOUNDARY = "starship(contract-boundary)";
const PLACEMENT = "oracle(require-oracle-tests)";

afterAll(removeProjects);

const linted = lintTogether();

const MODEL = "packages/model";
const PLAIN = "packages/plain";
const KIT = "packages/kit";
const FEES = "packages/fees";

const PACKAGES: StarshipConfigInput["workspaces"]["packages"] = {
  "@acme/model": { kind: "shared", shared: { schemas: true } },
  "@acme/plain": { kind: "shared" },
  "@acme/kit": { kind: "shared" },
  "@acme/fees": { kind: "domain" },
};

const CONFIG = starshipConfig({ workspaces: { packages: PACKAGES }, packs: [Starship.core()] });

const ORACLE_PLUGIN = {
  name: "oracle",
  specifier: fileURLToPath(import.meta.resolve("@stacbuild/starship/oracle/plugin")),
};

const WITH_ORACLES: StarshipConfigInput = {
  workspaces: { packages: PACKAGES },
  packs: [Starship.core(), Starship.oracle()],
};

const EXPORTS = { exports: { ".": "./src/index.ts", "./schemas/*": "./src/schemas/*.ts" } };

const BASE = {
  "tsconfig.json": TSCONFIG,
  "package.json": ROOT("packages/*"),
  [`${MODEL}/package.json`]: pkg("@acme/model", EXPORTS),
  [`${PLAIN}/package.json`]: pkg("@acme/plain", EXPORTS),
  [`${KIT}/package.json`]: pkg("@acme/kit", EXPORTS),
  [`${FEES}/package.json`]: pkg("@acme/fees", EXPORTS),
  [`${KIT}/src/index.ts`]: "export const paged = 1;\n",
};

const within = (
  dir: string,
  files: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.map(Record.toEntries(files), ([file, text]) => [`${dir}/${file}`, text]),
  );

const SCHEMA = 'import { Schema } from "effect";';

const named = (cases: Readonly<Record<string, string>>): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.map(Record.toEntries(cases), ([name, text]) => [`src/schemas/${name}.ts`, `${text}\n`]),
  );

const PASSES = named({
  struct: `${SCHEMA} export const Fee = Schema.Struct({ cents: Schema.Int });`,
  class: `${SCHEMA} export class Fee extends Schema.Class<Fee>("Fee")({ cents: Schema.Int }) {}`,
  opaque: `${SCHEMA} export class Fee extends Schema.Opaque<Fee>()(Schema.Struct({ cents: Schema.Int })) { static readonly decode = Schema.decodeUnknownOption(this); }`,
  error: `${SCHEMA} export class Bad extends Schema.TaggedError<Bad>()("Bad", { id: Schema.String }) { override get message(): string { return this.id; } }`,
  filter: `${SCHEMA} const isSlug = (text: string) => text.length > 2; export const Slug = Schema.String.check(Schema.makeFilter(isSlug));`,
  transformation: `import { Schema, SchemaTransformation } from "effect"; const trim = (text: string) => text.trim(); const Trimmed = SchemaTransformation.transform({ decode: trim, encode: (text: string) => text }); export { Trimmed }; export const Text = Schema.String.pipe(Schema.decodeTo(Schema.String, Trimmed));`,
  getter: `import { Effect, SchemaGetter } from "effect"; export const orZero = SchemaGetter.withDefault(Effect.succeed(0));`,
  runners: lines(
    SCHEMA,
    "const Fee = Schema.Struct({ cents: Schema.Int });",
    "export const isFee = Schema.is(Fee);",
    "export const decodeFee = Schema.decodeUnknownOption(Fee);",
    "export const decodeFeeEffect = Schema.decodeUnknownEffect(Fee);",
    "export const encodeFee = Fee.pipe(Schema.encodeSync);",
    "export const makeFee = Fee.make;",
    "export const NO_FEE = Fee.make({ cents: 0 });",
    "export const feeJson = Schema.toCodecJson(Fee);",
    "export const RUNNERS = { decodeFee, isFee };",
  ),
  combinators: lines(
    SCHEMA,
    "export const Page = <S extends Schema.Top>(item: S) => Schema.Struct({ item });",
    "export const Tagged = (item: Schema.Top) => { const tag = Schema.String; return Schema.Struct({ tag, item }); };",
    'export const Branded = (item: Schema.Top) => item.pipe(Schema.brand("Paid"));',
    "export const decoderOf = (item: Schema.Codec<string>) => Schema.decodeUnknownOption(item);",
    "function optional(item: Schema.Top) { return Schema.optionalKey(item); }",
    "export const Name = Schema.String.pipe(optional);",
    "export const Names = Page(Schema.String);",
  ),
  constants: lines(
    SCHEMA,
    "export const MAX_LEN = 200;",
    "export const DAY = 24 * 60 * 60;",
    "export const LOWEST = -1;",
    'export const KINDS = ["a", "b"] as const;',
    "export const REGEX = /^[a-z]+$/;",
    "export const LIMITS = Object.freeze({ name: MAX_LEN, all: [...KINDS] });",
    "export const KIND_SET: ReadonlySet<string> = new Set(KINDS);",
    "export const LABEL = `up to ${MAX_LEN}`;",
    "export const NAME_MAX = LIMITS.name;",
    "export const NOTHING = undefined;",
    "export const Kind = Schema.Literals(KINDS);",
    "export default KINDS;",
  ),
  namespaces: lines(
    'import * as S from "effect/Schema";',
    'import * as Effect from "effect";',
    'import { String as Text, optionalKey } from "effect/Schema";',
    "export const Fee = S.Struct({ cents: S.Int });",
    "export const Name = Effect.Schema.String;",
    "export const Note = optionalKey(Text);",
  ),
  imported: lines(
    'import { Fee } from "./struct.ts";',
    'import { matching } from "./sibling.ts";',
    'import { paged } from "@acme/kit";',
    "const isLong = (text: string) => text.length > 9;",
    "export const Long = matching(isLong);",
    "export const Fees = paged(Fee);",
    "export const Same = Fee;",
    'export { Fee as Cost, type matching as Match } from "./struct.ts";',
    'export * from "./class.ts";',
  ),
  sibling: `${SCHEMA} export const matching = (isValid: (text: string) => boolean) => Schema.String.check(Schema.makeFilter(isValid));`,
  recursive: `${SCHEMA} export class Tree extends Schema.Opaque<Tree>()(Schema.Struct({ kids: Schema.Array(Schema.suspend(() => Tree)) })) {}`,
  fields: `${SCHEMA} const Shared = { id: Schema.String }; export const Id = Shared.id.check(Schema.isMinLength(2)); export const { id } = Schema.Struct(Shared).fields;`,
  status: `import { HttpApiSchema } from "effect/http-api"; import { pipe, Schema } from "effect"; export const Gone = pipe(Schema.String, HttpApiSchema.status(410));`,
  enum: `${SCHEMA} export enum Side { Left = "left" } export const SideOf = Schema.Enum(Side);`,
  types: "export type Fee = { readonly cents: number };",
});

const FAILS: Readonly<Record<string, string>> = {
  declared: "export function calculateFee(cents: number) { return cents * 0.03; }",
  "declared-decoder": `${SCHEMA} export function decode(input: unknown) { return Schema.decodeUnknownOption(Schema.String)(input); }`,
  arrow: "export const normalize = (x: string) => x.trim();",
  "arrow-decoder": `${SCHEMA} export const decode = (input: unknown) => Schema.decodeUnknownOption(Schema.String)(input);`,
  "arrow-literals": `${SCHEMA} const Kind = Schema.Literals(["a", "b"]); export const indexOf = (x: "a") => Kind.literals.indexOf(x);`,
  "arrow-effect": `import { Effect, Schema, SchemaGetter } from "effect"; export const Loaded = (item: Schema.Top) => Schema.Struct({ item, run: Effect.gen(function* () {}) });`,
  listed: "const trim = (x: string) => x.trim(); export { trim as normalize };",
  aliased: "const trim = (x: string) => x.trim(); export const normalize = trim;",
  boxed: "export const helpers = { normalize: (x: string) => x.trim() };",
  frozen: "export const helpers = Object.freeze({ normalize(x: string) { return x.trim(); } });",
  piped: `${SCHEMA} export const normalize = Schema.String.pipe(() => (x: string) => x.trim());`,
  mapped: 'export const labels = ["a", "b"].map((x) => () => x);',
  service: `import { Context } from "effect"; export class MyService extends Context.Service<MyService, { readonly id: string }>()("MyService") {}`,
  plain: "export class Fees { total() { return 1; } }",
  method: `${SCHEMA} export class Fee extends Schema.Class<Fee>("Fee")({ cents: Schema.Int }) { total() { return this.cents * 2; } }`,
  static: `${SCHEMA} export class Fee extends Schema.Class<Fee>("Fee")({ cents: Schema.Int }) { static readonly total = (cents: number) => cents * 2; }`,
  layer: `import { Layer } from "effect"; import { Fee } from "./struct.ts"; export const live = Layer.succeed(Fee, {});`,
  gen: 'import { Effect } from "effect"; export const run = Effect.gen(function* () { return 1; });',
  fn: 'import { Effect } from "effect"; export const fn = Effect.fn("x")(function* () { return 1; });',
  succeed: 'import { Effect } from "effect"; export const one = Effect.succeed(1);',
  decoded: `${SCHEMA} export const read = Schema.decodeUnknownEffect(Schema.String)("a");`,
  flow: `import { Function, Schema } from "effect"; export const size = Function.flow(Schema.decodeUnknownSync(Schema.String), (x) => x.length);`,
  branches: `${SCHEMA} export const pick = (x: number) => { if (x > 1) { return Schema.String; } return Schema.Int; };`,
  "private-class": `${SCHEMA} class Fee extends Schema.Class<Fee>("Fee")({}) { total() { return 1; } } export { Fee };`,
  default: "export default (x: string) => x.trim();",
  mutable: "export let count = 0;",
  shadowed: `${SCHEMA} export const pick = (Schema: { of: (x: string) => string }, x: string) => Schema.of(x);`,
  "external-library": 'import { z } from "zod"; export const Fee = z.object({});',
};

describe("schema-module-only exports", () => {
  test(
    "passes schemas, runners, combinators, constants, types, re-exports, and private helpers",
    linted({ config: CONFIG, files: { ...BASE, ...within(MODEL, PASSES) } }, (diags) => {
      expect(hitsFrom(diags, ONLY)).toEqual({});
    }),
  );

  test(
    "fails exported functions, services, Layers, Effects, and values that hide a function",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(MODEL, { ...PASSES, ...named(FAILS), "src/fee.ts": FAILS["arrow"] ?? "" }),
          ...within(PLAIN, named(FAILS)),
          ...within(FEES, named(FAILS)),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, ONLY)).toEqual(
          Record.fromEntries(
            Array.map(Record.keys(FAILS), (name): [string, number] => [
              `${MODEL}/src/schemas/${name}.ts`,
              1,
            ]),
          ),
        );
        const detail = (name: string) => messageOf(diags, ONLY, `${MODEL}/src/schemas/${name}.ts`);
        expect(detail("declared")).toContain("exports `calculateFee`, a function declaration");
        expect(detail("service")).toContain("a class that extends no schema");
        expect(detail("method")).toContain("a schema class with a method");
        expect(detail("layer")).toContain("built with `Layer.succeed`");
        expect(detail("gen")).toContain("built with `Effect.gen`");
        expect(detail("listed")).toContain("exports `normalize`");
        expect(detail("gen")).toContain("(run `starship explain starship/schema-module-only`)");
      },
    ),
  );
});

const LOADS: Readonly<Record<string, string>> = {
  value: 'import { core } from "../core.ts"; export const Core = [core];',
  typed: 'import type { Core } from "../core.ts"; export const one: Core = 1;',
  inline: 'export const one: import("../core.ts").Core = 1;',
  "re-export": 'export { core } from "../core.ts";',
  star: 'export * from "../core.ts";',
  effects: 'import "../core.ts"; export const one = 1;',
  own: 'import { core } from "@acme/model"; export const Core = [core];',
  entry: 'import { core } from "../index.ts"; export const Core = [core];',
};

describe("schema-module-only imports", () => {
  test(
    "allows siblings, type-only files, and other packages, and fails every import of its own core",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(MODEL, {
            ...named(LOADS),
            "src/core.ts": "export type Core = number;\nexport const core = 1;\n",
            "src/index.ts": 'export { core } from "./core.ts";\n',
            "src/types.ts": "export type Cents = number;\n",
            "src/schemas/index.ts": "export const root = 1;\n",
            "src/schemas/nested/index.ts": "export const deep = 1;\n",
            "src/schemas/allowed.ts": lines(
              'import { deep } from "./nested";',
              'import { root } from ".";',
              'import { one } from "./typed.ts";',
              'import { two } from "@acme/model/schemas/two";',
              'import { paged } from "@acme/kit";',
              'import type { Cents } from "../types.ts";',
              "export const all = [deep, root, one, two, paged];",
              'export const cents: Cents & import("../types.ts").Cents = 1;',
            ),
            "src/schemas/two.ts": "export const two = 2;\n",
            "src/schemas/two.contract.test.ts": 'export { core } from "../core.ts";\n',
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, ONLY)).toEqual(
          Record.fromEntries(
            Array.map(Record.keys(LOADS), (name): [string, number] => [
              `${MODEL}/src/schemas/${name}.ts`,
              1,
            ]),
          ),
        );
        expect(messageOf(diags, ONLY, `${MODEL}/src/schemas/inline.ts`)).toContain(
          "imports packages/model/src/core.ts",
        );
      },
    ),
  );
});

describe("require-schema-tests", () => {
  const ONE = "export const one = 1;\n";
  test(
    "passes files a schema contract test reaches and files with types only, and fails the rest",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(MODEL, {
            "src/schemas/direct.ts": ONE,
            "src/schemas/behind.ts": ONE,
            "src/schemas/nested/index.ts": 'export * from "../behind.ts";\n',
            "src/schemas/kit.testkit.ts": 'export * from "./nested";\n',
            "src/schemas/all.contract.test.ts": lines(
              'import { one } from "./direct.ts";',
              'import type { one as Two } from "./typed-only-use.ts";',
              'export * from "./kit.testkit.ts";',
              "export const both: typeof Two = one;",
            ),
            "src/schemas/types.ts": "export type Fee = number;\n",
            "src/schemas/typed-only-use.ts": ONE,
            "src/schemas/orphan.ts": ONE,
            "src/schemas/outside.ts": ONE,
            "src/core.contract.test.ts": 'export * from "./schemas/outside.ts";\n',
            "src/core.ts": ONE,
          }),
          ...within(PLAIN, { "src/schemas/orphan.ts": ONE }),
          ...within(FEES, { "src/schemas/orphan.ts": ONE }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, COVERAGE)).toEqual({
          [`${MODEL}/src/schemas/typed-only-use.ts`]: 1,
          [`${MODEL}/src/schemas/orphan.ts`]: 1,
          [`${MODEL}/src/schemas/outside.ts`]: 1,
        });
        const message = messageOf(diags, COVERAGE, `${MODEL}/src/schemas/orphan.ts`);
        expect(message).toContain("shared: { schemas: true }");
        expect(message).toContain("(run `starship explain starship/require-schema-tests`)");
      },
    ),
  );
});

describe("shared: { schemas: true } in starship.config.ts", () => {
  const FEE = `${SCHEMA} export const Fee = Schema.Struct({ cents: Schema.Int });\n`;
  const DECODES = lines(
    'import { Schema } from "effect";',
    'import { Fee } from "./fee.ts";',
    "export const checked = Schema.decodeUnknownOption(Fee)({ cents: 1 });",
  );
  const ORACLE = lines(
    'import { oracleProperty } from "@stacbuild/starship/oracle";',
    'oracleProperty({ id: "fee", owns: ["src/schemas/fee.ts", "src/total.ts"] });',
  );
  const SPLIT = {
    "src/schemas/fee.ts": FEE,
    "src/schemas/fee.contract.test.ts": DECODES,
    "src/total.ts": 'export type { Fee } from "./schemas/fee.ts";\nexport const total = 1;\n',
    "src/fee.oracle.test.ts": ORACLE,
  };
  test(
    "holds src/schemas/** to schemas with contract tests on fixtures, and keeps oracles out of it",
    linted(
      {
        config: starshipConfig(WITH_ORACLES, { jsPlugins: [ORACLE_PLUGIN] }),
        files: {
          ...BASE,
          ...within(MODEL, {
            ...SPLIT,
            "src/total.contract.test.ts": DECODES,
            "src/schemas/total.ts": "export const total = (cents: number) => cents * 2;\n",
            "src/schemas/live.contract.test.ts": lines(
              'import { Fee } from "./fee.ts";',
              'export const checked = [Fee, fetch("https://acme.example")];',
            ),
          }),
          ...within(PLAIN, SPLIT),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, ONLY)).toEqual({ [`${MODEL}/src/schemas/total.ts`]: 1 });
        expect(hitsFrom(diags, COVERAGE)).toEqual({ [`${MODEL}/src/schemas/total.ts`]: 1 });
        expect(hitsFrom(diags, PURITY)).toEqual({ [`${MODEL}/src/fee.oracle.test.ts`]: 1 });
        expect(messageOf(diags, PURITY, `${MODEL}/src/fee.oracle.test.ts`)).toContain(
          'owns the schema module "src/schemas/fee.ts"',
        );
        expect(hitsFrom(diags, PLACEMENT)).toEqual({
          [`${MODEL}/src/total.contract.test.ts`]: 1,
          [`${PLAIN}/src/schemas/fee.contract.test.ts`]: 1,
        });
        expect(hitsFrom(diags, BOUNDARY)).toEqual({
          [`${MODEL}/src/total.contract.test.ts`]: 1,
          [`${MODEL}/src/schemas/live.contract.test.ts`]: 1,
          [`${PLAIN}/src/schemas/fee.contract.test.ts`]: 1,
        });
      },
    ),
  );

  test("toOxlintConfig turns both rules on as errors with the workspace scope and the packages", () => {
    const { rules } = toOxlintConfig(Starship.define(WITH_ORACLES), { root: scratchProject(BASE) });
    for (const rule of ["starship/schema-module-only", "starship/require-schema-tests"]) {
      expect(rules?.[rule], rule).toMatchObject([
        "error",
        {
          workspaces: [
            { name: "@acme/fees", dir: FEES, kind: "domain" },
            { name: "@acme/kit", dir: KIT, kind: "shared" },
            { name: "@acme/model", dir: MODEL, kind: "shared", sharedSchemas: true },
            { name: "@acme/plain", dir: PLAIN, kind: "shared" },
          ],
          packages: [
            { name: "@acme/fees" },
            { name: "@acme/kit" },
            { name: "@acme/model" },
            { name: "@acme/plain" },
          ],
        },
      ]);
    }
  });
});

test("the rules cover src/schemas/** of shared workspaces with schemas turned on, and have metadata", () => {
  const shared = { name: "@acme/model", dir: MODEL, kind: "shared", sharedSchemas: true } as const;
  expect(isSharedSchemaPath(shared, "src/schemas/fee.ts")).toBe(true);
  expect(isSharedSchemaPath(shared, "src/schemas-old/fee.ts")).toBe(false);
  expect(isSharedSchemaPath({ ...shared, sharedSchemas: false }, "src/schemas/fee.ts")).toBe(false);
  expect(isSharedSchemaPath({ ...shared, kind: "domain" }, "src/schemas/fee.ts")).toBe(false);
  for (const rule of ["schema-module-only", "require-schema-tests"] as const) {
    expect(LINT_RULE_META[`starship/${rule}`].id).toBe(`starship/${rule}`);
    expect(starshipPlugin.rules[rule]?.meta.type).toBe("problem");
  }
});
