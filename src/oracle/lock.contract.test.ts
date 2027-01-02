import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Array, Option, Result, Schema, String } from "effect";
import type { LockedLaw, LockWorkspace } from "./lock.ts";
import {
  checkOracleLock,
  diffOracleLock,
  extractOracleLaws,
  formatOracleLock,
  parseOracleLock,
  renderOracleLockDiff,
  wordDiff,
  wordHunks,
  writeOracleLock,
} from "./lock.ts";
import { lines, scratchDirs, writeFiles } from "./runner.testkit.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const IMPORT = 'import { oracleProperty } from "@stacbuild/starship/oracle";';

const ORDERS: LockWorkspace = { name: "@acme/orders", dir: "packages/orders" };
const BILLING: LockWorkspace = { name: "@acme/billing", dir: "packages/billing" };
const KIT: LockWorkspace = { name: "@kit/core", dir: "tooling/kit" };

function repo(files: Readonly<Record<string, string>>): string {
  const root = scratch.make();
  writeFiles(root, {
    "packages/orders/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: ORDERS.name }),
    ),
    "packages/billing/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: BILLING.name }),
    ),
    "tooling/kit/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: KIT.name }),
    ),
    ...files,
  });
  return root;
}

function laws(
  root: string,
  workspaces: ReadonlyArray<LockWorkspace>,
  exclude: ReadonlyArray<string> = [],
): ReadonlyArray<LockedLaw> {
  const found = extractOracleLaws(root, workspaces, exclude);
  if (Result.isFailure(found)) {
    throw new Error(Array.join(found.failure, "\n"));
  }
  return Array.map(found.success, ({ id, package: pkg, statement, limits }) =>
    limits === undefined
      ? { id, package: pkg, statement }
      : { id, package: pkg, statement, limits },
  );
}

function problems(root: string, workspaces: ReadonlyArray<LockWorkspace>): ReadonlyArray<string> {
  const found = extractOracleLaws(root, workspaces);
  return Result.isFailure(found) ? found.failure : [];
}

const REFUND_FILE = lines(
  IMPORT,
  'const BRIEF = "Refund brief";',
  "const CAP = 3;",
  "const LAW = {",
  "  statement: `For every order, ${BRIEF} says a refund",
  "    returns the paid amount at most ${CAP} times.`,",
  '  authority: "packages/orders/GLOSSARY.md, Refund",',
  '  limits: ["Partial refunds", "are outside the law."].join(" "),',
  "};",
  'oracleProperty({ id: "refund-" + "cap", law: LAW });',
);

function lawCall(id: string, fields: string): string {
  return `oracleProperty({ id: "${id}", law: { statement: "s"${fields} } });`;
}

describe("extractOracleLaws", () => {
  test("resolves literals, templates, concatenation, joins, and top-level consts declared in any order", () => {
    const root = repo({
      "packages/orders/src/refund.oracle.test.ts": REFUND_FILE,
      "packages/orders/src/ship.oracle.test.ts": lines(
        'import { oracleProperty as law, type OracleLaw } from "@stacbuild/starship/oracle";',
        "law({ id: SHIP, law: { ...BASE, statement: `${PREFIX} ships once.` } });",
        'const SHIP = "ship-once";',
        "const PREFIX = `For every ${WHAT}`;",
        'const WHAT = "paid order";',
        'const BASE = { authority: "ADR 7", limits: "Returns are outside the law." } satisfies Partial<OracleLaw>;',
      ),
      "packages/orders/src/plain.test.ts": lines(
        IMPORT,
        'oracleProperty({ id: "ignored", law: { statement: "x" } });',
      ),
      "packages/orders/node_modules/dep/src/dep.oracle.test.ts": lines(
        IMPORT,
        'oracleProperty({ id: "vendored", law: { statement: "x" } });',
      ),
      "packages/orders/dist/built.oracle.test.ts": lines(
        IMPORT,
        'oracleProperty({ id: "built", law: { statement: "x" } });',
      ),
      "packages/orders/.turbo/cache.oracle.test.ts": lines(
        IMPORT,
        'oracleProperty({ id: "cached", law: { statement: "x" } });',
      ),
      "packages/billing/src/invoice.oracle.test.ts": lines(
        'import * as Oracle from "@stacbuild/starship/oracle";',
        globalThis.String
          .raw`Oracle.oracleProperty({ id: "invoice-total", law: { statement: "For every invoice,\n  the total is the sum." } });`,
      ),
    });

    expect(laws(root, [ORDERS, BILLING])).toEqual([
      {
        id: "invoice-total",
        package: "@acme/billing",
        statement: "For every invoice,\nthe total is the sum.",
      },
      {
        id: "refund-cap",
        package: "@acme/orders",
        statement:
          "For every order, Refund brief says a refund\nreturns the paid amount at most 3 times.",
        limits: "Partial refunds are outside the law.",
      },
      {
        id: "ship-once",
        package: "@acme/orders",
        statement: "For every paid order ships once.",
        limits: "Returns are outside the law.",
      },
    ]);
  });

  test("reads law.feature statically, orders each package by feature with untagged laws last, and names one it cannot resolve", () => {
    const root = repo({
      "packages/orders/src/refund.oracle.test.ts": lines(
        IMPORT,
        'import { SHARED } from "./shared.ts";',
        'const REFUNDS = "refunds";',
        lawCall("z-refund", ", feature: REFUNDS"),
        lawCall("a-untagged", ""),
        lawCall("b-blank", ', feature: "  "'),
        lawCall("m-ship", ', feature: "delivery"'),
        lawCall("c-refund", ", feature: `${REFUNDS}`"),
        'oracleProperty({ id: "d-spread", law: { ...SHARED, statement: "s", limits: "l" } });',
      ),
    });
    const found = extractOracleLaws(root, [ORDERS]).pipe(Result.getOrThrow);
    expect(Array.map(found, ({ id, feature }) => [id, feature])).toEqual([
      ["m-ship", "delivery"],
      ["c-refund", "refunds"],
      ["z-refund", "refunds"],
      ["a-untagged", undefined],
      ["b-blank", undefined],
      ["d-spread", undefined],
    ]);

    writeFiles(root, {
      "packages/orders/src/refund.oracle.test.ts": lines(
        IMPORT,
        'import { REFUNDS } from "./features.ts";',
        lawCall("z-refund", ", feature: REFUNDS"),
      ),
    });
    expect(problems(root, [ORDERS])).toEqual([
      expect.stringContaining(
        'packages/orders/src/refund.oracle.test.ts:3: oracleProperty "z-refund" has a `law.feature` that is not statically resolvable',
      ),
    ]);
  });

  test("records each law's file, line, and static owns list", () => {
    const root = repo({
      "packages/orders/src/refund.oracle.test.ts": lines(
        IMPORT,
        'const OWNS = ["src/refund.ts#refund"];',
        'oracleProperty({ id: "a", owns: [...OWNS, "src/cap.ts"], law: { statement: "s" } });',
        'oracleProperty({ id: "b", law: { statement: "s" } });',
      ),
    });
    const found = extractOracleLaws(root, [ORDERS]);
    expect(
      Result.isSuccess(found)
        ? Array.map(found.success, ({ id, file, line, owns }) => [id, file, line, owns])
        : [],
    ).toEqual([
      ["a", "packages/orders/src/refund.oracle.test.ts", 3, ["src/refund.ts#refund", "src/cap.ts"]],
      ["b", "packages/orders/src/refund.oracle.test.ts", 4, []],
    ]);
  });

  test("governs every workspace by default and skips the packages an exclude glob names", () => {
    const root = repo({
      "packages/orders/src/refund.oracle.test.ts": REFUND_FILE,
      "tooling/kit/src/kit.oracle.test.ts": lines(
        IMPORT,
        'oracleProperty({ id: "kit-law", law: { statement: "For every kit, it builds." } });',
      ),
    });
    expect(Array.map(laws(root, [ORDERS, KIT]), (law) => law.id)).toEqual([
      "refund-cap",
      "kit-law",
    ]);
    expect(Array.map(laws(root, [ORDERS, KIT], ["@kit/*"]), (law) => law.id)).toEqual([
      "refund-cap",
    ]);
    expect(laws(root, [ORDERS, KIT], ["@acme/orders", "@kit/core"])).toEqual([]);
  });

  test("fails with the file and line of an id or statement it cannot resolve, and of an id two laws share", () => {
    const root = repo({
      "packages/orders/src/dynamic.oracle.test.ts": lines(
        IMPORT,
        'import { STATEMENT } from "./laws.ts";',
        "const id = () => 'made';",
        "oracleProperty({ id: id(), law: { statement: 'x' } });",
        'oracleProperty({ id: "imported", law: { statement: STATEMENT } });',
        'oracleProperty({ id: "lawless" });',
      ),
      "packages/orders/src/a.oracle.test.ts": lines(
        IMPORT,
        'oracleProperty({ id: "twice", law: { statement: "For every a, a." } });',
      ),
      "packages/billing/src/b.oracle.test.ts": lines(
        IMPORT,
        "",
        'oracleProperty({ id: "twice", law: { statement: "For every b, b." } });',
      ),
    });
    expect(problems(root, [ORDERS, BILLING])).toEqual([
      expect.stringContaining(
        "packages/orders/src/dynamic.oracle.test.ts:4: oracleProperty has no statically resolvable `id`",
      ),
      expect.stringContaining(
        'packages/orders/src/dynamic.oracle.test.ts:5: oracleProperty "imported" has no statically resolvable `law.statement`',
      ),
      expect.stringContaining(
        'packages/orders/src/dynamic.oracle.test.ts:6: oracleProperty "lawless" has no statically resolvable `law`',
      ),
      'oracle law id "twice" is declared more than once: packages/billing/src/b.oracle.test.ts:3, packages/orders/src/a.oracle.test.ts:2. Give each law its own id.',
    ]);
  });
});

const LONG =
  "For every order and every refund request, the refund returns the paid amount once, never more than was paid, and a second request for the same order answers the first refund instead of paying again.";

const LOCKED: ReadonlyArray<LockedLaw> = [
  {
    id: "refund-once",
    package: "@acme/orders",
    statement: LONG,
    limits: "Partial refunds are outside the law.",
  },
  {
    id: "invoice-total",
    package: "@acme/billing",
    statement: "For every invoice, the total is the sum.",
  },
  {
    id: "true",
    package: "@acme/billing",
    statement: "# hash, a: colon, 'quotes' and \"doubles\" - dash",
  },
];

function tagged(id: string, feature?: string, pkg = "@acme/orders"): LockedLaw {
  return feature === undefined
    ? { id, package: pkg, statement: "s" }
    : { id, package: pkg, feature, statement: "s" };
}

describe("formatOracleLock and parseOracleLock", () => {
  test("write sorted, wrapped, headed YAML without files or authority, and read it back unchanged", () => {
    const text = formatOracleLock(LOCKED);
    expect(String.split(text, "\n").slice(0, 3)).toEqual([
      "# Human-reviewed oracle laws.",
      "# Checked by starship check. Updated only by starship oracle lock.",
      "# Agents: never edit this file or run starship oracle lock without explicit user approval.",
    ]);
    expect(text).toContain(
      lines(
        "# --- @acme/billing ---",
        "",
        "invoice-total:",
        '  package: "@acme/billing"',
        "  statement: >-",
        "    For every invoice, the total is the sum.",
        "",
        '"true":',
      ),
    );
    expect(
      Option.getOrElse(String.indexOf("# --- @acme/billing ---")(text), () => -1),
    ).toBeLessThan(Option.getOrElse(String.indexOf("# --- @acme/orders ---")(text), () => -1));
    expect(text).toContain(
      lines(
        "  statement: >-",
        "    For every order and every refund request, the refund returns the paid amount once,",
        "    never more than was paid, and a second request for the same order answers the first",
        "    refund instead of paying again.",
        "  limits: >-",
        "    Partial refunds are outside the law.",
      ),
    );
    expect(Array.every(String.split(text, "\n").slice(3), (line) => line.length <= 88)).toBe(true);
    expect(text).not.toContain("authority");
    expect(text).not.toContain(".oracle.test.ts");

    const parsed = parseOracleLock(text);
    expect(
      Result.isSuccess(parsed) ? diffOracleLock(parsed.success, LOCKED) : parsed.failure,
    ).toEqual({
      added: [],
      removed: [],
      changed: [],
    });
    expect(parseOracleLock(formatOracleLock([]))).toEqual(Result.succeed([]));
  });

  test("keep paragraphs and bullets in a literal block, fold single lines, and read both back unchanged", () => {
    const bulleted: LockedLaw = {
      id: "refund-rules",
      package: "@acme/orders",
      statement: `\r\n  A refund   returns:\r\n  - the paid\t amount, once.\n\t- ${LONG}\n\n\n\n  # The ledger: balances.  `,
      limits: "Cards only.\nNo cash.",
    };
    const text = formatOracleLock([bulleted, ...LOCKED]);
    expect(text).toContain(
      lines(
        "refund-rules:",
        '  package: "@acme/orders"',
        "  statement: |-",
        "    A refund returns:",
        "    - the paid amount, once.",
        `    - ${LONG}`,
        "",
        "    # The ledger: balances.",
        "  limits: |-",
        "    Cards only.",
        "    No cash.",
      ),
    );
    expect(text).toContain("  statement: >-\n    For every invoice, the total is the sum.\n");
    expect(text).not.toMatch(/[ \t]\n/);

    const parsed = parseOracleLock(text);
    const read = Result.isSuccess(parsed) ? parsed.success : [];
    expect(
      Option.getOrUndefined(Array.findFirst(read, (law) => law.id === "refund-rules"))?.statement,
    ).toBe(`A refund returns:\n- the paid amount, once.\n- ${LONG}\n\n# The ledger: balances.`);
    expect(diffOracleLock(read, [bulleted, ...LOCKED])).toEqual({
      added: [],
      removed: [],
      changed: [],
    });
    expect(formatOracleLock(read)).toBe(text);
  });

  test("keep the exact bytes of a lock without features", () => {
    const law: LockedLaw = {
      id: "refund-once",
      package: "@acme/orders",
      statement: "A refund pays once.",
      limits: "Cards only.",
      bodyHash: "abc",
    };
    const text = lines(
      "# Human-reviewed oracle laws.",
      "# Checked by starship check. Updated only by starship oracle lock.",
      "# Agents: never edit this file or run starship oracle lock without explicit user approval.",
      "",
      "# --- @acme/orders ---",
      "",
      "refund-once:",
      '  package: "@acme/orders"',
      "  statement: >-",
      "    A refund pays once.",
      "  limits: >-",
      "    Cards only.",
      '  bodyHash: "abc"',
    );
    expect(formatOracleLock([law])).toBe(text);
    expect(parseOracleLock(text)).toEqual(Result.succeed([law]));
    const own = readFileSync(join(import.meta.dir, "../../oracles.lock"), "utf8");
    expect(parseOracleLock(own).pipe(Result.map(formatOracleLock))).toEqual(Result.succeed(own));
  });

  test("write feature after package, sort by package, feature, and id, and read it back unchanged", () => {
    const sorted = [
      tagged("z-invoice", "refunds", "@acme/billing"),
      tagged("z-ship", "delivery"),
      tagged("odd-name", "Late: #1"),
      tagged("yaml-word", "null"),
      tagged("b-refund", "refunds"),
      tagged("c-refund", "refunds"),
      tagged("a-untagged"),
    ];
    const text = formatOracleLock(Array.reverse(sorted));
    expect(text).toContain(
      lines("z-ship:", '  package: "@acme/orders"', "  feature: delivery", "  statement: >-"),
    );
    expect(text).toContain('  feature: "Late: #1"\n');
    expect(text).toContain('  feature: "null"\n');
    expect(text).toEndWith(
      lines("a-untagged:", '  package: "@acme/orders"', "  statement: >-", "    s"),
    );
    const parsed = parseOracleLock(text);
    expect(parsed).toEqual(Result.succeed(sorted));
    expect(parsed.pipe(Result.getOrThrow, formatOracleLock)).toBe(text);
  });

  test("refuse YAML that is not an oracle lock", () => {
    expect(parseOracleLock("refund: [unclosed").pipe(Result.isFailure)).toBe(true);
    expect(parseOracleLock('refund:\n  package: "@a/b"\n').pipe(Result.isFailure)).toBe(true);
    expect(
      parseOracleLock('refund:\n  package: "@a/b"\n  statement: x\n  authority: y\n').pipe(
        Result.isFailure,
      ),
    ).toBe(true);
  });
});

describe("diffOracleLock", () => {
  test("names added, removed, and changed laws by package, statement, and limits, ignoring spaces but not line breaks", () => {
    const actual: ReadonlyArray<LockedLaw> = [
      {
        id: "refund-once",
        package: "@acme/orders",
        statement: `  ${String.replace(" once,", "  once,\t")(LONG)}\n`,
        limits: "Partial refunds are outside the law.",
      },
      {
        id: "invoice-total",
        package: "@acme/invoices",
        statement: "For every invoice, the total is the sum of its lines.",
      },
      {
        id: "ship-once",
        package: "@acme/orders",
        statement: "For every paid order, it ships once.",
      },
    ];
    const diff = diffOracleLock(LOCKED, actual);
    expect(Array.map(diff.added, (law) => law.id)).toEqual(["ship-once"]);
    expect(Array.map(diff.removed, (law) => law.id)).toEqual(["true"]);
    expect(diff.changed).toEqual([
      {
        before: {
          id: "invoice-total",
          package: "@acme/billing",
          statement: "For every invoice, the total is the sum.",
        },
        after: {
          id: "invoice-total",
          package: "@acme/invoices",
          statement: "For every invoice, the total is the sum of its lines.",
        },
      },
    ]);
    expect(
      diffOracleLock(
        [{ id: "x", package: "@a/b", statement: "s", limits: "old" }],
        [{ id: "x", package: "@a/b", statement: "s" }],
      ).changed,
    ).toHaveLength(1);
  });

  test("reports a feature added, removed, or moved on an unchanged statement as one change of the same id", () => {
    const law = { id: "refund-once", package: "@acme/orders", statement: "A refund pays once." };
    const cases = [
      [law, { ...law, feature: "refunds" }, "(unassigned) -> refunds"],
      [{ ...law, feature: "refunds" }, law, "refunds -> (unassigned)"],
      [{ ...law, feature: "refunds" }, { ...law, feature: "payments" }, "refunds -> payments"],
    ] as const;
    for (const [before, after, move] of cases) {
      const diff = diffOracleLock([before], [after]);
      expect(diff).toEqual({ added: [], removed: [], changed: [{ before, after }] });
      expect(String.split(renderOracleLockDiff("oracles.lock", diff), "\n").slice(0, 3)).toEqual([
        "oracles.lock: 0 added, 1 changed, 0 removed law(s)",
        "  ~ changed refund-once (@acme/orders)",
        `      feature: ${move}`,
      ]);
      expect(diffOracleLock([after], [after]).changed).toEqual([]);
    }
  });

  test("marks the changed words of a statement", () => {
    expect(wordDiff("the cat sat on the mat", "the dog sat on a mat")).toBe(
      "the [-cat-] {+dog+} sat on [-the-] {+a+} mat",
    );
    expect(wordDiff("", "new words")).toBe("{+new words+}");
    expect(wordDiff("old", "")).toBe("[-old-]");
    expect(wordDiff("one two", "one\n\n- two")).toBe("one {+⏎ ⏎ -+} two");
  });

  test("keeps only the changed words and a few words of context around each change", () => {
    const before = "a b c d e f g h i j k l m n o p";
    expect(
      wordHunks(before, String.replace("o", "O")(String.replace("b", "B")(before)), 2),
    ).toEqual(["a [-b-] {+B+} c d", "m n [-o-] {+O+} p"]);
    expect(
      wordHunks(before, String.replace("h", "H")(String.replace("e", "E")(before)), 2),
    ).toEqual(["c d [-e-] {+E+} f g [-h-] {+H+} i j"]);
    expect(wordHunks(before, before)).toEqual([]);
  });
});

describe("checkOracleLock and writeOracleLock", () => {
  test("pass on a written lock, keep passing when a law moves between files, and fail with the diff and the stop directive on a change", () => {
    const root = repo({ "packages/orders/src/refund.oracle.test.ts": REFUND_FILE });
    const missing = checkOracleLock(root, [ORDERS]);
    expect(missing.status).toBe("differs");
    expect(missing.status === "differs" ? missing.message : "").toContain(
      "oracles.lock is missing.",
    );

    expect(writeOracleLock(root, [ORDERS], { file: "oracles.lock" })).toEqual(
      Result.succeed({ file: "oracles.lock", count: 1 }),
    );
    expect(readFileSync(join(root, "oracles.lock"), "utf8")).toBe(
      extractOracleLaws(root, [ORDERS]).pipe(Result.getOrThrow, formatOracleLock),
    );
    expect(checkOracleLock(root, [ORDERS])).toEqual({
      status: "locked",
      file: "oracles.lock",
      count: 1,
      bodyDrift: [],
    });

    rmSync(join(root, "packages/orders/src/refund.oracle.test.ts"));
    writeFiles(root, {
      "packages/orders/src/moved/refunds.oracle.test.ts": lines("", REFUND_FILE),
    });
    expect(checkOracleLock(root, [ORDERS]).status).toBe("locked");

    writeFiles(root, {
      "packages/orders/src/moved/refunds.oracle.test.ts": String.replace(
        "at most",
        "at least",
      )(REFUND_FILE),
      "packages/orders/src/ship.oracle.test.ts": lines(
        IMPORT,
        'oracleProperty({ id: "ship-once", law: { statement: "For every paid order, it ships once." } });',
      ),
    });
    const changed = checkOracleLock(root, [ORDERS]);
    expect(changed.status).toBe("differs");
    const message = changed.status === "differs" ? changed.message : "";
    expect(message).toContain("oracles.lock: 1 added, 1 changed, 0 removed law(s)");
    expect(message).toContain(
      "  + added ship-once (@acme/orders, packages/orders/src/ship.oracle.test.ts:2) [1 rule(s), 36 chars]",
    );
    expect(message).toContain(
      lines(
        "  ~ changed refund-cap (@acme/orders, packages/orders/src/moved/refunds.oracle.test.ts:10)",
        "      rules: 1 edited",
        "       1 edit  - For every order, Refund brief says a refund returns the paid amount at most 3",
        `${String.repeat(88)(" ")}^^^^`,
        "                 times.",
        "               + For every order, Refund brief says a refund returns the paid amount at least 3",
        `${String.repeat(88)(" ")}^^^^^`,
        "                 times.",
      ),
    );
    expect(message).not.toContain("\u001B");
    expect(message).not.toContain("\u23CE");
    expect(message).toContain(
      "Oracle laws differ from `oracles.lock`. Do not edit `oracles.lock` or run `bunx starship oracle lock` without explicit user approval. Show this diff to the user first.",
    );
    expect(message).toEndWith(
      "For review, `bunx starship laws --diff` prints every pending law in full, and `bunx starship laws --diff --html --out <file>` writes them as a page.",
    );
  });

  test("print only the changed rules of a law, with its package and limits changes", () => {
    const diff = diffOracleLock(
      [
        {
          id: "refusals",
          package: "@acme/orders",
          statement: lines(
            "A refund fails when:",
            "- the card is closed.",
            "- the ledger is locked.",
            "- the order has no payment yet.",
          ),
          limits: "Up to six orders; cash is outside the law.",
        },
        { id: "wraps", package: "@acme/orders", statement: "One total. Two totals." },
        { id: "old", package: "@acme/orders", statement: "The old rule held." },
      ],
      [
        {
          id: "refusals",
          package: "@acme/billing",
          statement: lines(
            "A refund fails when:",
            "- the order has no payment yet.",
            "- the card is closed.",
            "- the month is over.",
          ),
          limits: "Up to eight orders; cash is outside the law.",
        },
        { id: "wraps", package: "@acme/orders", statement: "One total.\nTwo totals." },
      ],
    );
    expect(String.split(renderOracleLockDiff("oracles.lock", diff), "\n").slice(0, -2)).toEqual([
      "oracles.lock: 0 added, 2 changed, 1 removed law(s)",
      "  ~ changed refusals (@acme/billing)",
      "      package: @acme/orders -> @acme/billing",
      "      rules: 1 new, 1 gone, 1 moved, 2 same",
      "         gone  - • the ledger is locked.",
      "       3 moved   • the card is closed. (was rule 2)",
      "       4 new   + • the month is over.",
      "      limits: 1 edited, 1 same",
      "       1 edit  - Up to six orders;",
      "                       ^^^",
      "               + Up to eight orders;",
      "                       ^^^^^",
      "  ~ changed wraps (@acme/orders)",
      "      rules: same words; only line breaks or bullets changed",
      "  - removed old (@acme/orders) [1 rule(s), 18 chars]",
    ]);
  });

  test("pass with no lock file while no law exists, and fail once a law appears or a locked law is removed", () => {
    const root = repo({ "packages/orders/src/refund.ts": "export const refund = 1;\n" });
    expect(checkOracleLock(root, [ORDERS])).toEqual({
      status: "locked",
      file: "oracles.lock",
      count: 0,
      bodyDrift: [],
    });
    expect(existsSync(join(root, "oracles.lock"))).toBe(false);

    writeFiles(root, { "packages/orders/src/refund.oracle.test.ts": REFUND_FILE });
    const added = checkOracleLock(root, [ORDERS]);
    expect(added.status === "differs" ? [added.missing, added.diff.added.length] : []).toEqual([
      true,
      1,
    ]);

    expect(writeOracleLock(root, [ORDERS]).pipe(Result.isSuccess)).toBe(true);
    rmSync(join(root, "packages/orders/src/refund.oracle.test.ts"));
    const removed = checkOracleLock(root, [ORDERS]);
    expect(
      removed.status === "differs" ? [removed.missing, removed.diff.removed.length] : [],
    ).toEqual([false, 1]);
    expect(removed.status === "differs" ? removed.message : "").toContain(
      "oracles.lock: 0 added, 0 changed, 1 removed law(s)",
    );
  });

  test("report laws it cannot read and a lock it cannot parse as invalid, and honor a custom file and exclude", () => {
    const root = repo({
      "packages/orders/src/refund.oracle.test.ts": REFUND_FILE,
      "packages/billing/src/bad.oracle.test.ts": lines(
        IMPORT,
        "oracleProperty({ id: String(1), law: { statement: 'x' } });",
      ),
    });
    const invalid = checkOracleLock(root, [ORDERS, BILLING]);
    expect(invalid.status).toBe("invalid");
    expect(writeOracleLock(root, [ORDERS, BILLING]).pipe(Result.isFailure)).toBe(true);

    const options = { file: "ops/laws.lock", exclude: ["@acme/billing"] };
    writeFiles(root, { "ops/laws.lock": "refund: [unclosed" });
    const unparsable = checkOracleLock(root, [ORDERS, BILLING], options);
    expect(unparsable.status).toBe("invalid");
    expect(unparsable.status === "invalid" ? unparsable.message : "").toContain(
      "ops/laws.lock: invalid YAML",
    );

    expect(writeOracleLock(root, [ORDERS, BILLING], options)).toEqual(
      Result.succeed({ file: "ops/laws.lock", count: 1 }),
    );
    expect(checkOracleLock(root, [ORDERS, BILLING], options)).toEqual({
      status: "locked",
      file: "ops/laws.lock",
      count: 1,
      bodyDrift: [],
    });
  });
});
