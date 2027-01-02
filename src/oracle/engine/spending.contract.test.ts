import { String } from "effect";
import { describe, expect, test } from "bun:test";
import type { CaseSearch, MutantCopy, Task, TaskReply } from "./messages.ts";
import { createPhases } from "./phases.ts";
import { newSharedRun } from "./shared-run.ts";
import { createSpending } from "./spending.ts";

const A = "/pkg/src/a.oracle.test.ts";
const B = "/pkg/src/b.oracle.test.ts";

const on = (file: string) => ({ file, bundle: file });

const spentIn = (wallMs: number, cpuMs: number): TaskReply => ({
  kind: "nothing left",
  spent: { wallMs, cpuMs },
});

const copyOf = (mutant: number, bundle: string): MutantCopy => ({
  kind: "copy",
  file: A,
  bundle,
  mutant,
  select: null,
  ignore: [],
  callBudget: 1,
  horizon: 1,
  stopsAtKill: true,
});

const SEARCH: CaseSearch = {
  kind: "search",
  ...on(A),
  mutants: [],
  tries: 1,
  until: 1,
  checksWork: false,
  callBudget: 1,
  horizon: 1,
};

const SHARE: Task = { kind: "share", ...on(B), counters: newSharedRun(), isFirst: true };
const REFERENCE: Task = { kind: "whole", ...on(B), select: null, records: true };
const CONFIRMING: Task = { kind: "whole", ...on(B), select: null, records: false };

describe("the time of an oracle file", () => {
  test("is split between its unmutated runs and its mutants, with the slowest file first", () => {
    const spending = createSpending();
    spending.add(SHARE, spentIn(1000, 500));
    spending.add(REFERENCE, spentIn(2000, 1500));
    spending.add(CONFIRMING, spentIn(500, 250));
    spending.add(copyOf(7, A), spentIn(9000, 8000));

    expect(spending.files((file) => String.replace("/pkg/", "")(file))).toEqual([
      {
        file: "src/a.oracle.test.ts",
        baseline: { cpuSeconds: 0, wallSeconds: 0 },
        mutants: { cpuSeconds: 8, wallSeconds: 9 },
      },
      {
        file: "src/b.oracle.test.ts",
        baseline: { cpuSeconds: 2, wallSeconds: 3 },
        mutants: { cpuSeconds: 0.25, wallSeconds: 0.5 },
      },
    ]);
  });
});

test("a run on another baseline seed counts as an unmutated run", () => {
  const spending = createSpending();
  spending.add({ ...CONFIRMING, seed: "7" }, spentIn(2000, 1000));

  expect(spending.files((file) => String.replace("/pkg/", "")(file))).toEqual([
    {
      file: "src/b.oracle.test.ts",
      baseline: { cpuSeconds: 1, wallSeconds: 2 },
      mutants: { cpuSeconds: 0, wallSeconds: 0 },
    },
  ]);
});

describe("the slowest mutants", () => {
  test("add up the searches and copies of each mutant, and name an authored one by its id", () => {
    const spending = createSpending();
    spending.add(SEARCH, {
      kind: "searched",
      spent: { wallMs: 5000, cpuMs: 5000 },
      search: {
        rejected: [],
        left: [],
        unclear: [],
        notStarted: [],
        tried: 2,
        spent: [
          { mutant: 7, wallMs: 1000, cpuMs: 1000 },
          { mutant: 8, wallMs: 3000, cpuMs: 2000 },
        ],
      },
    });
    spending.add(copyOf(7, A), spentIn(4000, 3000));
    spending.add(copyOf(-1, `${A}\0authored:x`), spentIn(3500, 500));

    expect(spending.slowestMutants(2)).toEqual([
      { name: "7", cpuSeconds: 4, wallSeconds: 5 },
      { name: "authored:x", cpuSeconds: 0.5, wallSeconds: 3.5 },
    ]);
  });
});

describe("the time of a phase", () => {
  test("counts overlapping work once and leaves out the pauses between", () => {
    let now = 1000;
    const phases = createPhases(() => now);
    const leaveFirst = phases.enter("bundling");
    now += 1000;
    const leaveSecond = phases.enter("bundling");
    now += 1000;
    leaveFirst();
    now += 1000;
    leaveSecond();
    now += 5000;
    phases.enter("mutants");
    now += 2000;

    expect(phases.seconds()).toEqual({
      planning: 0,
      owners: 0,
      typecheck: 0,
      bundling: 3,
      baselines: 0,
      mutants: 2,
      schemaMistakes: 0,
      total: 10,
    });
  });
});
