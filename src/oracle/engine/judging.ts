import {
  blockedOr,
  blockersOf,
  judgeMutant,
  targetsOf,
} from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { Targets, Unit } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import {
  changesNothing,
  countedCopies,
  cutByTime,
  judgeSequence,
  workBudget,
} from "@tanstack/oracles/oracle-gaps/plan.mjs";
import type { JudgedMutant, MutantCut } from "@tanstack/oracles/oracle-gaps/report.mjs";
import type { Mutant } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
import type { Evidence } from "./evidence.ts";
import { backgroundOf, fileOf, kills, passesAlone } from "./evidence.ts";
import type { FinishedCopy } from "./messages.ts";
import type { Owners } from "./ownership.ts";
import type { Pool, Slot } from "./pool.ts";
import type { Queue } from "./queue.ts";
import type { Tally } from "./tally.ts";
import { runUnmutated } from "./unmutated.ts";

type Step = { readonly file: string; readonly select: ReadonlyArray<string> | null };

type Judged = {
  readonly mutant: Mutant;
  readonly owners: ReadonlySet<string>;
  readonly listed: ReadonlySet<string>;
  readonly targets: Targets;
};

type Attempt = {
  readonly steps: ReadonlyArray<Step>;
  readonly copies: Map<number, FinishedCopy>;
  readonly isLast: boolean;
  killedAt: number;
  isSettled: boolean;
};

type JudgeInput = {
  readonly pool: Pool;
  readonly queue: Queue;
  readonly tally: Tally;
  readonly owners: Owners;
  readonly oracleFiles: ReadonlySet<string>;
  readonly evidence: () => Evidence;
  readonly relative: (file: string) => string;
  readonly onResult: (result: JudgedMutant) => void;
  readonly onError: (error: unknown) => void;
};

const newAttempt = (steps: ReadonlyArray<Step>, isLast: boolean): Attempt => ({
  steps,
  copies: new Map(),
  isLast,
  killedAt: Infinity,
  isSettled: false,
});

const sameTest = (unit: Unit, first: Evidence["first"], key: string): boolean => {
  const alone = new Map(unit.rows).get(key);
  const before = first.rows.get(key);
  return (
    alone?.hash === before?.hash &&
    alone?.observed === before?.observed &&
    alone?.calls === before?.calls
  );
};

export const createJudge = (input: JudgeInput): ((mutant: Mutant) => void) => {
  const { pool, queue, tally, relative } = input;
  const alone = new Map<string, Promise<FinishedCopy>>();

  const runAlone = ({ file, select }: Step): Promise<FinishedCopy> => {
    const key = `${file}\0${select?.join("\0") ?? ""}`;
    const known = alone.get(key);
    if (known !== undefined) {
      return known;
    }
    const finished = Promise.withResolvers<FinishedCopy>();
    alone.set(key, finished.promise);
    queue.add("urgent", [
      {
        run: async (slot) => {
          const copy = await runUnmutated(pool, slot, { file, select, records: false });
          tally.count(copy);
          finished.resolve(copy);
        },
      },
    ]);
    return finished.promise;
  };

  const stepsOf = ({ targets }: Judged): ReadonlyArray<Step> =>
    targets.oracleTargets.flatMap((file) => {
      const chunks = judgeSequence({
        tests: input.evidence().ofFile(file).tests,
        reaching: targets.oracleKeys.filter((key) => fileOf(key) === file),
        background: targets.oracleKeys.includes(backgroundOf(file)),
      });
      return (chunks ?? [null]).map((select) => ({ file, select }));
    });

  const testsIn = (file: string): ReadonlyArray<string> => {
    const { tests } = input.evidence().ofFile(file);
    return tests.map(({ key }) => key);
  };

  const widerStep = async ({ targets }: Judged, file: string): Promise<Step> => {
    const whole: Step = { file, select: null };
    const keys = testsIn(file);
    const reaching = new Set(targets.oracleKeys);
    const start = keys.findIndex((key) => reaching.has(key));
    if (start <= 0 || reaching.has(backgroundOf(file))) {
      return whole;
    }
    const step = { file, select: keys.slice(start) };
    const { unit } = await runAlone(step);
    const evidence = input.evidence();
    return passesAlone(evidence, unit) &&
      step.select.every((key) => sameTest(unit, evidence.first, key))
      ? step
      : whole;
  };

  const cutOf = ({ targets }: Judged, { steps }: Attempt, at: number): MutantCut => {
    const reaching = targets.oracleKeys.filter((key) => key !== backgroundOf(fileOf(key)));
    const ran = steps
      .slice(0, at)
      .reduce((sum, { file, select }) => sum + (select ?? testsIn(file)).length, 0);
    const count = { ran: Math.min(ran, reaching.length), of: reaching.length };
    const { file = "", select = null } = steps[at] ?? {};
    const next = (select ?? testsIn(file))[0];
    if (next === undefined) {
      return { ...count, next: relative(file) };
    }
    const names = next.split(" > ").slice(1);
    return { ...count, next: [relative(file), ...names].join(" > "), file: relative(file), names };
  };

  const finish = (judged: Judged, units: ReadonlyArray<Unit>, cut?: MutantCut): void => {
    const { mutant, owners, targets } = judged;
    const { first, baseline } = input.evidence();
    input.onResult({
      ...mutant,
      oracleFiles: targets.oracleTargets,
      ordinaryFiles: targets.testTargets,
      cut,
      ...blockedOr(
        judgeMutant(mutant, { ...judged, units, baseline }),
        blockersOf(owners, first, targets, baseline, units),
      ),
    });
  };

  const start = (judged: Judged, attempt: Attempt, lane: "urgent" | "mutants"): void => {
    const taskOf = (step: Step, at: number) => ({
      isNeeded: () => at <= attempt.killedAt,
      run: async (slot: Slot) => {
        const { callBudget, horizonMs, ignored, limitMs } = input.evidence().ofFile(step.file);
        const copy = await pool.ask(
          slot,
          {
            kind: "copy",
            ...step,
            bundle: step.file,
            records: false,
            mutant: judged.mutant.number,
            ignore: ignored,
            callBudget,
            horizon: horizonMs,
          },
          { ms: limitMs, cause: "out of time" },
        );
        const { unit } = copy;
        if (unit.cause === "no progress") {
          pool.replace(slot);
        }
        attempt.copies.set(at, copy);
        const evidence = input.evidence();
        if (
          unit.killed === true ||
          (unit.timedOut && unit.cause !== "spin" && (kills(evidence, unit) || cutByTime(unit)))
        ) {
          attempt.killedAt = Math.min(attempt.killedAt, at);
        } else if (at === 0) {
          queue.add(
            "urgent",
            attempt.steps.slice(1).map((next, index) => taskOf(next, index + 1)),
          );
        }
        decide(judged, attempt).catch(input.onError);
      },
    });
    queue.add(
      lane,
      attempt.steps.slice(0, 1).map((step) => taskOf(step, 0)),
    );
  };

  const decide = async (judged: Judged, attempt: Attempt): Promise<void> => {
    const needed = attempt.steps.slice(0, attempt.killedAt + 1);
    const copies = needed.flatMap((_, at) => attempt.copies.get(at) ?? []);
    if (attempt.isSettled || copies.length < needed.length) {
      return;
    }
    attempt.isSettled = true;
    for (const copy of copies) {
      tally.count(copy);
    }
    const evidence = input.evidence();
    const { baseline, failingLaws, mostCalls } = evidence;
    const { units, overBudget } = await countedCopies(
      copies.map(({ unit }) => ({ file: unit.file, unit })),
      {
        budget: workBudget(judged.targets.oracleTargets.map((file) => mostCalls.get(file))),
        work: baseline.work,
        failingLaws,
        kills: (unit) => kills(evidence, unit),
      },
    );
    const at = units.length - 1;
    const last = units[at];
    const step = attempt.steps[at];
    if (overBudget) {
      tally.countOverBudget();
    } else if (
      last !== undefined &&
      step !== undefined &&
      step.select !== null &&
      !attempt.isLast &&
      kills(evidence, last) &&
      !passesAlone(evidence, (await runAlone(step)).unit)
    ) {
      const wider = await Promise.all(
        judged.targets.oracleTargets.map((file) => widerStep(judged, file)),
      );
      start(judged, newAttempt(wider, true), "urgent");
      return;
    }
    finish(judged, units, last?.cause === "out of time" ? cutOf(judged, attempt, at) : undefined);
    queue.close();
  };

  return (mutant) => {
    const { owners, listed } = input.owners.at(mutant.source, mutant.position);
    const evidence = input.evidence();
    const targets = targetsOf(mutant, evidence.baseline, owners, input.oracleFiles);
    const judged = { mutant, owners, listed, targets };
    if (owners.size === 0 || targets.oracleTargets.length === 0) {
      finish(judged, []);
      return;
    }
    const { unmutated, valueChanges, baseline } = evidence;
    const { nondeterministic } = baseline;
    if (changesNothing(mutant.number, targets, { unmutated, valueChanges, nondeterministic })) {
      tally.countUnchanged();
      finish(
        judged,
        targets.oracleTargets.flatMap((file) => {
          const unit = unmutated.get(file);
          return unit === undefined ? [] : [{ ...unit, seconds: 0 }];
        }),
      );
      return;
    }
    queue.open(1);
    start(judged, newAttempt(stepsOf(judged), false), "mutants");
  };
};
