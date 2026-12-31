import { Array, Order, Record, Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeadCodePack, ThinShellPack, WorkspaceDecl } from "../core/index.ts";
import { Starship } from "../core/index.ts";
import type { CheckDeadCodeOptions, DeadCodeFinding } from "./index.ts";
import { checkDeadCode, DEADCODE_RULE_META } from "./index.ts";

type Files = Readonly<Record<string, string>>;

type Repo = {
  readonly files: Files;
  readonly kinds?: Readonly<Record<string, WorkspaceDecl>>;
  readonly deadCode?: Omit<DeadCodePack, "pack">;
  readonly thinShell?: Omit<ThinShellPack, "pack">;
  readonly options?: CheckDeadCodeOptions;
};

const RULE = "starship/shared-single-consumer";

const ROUND = "packages/money/src/round.ts";

const USE_ROUND = 'import { round } from "@x/money";\nround(1);\n';

const KINDS: Readonly<Record<string, WorkspaceDecl>> = {
  money: { kind: "shared" },
  dates: { kind: "shared" },
  orders: { kind: "domain" },
  refunds: { kind: "domain" },
  stripe: { kind: "vendor" },
  runtime: { kind: "platform" },
  api: { kind: "service" },
  web: { kind: "ui" },
  kit: { kind: "ui", ui: { library: true } },
  suite: { kind: "tooling" },
};

const MONEY: Files = {
  "packages/money/src/index.ts": 'export { round } from "./round.ts";\n',
  [ROUND]: "export const round = (value: number): number => Math.round(value);\n",
};

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const json = (value: unknown): string =>
  Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(value));

const lines = (...text: ReadonlyArray<string>): string => `${Array.join(text, "\n")}\n`;

function findingsOf({
  files,
  kinds = KINDS,
  deadCode = {},
  thinShell,
  options = {},
}: Repo): ReadonlyArray<DeadCodeFinding> {
  const dir = mkdtempSync(join(tmpdir(), "starship-shared-consumers-"));
  dirs.push(dir);
  const manifests = Record.fromEntries(
    Array.map(Record.keys(kinds), (name) => [
      `packages/${name}/package.json`,
      json({ name: `@x/${name}`, exports: { ".": "./src/index.ts", "./*": "./src/*.ts" } }),
    ]),
  );
  for (const [rel, content] of Record.toEntries({
    "package.json": json({ name: "root", private: true, workspaces: ["packages/*"] }),
    ...manifests,
    ...files,
  })) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  const config = Starship.define({
    workspaces: { packages: Record.mapKeys(kinds, (name) => `@x/${name}`) },
    packs: [
      Starship.core(),
      Starship.deadCode(deadCode),
      ...(thinShell === undefined ? [] : [Starship.thinShell(thinShell)]),
    ],
  });
  return checkDeadCode(dir, config, options).findings;
}

const summary = (findings: ReadonlyArray<DeadCodeFinding>): ReadonlyArray<string> =>
  Array.map(findings, ({ level, rule, detail }) => `${level} ${rule}: ${detail}`);

const alone = (name: string, kind: string): string =>
  `fail ${RULE}: ${ROUND} exports round, which @x/${name} (${kind}) alone uses; move it from shared package @x/money into @x/${name}`;

const movedNames = (findings: ReadonlyArray<DeadCodeFinding>): ReadonlyArray<string> =>
  Array.flatMap(findings, ({ rule, detail }) =>
    rule === RULE ? [/ exports (\S+), /.exec(detail)?.[1] ?? detail] : [],
  );

describe("starship/shared-single-consumer", () => {
  test.each([
    ["orders", "domain"],
    ["stripe", "vendor"],
    ["dates", "shared"],
    ["web", "ui"],
    ["kit", "ui"],
  ])(
    "reports a function that only %s imports, at its declaration behind the barrel",
    (name, kind) => {
      const findings = findingsOf({
        files: { ...MONEY, [`packages/${name}/src/index.ts`]: USE_ROUND },
      });
      expect(summary(findings)).toEqual([alone(name, kind)]);
      expect(findings[0]?.file).toBe(ROUND);
      expect(findings[0]?.meta).toBe(DEADCODE_RULE_META[RULE]);
    },
  );

  test.each(["api", "suite", "runtime"])(
    "never reports a function that only the service or infrastructure package %s imports",
    (name) => {
      const files = { ...MONEY, [`packages/${name}/src/index.ts`]: USE_ROUND };
      expect(findingsOf({ files })).toEqual([]);
      expect(findingsOf({ files, thinShell: { checkUiBrowserPureModules: false } })).toEqual([]);
    },
  );

  test.each(["web", "kit"])(
    "exempts the ui package %s only while thinShell bans pure modules in browser files",
    (name) => {
      const files = { ...MONEY, [`packages/${name}/src/index.ts`]: USE_ROUND };
      for (const thinShell of [{}, { checkUiBrowserPureModules: false }]) {
        expect(summary(findingsOf({ files, thinShell }))).toEqual([alone(name, "ui")]);
      }
      expect(findingsOf({ files, thinShell: { checkUiBrowserPureModules: true } })).toEqual([]);
    },
  );

  test("still reports a function that only a domain imports while thinShell bans pure modules in browser files", () => {
    const files = { ...MONEY, "packages/orders/src/index.ts": USE_ROUND };
    expect(summary(findingsOf({ files, thinShell: { checkUiBrowserPureModules: true } }))).toEqual([
      alone("orders", "domain"),
    ]);
  });

  test.each([
    ["the exact file", "packages/money/src/card/frame.ts"],
    ["a file glob", "packages/*/src/card/*.ts"],
    ["a directory", "packages/money/src/card"],
  ])("allowSingleUiConsumer exempts ui importers of %s and nothing else", (_form, pattern) => {
    const files = {
      ...MONEY,
      "packages/money/src/card/frame.ts": "export const frame = (value: number) => value + 1;\n",
    };
    const use = lines(
      'import { round } from "@x/money";',
      'import { frame } from "@x/money/card/frame";',
      "round(frame(1));",
    );
    const movedFor = (consumer: string, allow: ReadonlyArray<string>): ReadonlyArray<string> =>
      Array.sort(
        movedNames(
          findingsOf({
            files: { ...files, [`packages/${consumer}/src/index.ts`]: use },
            deadCode: { allowSingleUiConsumer: allow },
          }),
        ),
        Order.String,
      );
    for (const ui of ["web", "kit"]) {
      expect(movedFor(ui, [])).toEqual(["frame", "round"]);
      expect(movedFor(ui, [pattern])).toEqual(["round"]);
    }
    for (const strict of ["orders", "stripe", "dates"]) {
      expect(movedFor(strict, [pattern])).toEqual(["frame", "round"]);
    }
  });

  test.each([
    ["another domain", "packages/refunds/src/index.ts"],
    ["a ui shell", "packages/web/src/index.ts"],
    ["a script outside every workspace", "scripts/seed.ts"],
  ])("passes when %s imports the function too", (_who, file) => {
    const files = {
      ...MONEY,
      "package.json": json({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
        scripts: { seed: "bun scripts/seed.ts" },
      }),
      "packages/orders/src/index.ts": USE_ROUND,
      [file]: 'import { round } from "@x/money/round";\nround(2);\n',
    };
    expect(findingsOf({ files })).toEqual([]);
  });

  test("skips a wire package", () => {
    const files = { ...MONEY, "packages/orders/src/index.ts": USE_ROUND };
    const kinds: Readonly<Record<string, WorkspaceDecl>> = {
      ...KINDS,
      money: { kind: "shared", wire: true },
    };
    expect(findingsOf({ files, kinds })).toEqual([]);
  });

  test("skips types, schemas, errors, services, and constants, and reports every executable form", () => {
    const declarative = [
      "Shape",
      "Money",
      "Order",
      "Positive",
      "Total",
      "Named",
      "Missing",
      "Broken",
      "Failure",
      "Clock",
      "Zone",
      "LIMIT",
      "RATES",
      "CODES",
      "Status",
    ];
    const executable = ["add", "sum", "load", "Ledger", "format", "Cents", "dual"];
    const files = {
      "packages/money/src/index.ts": 'export * from "./all.ts";\n',
      "packages/money/src/all.ts": lines(
        'import { Context, Data, Effect, Function, Schema as S } from "effect";',
        'import { Struct } from "effect/Schema";',
        "export interface Shape { readonly id: number }",
        "export type Money = number;",
        "export const Order = S.Struct({ id: S.Number });",
        "export const Positive = S.Number.check(S.makeFilter((value) => value > 0));",
        "export const Total = Order.annotate({ arbitrary: () => 1 });",
        "export const Named = Struct({ name: S.String }).pipe((schema) => schema);",
        'export class Missing extends S.TaggedError<Missing>()("Missing", {}) { text() { return 1; } }',
        'export class Broken extends Data.TaggedError("Broken")<{}> { text() { return 1; } }',
        "export class Failure extends Error { constructor() { super(); } }",
        'export class Clock extends Context.Service<Clock, {}>()("Clock") { static of1 = () => 1; }',
        'export const Zone = Context.Reference("Zone", { defaultValue: () => "UTC" });',
        "export const LIMIT = 3;",
        "export const RATES = { gbp: [1, 2] } as const;",
        'export const CODES = new Set(["GBP"]);',
        "export enum Status { Open, Closed }",
        "export function add(a: number, b: number) { return a + b; }",
        "const total = (values: number[]) => values.length;",
        "export { total as sum };",
        'export const load = Effect.fn("load")(function* () { yield* Effect.void; });',
        "export class Ledger { post() { return 1; } }",
        "export const format = ((value: number) => `${value}`) satisfies unknown;",
        "export const Cents = { of: (value: number) => value };",
        "export const dual = Function.dual(2, (a: number, b: number) => S.is(S.Number)(a + b));",
      ),
      "packages/orders/src/index.ts": `import { ${Array.join([...declarative, ...executable], ", ")} } from "@x/money";\n`,
    };
    expect(movedNames(findingsOf({ files }))).toEqual(executable);
  });

  test("counts a namespace import, a dynamic import, and export * as uses of every export", () => {
    const files = {
      "packages/money/src/index.ts":
        'export * from "./round.ts";\nexport * as tax from "./tax.ts";\n',
      [ROUND]: "export function round() {}\nexport function floor() {}\n",
      "packages/money/src/tax.ts": "export function vat() {}\n",
      "packages/orders/src/index.ts": 'import * as Money from "@x/money";\nMoney.round();\n',
    };
    const uses = [
      'import * as Money from "@x/money";\nMoney.floor();\n',
      'export const money = import("@x/money");\n',
      'export * from "@x/money";\n',
    ];

    expect(movedNames(findingsOf({ files }))).toEqual(["round", "floor", "vat"]);
    for (const use of uses) {
      expect(findingsOf({ files: { ...files, "packages/refunds/src/index.ts": use } })).toEqual([]);
    }
  });

  test("counts packages that import a function through another package's re-export", () => {
    const files = {
      ...MONEY,
      "packages/dates/src/index.ts": 'export { round } from "@x/money";\n',
      "packages/orders/src/index.ts": 'import { round } from "@x/dates";\nround(1);\n',
    };
    expect(findingsOf({ files })).toEqual([]);
  });

  test.each([
    ["a named import", 'import { round } from "./round.ts";', "export { round };", ["round"]],
    [
      "a renamed import",
      'import { round as r } from "./round.ts";',
      "export { r as round };",
      ["round"],
    ],
    [
      "an import the barrel calls",
      'import { round } from "./round.ts";',
      "round(1);\nexport { round };",
      [],
    ],
    [
      "a re-export beside a dynamic import",
      'export { round } from "./round.ts";',
      'void import("./round.ts");',
      [],
    ],
  ])(
    "reads %s in a barrel as internal use only when the barrel runs it",
    (_form, load, rest, moved) => {
      const files = {
        ...MONEY,
        "packages/money/src/index.ts": lines(load, rest),
        "packages/orders/src/index.ts": 'import * as Money from "@x/money";\nMoney.round(1);\n',
      };
      expect(movedNames(findingsOf({ files }))).toEqual(moved);
    },
  );

  test("reports a function a barrel imports and exports for one domain, and passes it for two", () => {
    const files = {
      ...MONEY,
      "packages/money/src/index.ts": 'import { round } from "./round.ts";\nexport { round };\n',
      "packages/orders/src/index.ts": USE_ROUND,
    };
    expect(summary(findingsOf({ files }))).toEqual([alone("orders", "domain")]);
    expect(findingsOf({ files: { ...files, "packages/refunds/src/index.ts": USE_ROUND } })).toEqual(
      [],
    );
  });

  test("skips a function the shared package runs itself, and ignores its tests and its own recursion", () => {
    const files = {
      "packages/money/src/index.ts": lines(
        'export { round, split } from "./round.ts";',
        'export { invoice } from "./invoice.ts";',
        "",
      ),
      [ROUND]: lines(
        "export function round(value: number): number { return Math.round(value); }",
        "export function step(value: number): number { return value; }",
        "export function split(value: number): number { return value > 1 ? split(step(value)) : 1; }",
      ),
      "packages/money/src/invoice.ts":
        'import { round } from "./round.ts";\nexport const invoice = () => round(1);\n',
      "packages/money/src/round.contract.test.ts":
        'import { split } from "./round.ts";\nsplit(4);\n',
      "packages/orders/src/index.ts": lines(
        'import { invoice, round, split } from "@x/money";',
        'import { step } from "@x/money/round";',
        "export const total = [invoice, round, split, step];",
      ),
      "packages/refunds/src/index.ts": 'import { invoice } from "@x/money";\ninvoice();\n',
    };
    expect(movedNames(findingsOf({ files }))).toEqual(["split"]);
  });

  test("leaves an export nobody imports, or only dead code imports, to starship/unused-export", () => {
    const files = {
      ...MONEY,
      "packages/orders/src/index.ts": "export {};\n",
      "packages/orders/lib/dead.ts": USE_ROUND,
    };
    const rules = (packageExports: "public" | "internal"): ReadonlyArray<string> =>
      Array.map(findingsOf({ files, deadCode: { packageExports } }), ({ rule }) => rule);
    expect(rules("internal")).toEqual([
      "starship/dead-file",
      "starship/unused-export",
      "starship/unused-export",
    ]);
    expect(rules("public")).toEqual(["starship/dead-file"]);
  });

  test("counts an unreached file as a consumer where a non-literal import() may load it", () => {
    const files = {
      ...MONEY,
      "packages/orders/src/index.ts": USE_ROUND,
      "packages/refunds/src/index.ts": "export const load = (name: string) => import(name);\n",
      "packages/refunds/lib/plugin.ts": USE_ROUND,
    };
    expect(findingsOf({ files })).toEqual([]);
  });

  test("reports nothing for an ignored file or with exports: false", () => {
    const files = { ...MONEY, "packages/orders/src/index.ts": USE_ROUND };
    expect(findingsOf({ files, deadCode: { ignore: [ROUND] } })).toEqual([]);
    expect(findingsOf({ files, deadCode: { exports: false } })).toEqual([]);
  });

  test("downgrades the finding to waived under a sunset that names the rule and the declaring file", () => {
    const files = { ...MONEY, "packages/orders/src/index.ts": USE_ROUND };
    const waived = (path: string, rule: string): ReadonlyArray<unknown> =>
      Array.map(
        findingsOf({ files, options: { waivers: [{ path, rule, sunset: "refunds-launch" }] } }),
        ({ level, sunset }) => [level, sunset],
      );
    expect(waived("packages/money/src", RULE)).toEqual([["waived", "refunds-launch"]]);
    expect(waived(ROUND, "starship/unused-export")).toEqual([["fail", undefined]]);
    expect(waived("packages/orders", RULE)).toEqual([["fail", undefined]]);
  });
});

describe("the packageExports default", () => {
  const PACKAGE = { exports: "./src/index.ts" };
  const files = {
    "packages/orders/package.json": json({ ...PACKAGE, name: "@x/orders", private: true }),
    "packages/orders/src/index.ts": "export const spare = 1;\n",
    "packages/refunds/package.json": json({ ...PACKAGE, name: "@x/refunds" }),
    "packages/refunds/src/index.ts": "export const spare = 1;\n",
    "packages/stripe/package.json": json({ ...PACKAGE, name: "@x/stripe", private: false }),
    "packages/stripe/src/index.ts": "export const spare = 1;\n",
  };
  const unused = (deadCode: Omit<DeadCodePack, "pack">): ReadonlyArray<string> =>
    Array.map(findingsOf({ files, deadCode }), ({ rule, file }) => `${rule} ${file}`);

  test("reports unused package exports of private workspaces only", () => {
    expect(unused({})).toEqual(["starship/unused-export packages/orders/src/index.ts"]);
  });

  test("gives way to an explicit packageExports for every workspace", () => {
    expect(unused({ packageExports: "public" })).toEqual([]);
    expect(unused({ packageExports: "internal" })).toEqual([
      "starship/unused-export packages/orders/src/index.ts",
      "starship/unused-export packages/refunds/src/index.ts",
      "starship/unused-export packages/stripe/src/index.ts",
    ]);
  });
});
