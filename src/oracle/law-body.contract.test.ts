import { afterEach, describe, expect, test } from "bun:test";
import { Array, Record, Result, Schema, String } from "effect";
import {
  checkOracleLock,
  extractOracleLaws,
  formatOracleLock,
  parseOracleLock,
  writeOracleLock,
} from "./lock.ts";
import { lines, scratchDirs, writeFiles } from "./runner.testkit.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const ORDERS = { name: "@acme/orders", dir: "packages/orders" };

const ORACLE = "packages/orders/src/refund.oracle.test.ts";
const TESTKIT = "packages/orders/src/refund.testkit.ts";

const FILE = lines(
  'import { oracleProperty, pass, differs } from "@stacbuild/starship/oracle";',
  'import { refund } from "./refund.ts";',
  'import { capOf } from "./refund.testkit.ts";',
  'const LAW = { statement: "A refund is capped.", authority: "ADR 7", limits: "One currency." };',
  "const EXAMPLES = [{ paid: 10, asked: 12, back: 10 }];",
  "const UNRELATED = 1;",
  "const model = (paid: number, asked: number): number => capOf(paid, asked);",
  "oracleProperty({",
  '  id: "refund-cap",',
  '  owns: ["src/refund.ts#refund"],',
  "  law: LAW,",
  "  examples: EXAMPLES,",
  "  check: ({ paid, asked }) =>",
  '    refund(paid, asked) === model(paid, asked) ? pass() : differs("refund", "cap"),',
  "});",
  'oracleProperty({ id: "other-law", law: { statement: "Other." }, check: () => UNRELATED });',
);

const KIT = lines(
  "const floor = (value: number) => Math.max(0, value);",
  "export const capOf = (paid: number, asked: number) => Math.min(paid, floor(asked));",
  'export const unused = "a";',
);

type Edit = readonly [from: string, to: string];

const edited = (text: string, edits: ReadonlyArray<Edit>): string =>
  Array.reduce(edits, text, (current, [from, to]) => {
    expect(current).toContain(from);
    return String.replace(from, to)(current);
  });

function repo(file: string = FILE, kit: string = KIT): string {
  const root = scratch.make();
  writeFiles(root, {
    "packages/orders/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: ORDERS.name }),
    ),
    "packages/orders/src/refund.ts": "export const refund = (a: number, b: number) => a - b;\n",
    [ORACLE]: file,
    [TESTKIT]: kit,
  });
  return root;
}

function hashes(root: string): Readonly<Record<string, string>> {
  const laws = Result.getOrThrow(extractOracleLaws(root, [ORDERS]));
  return Record.fromEntries(Array.map(laws, (law) => [law.id, law.bodyHash]));
}

const BEFORE = (): Readonly<Record<string, string>> => hashes(repo());

const block = (cap: number, sibling: string) =>
  lines(
    'import { oracleProperty } from "@stacbuild/starship/oracle";',
    "for (const cap of [1]) {",
    `  const limit = cap + ${cap};`,
    '  oracleProperty({ id: "a", law: { statement: "A." }, check: () => limit });',
    `  oracleProperty({ id: "b", law: { statement: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(sibling))} } });`,
    "}",
  );

const configured = (runs: number) => `${FILE}configureOracles({ runs: ${runs} });\n`;

const drift = (root: string) => {
  const checked = checkOracleLock(root, [ORDERS]);
  return checked.status === "invalid"
    ? checked.message
    : { status: checked.status, laws: Array.map(checked.bodyDrift, (law) => law.id) };
};

describe("the body hash of a law", () => {
  test.each<readonly [string, ReadonlyArray<Edit>]>([
    [
      "layout, comments, quotes, parentheses, and trailing commas",
      [
        ["const EXAMPLES = [{ paid: 10,", "/* moved */\nconst EXAMPLES = [\n  { 'paid': (10),"],
        ["back: 10 }];", "back: 1_0, },\n];;"],
        ["=> capOf(paid, asked);", "=> (capOf(paid, asked,)); // cap"],
      ],
    ],
    [
      "types",
      [
        ["(paid: number, asked: number): number =>", "(paid, asked) =>"],
        ["back: 10 }];", "back: 10 }] as const satisfies ReadonlyArray<object>;"],
      ],
    ],
    [
      "the locked statement and limits, the authority, the id's spelling, and the owns list",
      [
        ["A refund is capped.", "A refund never passes the cap."],
        ["One currency.", "Two currencies."],
        ["ADR 7", "ADR 8"],
        ['id: "refund-cap"', 'id: "refund-" + "cap"'],
        ["src/refund.ts#refund", "src/refund.ts"],
      ],
    ],
    [
      "the order of declarations",
      [
        ["const EXAMPLES = [{ paid: 10, asked: 12, back: 10 }];\n", ""],
        [
          "oracleProperty({\n",
          "const EXAMPLES = [{ paid: 10, asked: 12, back: 10 }];\noracleProperty({\n",
        ],
      ],
    ],
    ["a declaration the law never reaches", [["const UNRELATED = 1;", "const UNRELATED = 2;"]]],
  ])("ignores %s", (_, edits) => {
    expect(hashes(repo(edited(FILE, edits)))["refund-cap"]).toBe(BEFORE()["refund-cap"] ?? "");
  });

  test.each<readonly [string, Edit]>([
    ["a fixed example", ["back: 10", "back: 12"]],
    ["the model", ["=> capOf(paid, asked)", "=> capOf(asked, paid)"]],
    ["an assertion", ["===", "!=="]],
    ["a message", ['"refund", "cap"', '"refund", "limit"']],
  ])("changes with %s, and leaves the other law alone", (_, edit) => {
    const before = BEFORE();
    const after = hashes(repo(edited(FILE, [edit])));
    expect(after["refund-cap"]).not.toBe(before["refund-cap"] ?? "");
    expect(after["other-law"]).toBe(before["other-law"] ?? "");
  });

  test("follows imports into testkits of the package, and never into production code", () => {
    const before = BEFORE()["refund-cap"] ?? "";
    const deep = hashes(repo(FILE, edited(KIT, [["Math.max(0,", "Math.max(1,"]])));
    const unused = hashes(repo(FILE, edited(KIT, [['unused = "a"', 'unused = "b"']])));
    const production = repo();
    writeFiles(production, {
      "packages/orders/src/refund.ts": "export const refund = Math.min;\n",
    });

    expect(deep["refund-cap"]).not.toBe(before);
    expect(unused["refund-cap"]).toBe(before);
    expect(hashes(production)["refund-cap"]).toBe(before);
  });

  test("tells apart literals, regular expressions, and optional calls", () => {
    const bodies = Array.map(
      [
        'back: "10"',
        "back: 10n",
        "back: null",
        "back: undefined",
        "back: /10/",
        "back: /10/g",
        "back: `10`",
        "back: a.b()",
        "back: a?.b()",
        "back: a.c()",
        "back: a[b]()",
        "back: () => {}",
        "back: async () => {}",
        "back: function* () {}",
        "back: -x",
        "back: +x",
        "back: [, x]",
        "back: [x]",
      ],
      (to) => hashes(repo(edited(FILE, [["back: 10", to]])))["refund-cap"],
    );
    expect(new Set(bodies).size).toBe(bodies.length);
  });

  test("covers laws inside a block without mixing in the text of their siblings", () => {
    const before = hashes(repo(block(1, "B.")));
    expect(hashes(repo(block(1, "Other B.")))).toEqual(before);
    expect(hashes(repo(block(2, "B."))).a).not.toBe(before.a ?? "");
  });

  test("covers top-level statements that configure every law of the file", () => {
    const before = hashes(repo(configured(100)));
    const after = hashes(repo(configured(1)));
    expect(after["refund-cap"]).not.toBe(before["refund-cap"] ?? "");
    expect(after["other-law"]).not.toBe(before["other-law"] ?? "");
  });
});

describe("body drift in the lock", () => {
  test("the lock stores each hash, and reads back the same laws", () => {
    const root = repo();
    writeOracleLock(root, [ORDERS]);
    const laws = Result.getOrThrow(extractOracleLaws(root, [ORDERS]));
    const text = formatOracleLock(laws);
    expect(text).toMatch(
      /refund-cap:\n(?: {2}.*\n(?: {4}.*\n)*)*? {2}bodyHash: "v1-[0-9a-f]{16}"\n/,
    );
    expect(parseOracleLock(text).pipe(Result.getOrThrow, formatOracleLock)).toBe(text);
    expect(drift(root)).toEqual({ status: "locked", laws: [] });
  });

  test("a lock without hashes, or with hashes of another version, stays locked and silent", () => {
    const root = repo();
    writeOracleLock(root, [ORDERS]);
    const laws = Result.getOrThrow(extractOracleLaws(root, [ORDERS]));
    const lockOf = (bodyHash?: string) =>
      formatOracleLock(
        Array.map(laws, ({ id, package: pkg, statement, limits = "" }) =>
          bodyHash === undefined
            ? { id, package: pkg, statement, limits }
            : { id, package: pkg, statement, limits, bodyHash },
        ),
      );
    expect(lockOf()).not.toContain("bodyHash");
    for (const lock of [lockOf(), lockOf("v0-0000000000000000")]) {
      writeFiles(root, { "oracles.lock": lock });
      expect(drift(root)).toEqual({ status: "locked", laws: [] });
    }
  });

  test("names a law whose body changed, and not one whose text changed too", () => {
    const root = repo();
    writeOracleLock(root, [ORDERS]);
    writeFiles(root, { [ORACLE]: edited(FILE, [["back: 10", "back: 12"]]) });
    expect(drift(root)).toEqual({ status: "locked", laws: ["refund-cap"] });

    writeFiles(root, {
      [ORACLE]: edited(FILE, [
        ["back: 10", "back: 12"],
        ["A refund is capped.", "A refund has a cap."],
      ]),
    });
    expect(drift(root)).toEqual({ status: "differs", laws: [] });

    writeFiles(root, {
      [ORACLE]: edited(FILE, [
        ["back: 10", "back: 12"],
        ["Other.", "Another."],
      ]),
    });
    expect(drift(root)).toEqual({ status: "differs", laws: ["refund-cap"] });
  });
});
