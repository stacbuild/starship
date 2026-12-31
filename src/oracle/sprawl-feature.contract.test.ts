import { Array, Order, Record, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { DEFAULT_MAX_STATEMENT_CHARS } from "../core/index.ts";
import { parseProgram } from "./law-calls.ts";
import { ORACLE_RULE_META } from "./meta.ts";
import { clearPackageLawCaches, lawsInProgram } from "./package-laws.ts";
import { packageSprawl } from "./package-sprawl.ts";
import { lines, scratchDirs, writeFiles } from "./runner.testkit.ts";
import { harnessSprawl } from "./sprawl.ts";

const scratch = scratchDirs();

afterEach(() => {
  clearPackageLawCaches();
  scratch.dispose();
});

const LIMIT = DEFAULT_MAX_STATEMENT_CHARS - 50;

type FeatureLaw = {
  readonly id: string;
  readonly owns: string;
  readonly feature?: string;
  readonly driver?: string;
};

type Workspace = "domain" | "shared";

const moduleOf = (count: number): string =>
  lines(...Array.makeBy(count, (index) => `export const f${index} = () => ${index};`));

const source = (laws: ReadonlyArray<FeatureLaw>): string =>
  lines(
    'import { oracleProperty } from "@stacbuild/starship/oracle";',
    "const drive = async () => undefined;",
    ...Array.map(
      laws,
      ({ id, owns, driver }) =>
        `oracleProperty({ id: "${id}", owns: ["${owns}"], ${driver === undefined ? "" : `driver: ${driver}, `}law: { statement: "It holds." } });`,
    ),
  );

function sprawl(
  laws: ReadonlyArray<FeatureLaw>,
  kind: Workspace,
): Readonly<Record<string, string>> {
  const dir = scratch.make();
  writeFiles(dir, {
    "package.json": '{"name":"@acme/kit"}',
    "src/a.ts": moduleOf(10),
    "src/b.ts": moduleOf(11),
    "src/c.ts": moduleOf(12),
    "src/d.ts": moduleOf(13),
  });
  const path = join(dir, "src/laws.oracle.test.ts");
  const program = parseProgram(path, source(laws));
  if (program === undefined) {
    throw new Error("the oracle file does not parse");
  }
  const owned = Array.map(lawsInProgram(path, program), (law, index) => ({
    ...law,
    feature: laws[index]?.feature,
  }));
  const found = new Map([
    ...packageSprawl(owned, {
      packageDir: dir,
      maxPairChars: LIMIT,
      workspace: { name: "@acme/kit", dir: "packages/kit", kind },
    }),
    ...harnessSprawl(owned, LIMIT),
  ]);
  return Record.fromEntries(
    Array.map(
      [...found],
      ([key, message]) => [String.slice(path.length + 1)(key), message] as const,
    ),
  );
}

const flagged = (laws: ReadonlyArray<FeatureLaw>, kind: Workspace): ReadonlyArray<string> =>
  Array.sort(Record.keys(sprawl(laws, kind)), Order.String);

const inFeatures = (
  laws: ReadonlyArray<FeatureLaw>,
  features: ReadonlyArray<string | undefined>,
): ReadonlyArray<FeatureLaw> =>
  Array.map(laws, (law, index) => {
    const feature = features[index];
    return feature === undefined ? law : { ...law, feature };
  });

const HARNESS: ReadonlyArray<FeatureLaw> = [
  { id: "pay", owns: "src/a.ts", driver: "drive" },
  { id: "refund", owns: "src/a.ts", driver: "drive" },
];

const SAME_CODE: ReadonlyArray<FeatureLaw> = [
  { id: "pay", owns: "src/a.ts" },
  { id: "refund", owns: "src/a.ts" },
];

const COVERED: ReadonlyArray<FeatureLaw> = [
  { id: "pay", owns: "src/a.ts" },
  { id: "refund", owns: "src/a.ts#f1" },
];

const SAME_MODULE: ReadonlyArray<FeatureLaw> = [
  { id: "pay", owns: "src/a.ts#f1" },
  { id: "refund", owns: "src/a.ts#f2" },
];

const MICRO: ReadonlyArray<FeatureLaw> = [
  { id: "a", owns: "src/a.ts" },
  { id: "b", owns: "src/b.ts" },
  { id: "c", owns: "src/c.ts" },
  { id: "d", owns: "src/d.ts" },
];

describe("feature-scoped law sprawl", () => {
  test("never compares overlapping laws of different features, and still flags them inside one feature", () => {
    for (const laws of [HARNESS, SAME_CODE, COVERED, SAME_MODULE]) {
      expect(flagged(laws, "domain")).toEqual(["refund"]);
      expect(flagged(inFeatures(laws, ["checkout", "checkout"]), "domain")).toEqual(["refund"]);
      expect(flagged(inFeatures(laws, ["checkout", "refunds"]), "domain")).toEqual([]);
      expect(flagged(inFeatures(laws, ["checkout", undefined]), "domain")).toEqual([]);
    }
  });

  test("counts more than 3 laws of one harness per feature", () => {
    const four = Array.map(["a", "b", "c", "d"], (id) => ({
      id,
      owns: "src/a.ts",
      driver: "drive",
    }));
    const message = sprawl(inFeatures(four, ["x", "x", "x", "x"]), "domain")["b"];
    expect(message).toContain("more than 3 laws run one harness");
    expect(
      Array.join(Record.values(sprawl(inFeatures(four, ["x", "x", "x", "y"]), "domain")), "\n"),
    ).not.toContain("more than 3 laws");
  });

  test("counts more than 3 laws of one symbol per feature, and names the symbol, the count, and every law", () => {
    const four = Array.map(["a", "b", "c", "d"], (id) => ({ id, owns: "src/a.ts#f1" }));
    const symbol = (features: ReadonlyArray<string | undefined>): ReadonlyArray<string> =>
      Array.filter(
        Record.values(sprawl(inFeatures(four, features), "shared")),
        String.includes("own that one symbol"),
      );
    const named = symbol(["x", "x", "x", "x"]);
    expect(named).toHaveLength(4);
    for (const message of named) {
      expect(message).toContain(
        'Laws "a", "b", "c", "d" each own only src/a.ts#f1: 4 laws of feature "x" own that one symbol, and the limit is 3. Consolidate',
      );
      expect(message).not.toMatch(/fold "/i);
    }
    expect(symbol([])).toHaveLength(4);
    expect(symbol([])[0]).toContain("4 laws own that one symbol");
    expect(symbol(["x", "x", "x", "y"])).toEqual([]);
    expect(symbol(["x", "x", "x", undefined])).toEqual([]);
  });

  test("counts micro-laws per feature", () => {
    expect(flagged(MICRO, "domain")).toEqual(["a", "b", "c"]);
    expect(flagged(inFeatures(MICRO, ["x", "x", "y", "y"]), "domain")).toEqual([]);
    expect(flagged(inFeatures(MICRO, ["x", "x", "x", "y"]), "domain")).toEqual(["a", "b"]);
  });

  test("counts micro-laws of a shared package only inside a named feature", () => {
    expect(flagged(MICRO, "shared")).toEqual([]);
    expect(flagged(inFeatures(MICRO, ["", "", "", ""]), "shared")).toEqual([]);
    expect(flagged(inFeatures(MICRO, ["x", "x", undefined, undefined]), "shared")).toEqual([]);
    expect(flagged(inFeatures(MICRO, ["x", "x", "x", undefined]), "shared")).toEqual(["a", "b"]);
    expect(sprawl(inFeatures(MICRO, ["x", "x", "x", undefined]), "shared")["a"]).toContain(
      'has 3 laws of feature "x" whose owned code totals at most 70 non-blank lines each ("c" 12, "b" 11, "a" 10), and the limit is 2.',
    );
    expect(flagged(SAME_CODE, "shared")).toEqual(["refund"]);
  });

  test("names the group and asks for one rewritten law, never a fold target or a pasted bullet", () => {
    const messages = [
      ...Array.flatMap([HARNESS, SAME_CODE, COVERED, SAME_MODULE, MICRO], (laws) =>
        Record.values(sprawl(laws, "domain")),
      ),
      ...Array.map(ORACLE_RULE_META["oracle/no-sibling-law-sprawl"].ways, ({ text }) => text),
    ];
    expect(messages.length).toBeGreaterThan(8);
    for (const message of messages) {
      expect(message).not.toMatch(/fold "/i);
      expect(message).not.toContain("as a bullet");
    }
    for (const message of messages.slice(0, 7)) {
      expect(message).toContain("one cohesive headline and plain rules without repetition");
      expect(message).toContain("Never paste unrelated bullets onto an unrelated headline");
    }
  });
});
