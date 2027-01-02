import { Array, Function } from "effect";
import { expect, test } from "bun:test";
import type { TestResult, TestRow } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import { ownershipView } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import type { OwnershipSnapshot } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import { sourceOwnersOf } from "@tanstack/oracles/oracle-gaps/plan.mjs";
import type { JudgedMutant } from "@tanstack/oracles/oracle-gaps/report.mjs";
import type { Mutant } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
import { scratchDirs, writeFiles } from "../runner.testkit.ts";
import type { LawClaims } from "./checks.ts";
import type { UnmutatedRuns } from "./evidence.ts";
import { backgroundOf, readEvidence } from "./evidence.ts";
import { creditKey, findFreeRiders } from "./free-riders.ts";
import { createJudge } from "./judging.ts";
import { createLeanSites } from "./lean-sites.ts";
import type { FinishedCopy, MutantCopy } from "./messages.ts";
import { createClient } from "./package-client.ts";
import { createTally } from "./tally.ts";
import { findMistyped } from "./type-rejections.ts";
import type { OracleFile } from "./unmutated.ts";
import { openOracleFile } from "./unmutated.ts";

const FILE = "cart.oracle.test.ts";
const LAW = "accepts";
const SOURCE = "cart.ts";

type Case = {
  readonly name: string;
  readonly first: ReadonlyArray<number>;
  readonly second?: ReadonlyArray<number>;
  readonly observes?: number;
  readonly law?: string;
};

type Fixture = {
  readonly tests: ReadonlyArray<Case>;
  readonly mutants: ReadonlyArray<Mutant & JudgedMutant>;
  readonly laws?: ReadonlyArray<LawClaims>;
  readonly credited?: ReadonlyArray<string>;
  readonly background?: readonly [ReadonlyArray<number>, ReadonlyArray<number>];
};

const site = (number: number, source = SOURCE): Mutant & JudgedMutant => ({
  id: String(number),
  source,
  number,
  position: 0,
  operator: "boolean-negate",
  outcome: "killed",
});

const keyOf = (name: string, file = FILE, law = LAW) => `${file} > ${law} > ${name}`;

const copyOf = (
  fixture: Fixture,
  file: string,
  pass: 0 | 1,
  select: ReadonlyArray<string> | null = null,
  active: number | null = null,
): FinishedCopy => {
  const chosen = select === null ? undefined : new Set(select);
  const counter = createLeanSites();
  counter.reset(active, Infinity, new Set());
  const tests: Array<TestResult> = [];
  const rows: Array<readonly [string, TestRow]> = [];
  for (const { name, first, second = first, observes, law = LAW } of fixture.tests) {
    const key = keyOf(name, file, law);
    if (chosen?.has(key) === false) {
      continue;
    }
    const passes = observes === undefined || counter.sites.b(observes, true);
    const verdict = { property: law, law, checkpoint: name, route: "case" };
    tests.push({
      key,
      fullName: `${law} > ${name}`,
      names: [law, name],
      state: passes ? "passed" : "failed",
      message: passes ? "" : "expected true",
    });
    rows.push([
      key,
      {
        key,
        hits: observes === undefined ? [] : [observes],
        infected: pass === 0 ? first : second,
        state: passes ? "pass" : "fail",
        verdicts: passes ? [] : [verdict],
        route: "case",
        calls: 1,
      },
    ]);
  }
  const key = backgroundOf(file);
  const infected = fixture.background?.[pass] ?? [];
  rows.push([key, { key, background: true, hits: infected, infected }]);
  return {
    unit: {
      file,
      timedOut: false,
      seconds: 0,
      duration: 0,
      setupErrors: [],
      hooks: [],
      tests,
      unhandled: [],
      rows,
      killed: false,
    },
    output: "",
    recorded: [],
  };
};

const run = async (fixture: Fixture, root = ".") => {
  const { mutants, laws = [{ file: FILE, id: LAW, owns: [SOURCE] }] } = fixture;
  const copies: Array<Pick<MutantCopy, "mutant" | "select">> = [];
  const client = createClient(1, (message) => {
    if (message.kind !== "task") {
      return;
    }
    const { task, id } = message;
    if (task.kind !== "copy" && task.kind !== "whole") {
      throw new Error(task.kind);
    }
    if (task.kind === "copy") {
      copies.push({ mutant: task.mutant, select: task.select });
    }
    const copy = copyOf(
      fixture,
      task.file,
      0,
      task.select,
      task.kind === "copy" ? task.mutant : null,
    );
    client.receive({ kind: "reply", id, reply: { kind: "finished", copy } });
  });
  const oracleFiles = new Set(Array.map(laws, ({ file }) => file));
  const runs = new Map<string, UnmutatedRuns>();
  const files = new Map<string, OracleFile>();
  const hangLimit = 1000;
  for (const file of oracleFiles) {
    runs.set(file, [copyOf(fixture, file, 0), copyOf(fixture, file, 1)]);
    files.set(
      file,
      openOracleFile({
        client,
        bundle: { id: file, file, code: "", installed: [] },
        mutants: mutants.length,
        hangLimit,
        onCases: Function.constVoid,
      }),
    );
  }
  const sources = new Set(Array.map(mutants, ({ source }) => source));
  const snapshot: OwnershipSnapshot = {
    owning: [...oracleFiles],
    sources: Array.map([...sources], (source) => [source, [], [...oracleFiles], [...oracleFiles]]),
  };
  const owners = {
    ...ownershipView(snapshot),
    ofSources: (some: ReadonlyArray<string>) => sourceOwnersOf(snapshot, some),
  };
  let evidence = readEvidence(runs, oracleFiles, { hangLimit });
  const input = {
    client,
    owners,
    files,
    oracleFiles,
    evidence: () => evidence,
    relative: (file: string) => file,
  };
  const { settleWork } = createJudge({
    ...input,
    tally: createTally(),
    isExhaustive: false,
    onResult: Function.constVoid,
    readAgain: () => {
      evidence = readEvidence(runs, oracleFiles, { hangLimit });
    },
  });
  const notes: Array<string> = [];
  const { found, unproven } = await findFreeRiders({
    ...input,
    settleWork,
    laws,
    mutants,
    results: mutants,
    credited: new Set(fixture.credited),
    findMistyped: (some) =>
      findMistyped({ root, directory: root, tsconfig: "tsconfig.json" }, some),
    log: (line) => {
      notes.push(line);
    },
  });
  return { found, unproven: [...unproven], copies, notes };
};

test("interleaved claims keep their order across credits, guards, probes and schema checks", async () => {
  const scratch = scratchDirs();
  const root = scratch.make();
  try {
    writeFiles(root, {
      "tsconfig.json": '{"include":["*.ts"]}',
      "schema.ts": "true satisfies boolean;",
    });
    const other = "stock.oracle.test.ts";
    const schema = "schema.oracle.test.ts";
    const result = await run(
      {
        laws: [
          { file: FILE, id: LAW, owns: ["credit.ts", "kill.ts", "pass.ts", "guard.ts"] },
          { file: other, id: LAW, owns: ["stock.ts"] },
          { file: schema, id: LAW, owns: ["schema.ts"] },
          { file: FILE, id: LAW, owns: ["empty.ts", "schema.ts", "open.ts"] },
        ],
        mutants: [
          site(1, "credit.ts"),
          site(2, "kill.ts"),
          site(3, "pass.ts"),
          { ...site(4, "guard.ts"), probeGuard: true },
          site(5, "empty.ts"),
          { ...site(6, "schema.ts"), schema: true, original: "true", replacement: "0" },
          { ...site(7, "open.ts"), outcome: "survived" },
          site(8, "stock.ts"),
          { ...site(9, "pass.ts"), probeGuard: true },
        ],
        tests: [{ name: "one", first: [1, 2, 3, 4, 7, 9], observes: 2 }],
        credited: [creditKey(keyOf("one"), "credit.ts")],
      },
      root,
    );
    expect(result).toEqual({
      found: [
        { file: FILE, law: LAW, source: "pass.ts", reached: 1 },
        { file: other, law: LAW, source: "stock.ts", reached: 0 },
        { file: FILE, law: LAW, source: "empty.ts", reached: 0 },
      ],
      unproven: [FILE, other, schema],
      copies: [
        { mutant: 2, select: [keyOf("one")] },
        { mutant: 3, select: [keyOf("one")] },
      ],
      notes: [],
    });
  } finally {
    scratch.dispose();
  }
});

test("background in the second run outranks direct reach and selects each law key once", async () => {
  const result = await run({
    mutants: [site(1), site(2)],
    tests: [
      { name: "z", first: [1] },
      { name: "a", first: [1, 2] },
      { name: "a", first: [1, 2] },
      { name: "b", first: [], observes: 2 },
      { name: "unrelated", first: [1], law: "rejects" },
    ],
    background: [[], [2]],
  });
  expect(result.copies).toEqual([{ mutant: 2, select: [keyOf("z"), keyOf("a"), keyOf("b")] }]);
  expect(result.unproven).toEqual([]);
});

test("reaching keys are the ordered union of both passes, including second-only mutants", async () => {
  const result = await run({
    mutants: [site(1), site(2)],
    tests: [
      { name: "early", first: [], second: [1] },
      { name: "late", first: [1], second: [1, 2], observes: 2 },
    ],
  });
  expect(result.copies).toEqual([
    { mutant: 1, select: [keyOf("late"), keyOf("early")] },
    { mutant: 2, select: [keyOf("late")] },
  ]);
  expect(result.unproven).toEqual([]);
});

test("a law without test keys stays unproven even with background infection", async () => {
  expect(
    await run({
      mutants: [site(1)],
      tests: [{ name: "other", first: [1], law: "rejects" }],
      background: [[1], [1]],
    }),
  ).toEqual({ found: [], unproven: [FILE], copies: [], notes: [] });
});

test("probes prefer wider reach then lower numbers and stop at the first kill", async () => {
  const result = await run({
    mutants: [site(3), site(2), site(1), site(4)],
    tests: [
      { name: "a", first: [1, 2, 3, 4], observes: 2 },
      { name: "b", first: [2, 3, 4] },
      { name: "c", first: [4] },
    ],
  });
  expect(result.copies).toEqual([
    { mutant: 4, select: [keyOf("a"), keyOf("b"), keyOf("c")] },
    { mutant: 2, select: [keyOf("a"), keyOf("b")] },
  ]);
  expect(result.unproven).toEqual([]);
});

test("a function claim counts reach across its source, with credit specific to each law", async () => {
  const result = await run({
    laws: [
      { file: FILE, id: LAW, owns: [`${SOURCE}#total`, `${SOURCE}#price`] },
      { file: FILE, id: "rejects", owns: [SOURCE] },
    ],
    mutants: [
      { ...site(1), function: "price.tax" },
      { ...site(2), function: "discount" },
    ],
    tests: [
      { name: "one", first: [] },
      { name: "two", first: [], law: "rejects" },
    ],
    background: [[2], []],
    credited: [creditKey(keyOf("two", FILE, "rejects"), SOURCE)],
  });
  expect(result.found).toEqual([{ file: FILE, law: LAW, source: SOURCE, reached: 1 }]);
  expect(result.copies).toEqual([{ mutant: 2, select: [keyOf("one")] }]);
});

for (const credited of [7, 6]) {
  test(`1,500 tests share seven sources with ${credited} credited and 15,000 unrelated mutants`, async () => {
    const owns = Array.makeBy(7, (i) => `source-${i}.ts`);
    const mutants = Array.makeBy(16_000, (i) => site(i, i < 1000 ? owns[i % 7] : "other.ts"));
    const infected = Array.map(mutants, ({ number }) => number);
    const background = Array.range(500, 8499);
    const tests = Array.makeBy(1500, (i) => ({ name: String(i), first: infected, observes: 6 }));
    const result = await run({
      laws: [{ file: FILE, id: LAW, owns }],
      tests,
      mutants,
      background: [background, background],
      credited: Array.map(owns.slice(0, credited), (source) => creditKey(keyOf("0"), source)),
    });
    expect(result.found).toEqual([]);
    expect(result.unproven).toEqual([]);
    expect(result.copies).toEqual(
      credited === 7 ? [] : [{ mutant: 6, select: Array.map(tests, ({ name }) => keyOf(name)) }],
    );
  });
}
