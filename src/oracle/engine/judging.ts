import {
  blockedOr,
  blockersOf,
  judgeMutant,
  targetsOf,
} from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { Targets, TestRow, Unit } from "@tanstack/oracles/oracle-gaps/classify.mjs";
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
import type { PackageClient } from "./package-client.ts";
import type { Tally } from "./tally.ts";
import type { FoundRejection, TrialEnding } from "./trials.ts";
import { TYPE_ERROR } from "./type-rejections.ts";
import type { OracleFile } from "./unmutated.ts";
import { isUndecided } from "./undecided.ts";

type Step = { readonly file: string; readonly select: ReadonlyArray<string> | null };

type Judged = {
  readonly mutant: Mutant;
  readonly owners: ReadonlySet<string>;
  readonly listed: ReadonlySet<string>;
  readonly targets: Targets;
  readonly wasCut: boolean;
  readonly isMistyped: boolean;
  readonly isExclusive: boolean;
};

type Undecided = { readonly judged: Judged; readonly result: JudgedMutant };

type JudgeInput = {
  readonly client: PackageClient;
  readonly tally: Tally;
  readonly owners: Owners;
  readonly files: ReadonlyMap<string, OracleFile>;
  readonly oracleFiles: ReadonlySet<string>;
  readonly evidence: () => Evidence;
  readonly readAgain: () => void;
  readonly relative: (file: string) => string;
  readonly isExhaustive: boolean;
  readonly onResult: (result: JudgedMutant) => void;
};

type Judge = {
  readonly judge: (mutant: Mutant, ending: TrialEnding) => Promise<void>;
  readonly undecided: () => number;
  readonly judgeUndecided: () => Promise<void>;
};

const SHORT_COST = 10;
const COSTLIER_WHEN_CUT = 10;

const sameTest = (unit: Unit, first: Evidence["first"], key: string): boolean => {
  const alone = new Map(unit.rows).get(key);
  const before = first.rows.get(key);
  return (
    alone?.hash === before?.hash &&
    alone?.observed === before?.observed &&
    alone?.calls === before?.calls
  );
};

export const createJudge = (input: JudgeInput): Judge => {
  const { client, tally, relative, files, isExhaustive } = input;
  const alone = new Map<string, Promise<FinishedCopy>>();
  const undecided: Array<Undecided> = [];

  const runAlone = async ({ file, select }: Step, isExclusive: boolean): Promise<FinishedCopy> => {
    const copy = await client.copy(
      { kind: "whole", file, bundle: file, select, records: false },
      SHORT_COST,
      { isExclusive },
    ).done;
    if (copy === undefined) {
      throw new Error(`${file} did not run`);
    }
    tally.count(copy);
    return copy;
  };

  const runAloneOnce = (step: Step, { isExclusive }: Judged): Promise<FinishedCopy> => {
    const key = `${isExclusive}\0${step.file}\0${step.select?.join("\0") ?? ""}`;
    const running = alone.get(key) ?? runAlone(step, isExclusive);
    alone.set(key, running);
    return running;
  };

  const startCopy = (
    { mutant, wasCut, isExclusive }: Judged,
    { file, select }: Step,
    stopsAtKill: boolean,
  ) => {
    const cost = files.get(file)?.cases()?.ms ?? SHORT_COST;
    const { callBudgetFor, horizonMs, ignored, limitMs } = input.evidence().ofFile(file);
    return client.copy(
      {
        kind: "copy",
        file,
        bundle: file,
        mutant: mutant.number,
        select,
        ignore: ignored,
        callBudget: callBudgetFor(select),
        horizon: horizonMs,
        stopsAtKill,
      },
      wasCut ? COSTLIER_WHEN_CUT * cost : cost,
      { limit: { ms: limitMs, cause: "out of time" }, isExclusive },
    );
  };

  const testsIn = (file: string): ReadonlyArray<string> =>
    input
      .evidence()
      .ofFile(file)
      .tests.map(({ key }) => key);

  const stepsOf = ({ targets }: Judged): ReadonlyArray<Step> =>
    targets.oracleTargets.flatMap((file) => {
      const chunks = judgeSequence({
        tests: input.evidence().ofFile(file).tests,
        reaching: targets.oracleKeys.filter((key) => fileOf(key) === file),
        background: targets.oracleKeys.includes(backgroundOf(file)),
      });
      return (chunks ?? [null]).map((select) => ({ file, select }));
    });

  const widerStep = async (judged: Judged, file: string): Promise<Step> => {
    const { targets } = judged;
    const whole: Step = { file, select: null };
    const keys = testsIn(file);
    const reaching = new Set(targets.oracleKeys);
    const start = keys.findIndex((key) => reaching.has(key));
    if (start <= 0 || reaching.has(backgroundOf(file))) {
      return whole;
    }
    const step = { file, select: keys.slice(start) };
    const { unit } = await runAloneOnce(step, judged);
    const evidence = input.evidence();
    return passesAlone(evidence, unit) &&
      step.select.every((key) => sameTest(unit, evidence.first, key))
      ? step
      : whole;
  };

  const cutOf = ({ targets }: Judged, steps: ReadonlyArray<Step>, at: number): MutantCut => {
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

  const judgementOf = (judged: Judged, units: ReadonlyArray<Unit>) =>
    judgeMutant(judged.mutant, { ...judged, units, baseline: input.evidence().baseline });

  const finish = (judged: Judged, units: ReadonlyArray<Unit>, cut?: MutantCut): void => {
    const { mutant, owners, targets } = judged;
    const { first, baseline } = input.evidence();
    const judgement: JudgedMutant = {
      ...mutant,
      oracleFiles: targets.oracleTargets,
      ordinaryFiles: targets.testTargets,
      cut,
      ...blockedOr(
        judgementOf(judged, units),
        first.failing.size === 0 ? [] : blockersOf(owners, first, targets, baseline, units),
      ),
    };
    const result = judged.isMistyped ? { ...judgement, outcome: TYPE_ERROR } : judgement;
    if (isUndecided(result) && !judged.isExclusive) {
      undecided.push({ judged, result });
    } else {
      input.onResult(result);
    }
  };

  const endsJudging = ({ unit }: FinishedCopy): boolean =>
    !isExhaustive &&
    (unit.killed === true || (unit.timedOut && (kills(input.evidence(), unit) || cutByTime(unit))));

  const runSteps = async (
    judged: Judged,
    steps: ReadonlyArray<Step>,
  ): Promise<ReadonlyArray<FinishedCopy>> => {
    const start = (step: Step) => startCopy(judged, step, !isExhaustive);
    const first = steps.slice(0, 1).map(start);
    if (!judged.wasCut) {
      const copy = await first[0]?.done;
      if (copy !== undefined && endsJudging(copy)) {
        return [copy];
      }
    }
    const running = [...first, ...steps.slice(1).map(start)];
    const cancelAfter = running.map(async ({ done }, at) => {
      const copy = await done;
      if (copy !== undefined && endsJudging(copy)) {
        for (const { cancel } of running.slice(at + 1)) {
          cancel();
        }
      }
    });
    await Promise.all(cancelAfter);
    const copies: Array<FinishedCopy> = [];
    for (const { done } of running) {
      const copy = await done;
      if (copy === undefined) {
        return copies;
      }
      copies.push(copy);
      if (endsJudging(copy)) {
        return copies;
      }
    }
    return copies;
  };

  const judgeByCopies = async (
    judged: Judged,
    steps: ReadonlyArray<Step>,
    isLast: boolean,
  ): Promise<void> => {
    const copies = await runSteps(judged, steps);
    for (const copy of copies) {
      tally.count(copy);
    }
    const evidence = input.evidence();
    const { baseline, failingLaws, fileWork } = evidence;
    const { units, overBudget } = await countedCopies(
      copies.map(({ unit }) => ({ file: unit.file, unit })),
      {
        budget: workBudget(judged.targets.oracleTargets.map((file) => fileWork.get(file))),
        work: baseline.work,
        failingLaws,
        kills: (unit) => kills(evidence, unit),
      },
    );
    const at = units.length - 1;
    const last = units[at];
    const step = steps[at];
    if (overBudget) {
      tally.countOverBudget();
    } else if (
      last !== undefined &&
      step !== undefined &&
      step.select !== null &&
      !isLast &&
      kills(evidence, last) &&
      !passesAlone(evidence, (await runAloneOnce(step, judged)).unit)
    ) {
      const wider = await Promise.all(
        judged.targets.oracleTargets.map((file) => widerStep(judged, file)),
      );
      await judgeByCopies(judged, wider, true);
      return;
    }
    finish(judged, units, last?.cause === "out of time" ? cutOf(judged, steps, at) : undefined);
  };

  const runInOrderTwice = async (targets: ReadonlyArray<string>): Promise<void> => {
    const differing = targets.flatMap((target) => {
      const file = files.get(target);
      return file?.differsInCalls() === true ? [file] : [];
    });
    if (differing.length > 0) {
      await Promise.all(differing.map((file) => file.runInOrderTwice()));
      input.readAgain();
    }
  };

  const rejectingUnit = ({ file, rejection }: FoundRejection): Unit | undefined => {
    const table = files.get(file)?.cases()?.table;
    const key = table?.tests[table.testOf[rejection.place] ?? -1];
    const { unit } = files.get(file)?.runs()[1] ?? {};
    const test = unit?.tests?.find((each) => each.key === key);
    if (key === undefined || test === undefined) {
      return undefined;
    }
    const { byWork, calls, message, route, verdicts } = rejection;
    const unmutated = new Map(unit?.rows).get(key);
    const row: TestRow = byWork
      ? { key, ...unmutated, calls }
      : {
          key,
          hash: "",
          count: 0,
          ...rejection.row,
          calls,
          verdicts,
          route,
          state: "fail",
          message,
        };
    return {
      file,
      timedOut: false,
      seconds: 0,
      duration: 0,
      setupErrors: [],
      hooks: [],
      tests: [byWork ? test : { ...test, state: "failed", message }],
      unhandled: [],
      rows: [[key, row]],
      killed: !byWork,
    };
  };

  const judgeOwned = async (judged: Judged): Promise<void> => {
    const { mutant, owners, targets } = judged;
    const { unmutated, valueChanges, baseline } = input.evidence();
    const unmutatedUnits = (): ReadonlyArray<Unit> =>
      targets.oracleTargets.flatMap((file) => {
        const run = unmutated.get(file);
        return run === undefined ? [] : [{ ...run, seconds: 0 }];
      });
    if (judged.isMistyped) {
      finish(judged, unmutatedUnits());
      return;
    }
    const { nondeterministic } = baseline;
    const isUnchanged = changesNothing(mutant.number, targets, {
      unmutated,
      valueChanges,
      nondeterministic,
    });
    if (isUnchanged && !isExhaustive) {
      tally.countUnchanged();
      finish(judged, unmutatedUnits());
      return;
    }
    await runInOrderTwice(targets.oracleTargets);
    const exact = {
      ...judged,
      targets: targetsOf(mutant, input.evidence().baseline, owners, input.oracleFiles),
    };
    const steps = isUnchanged
      ? targets.oracleTargets.map((file) => ({ file, select: null }))
      : stepsOf(exact);
    await judgeByCopies(exact, steps, isUnchanged);
  };

  const steady = async ({ oracleKeys }: Targets): Promise<void> => {
    const { nondeterministic } = input.evidence().baseline;
    const unsteady = new Set(oracleKeys.filter((key) => nondeterministic.has(key)).map(fileOf));
    if (unsteady.size > 0) {
      const varying = [...unsteady].flatMap((file) => files.get(file) ?? []);
      await Promise.all(varying.map((file) => file.runAgainAlone()));
      input.readAgain();
    }
  };

  const judgeAlone = async ({ judged, result }: Undecided): Promise<void> => {
    await steady(judged.targets);
    const { baseline } = input.evidence();
    const targets = targetsOf(judged.mutant, baseline, judged.owners, input.oracleFiles);
    if (targets.oracleKeys.every((key) => baseline.leftOut.has(key))) {
      input.onResult(result);
      return;
    }
    await judgeOwned({ ...judged, targets, wasCut: false, isExclusive: true });
  };

  return {
    undecided: () => undecided.length,
    judgeUndecided: async () => {
      for (const each of undecided) {
        await judgeAlone(each);
      }
    },
    judge: async (mutant, ending) => {
      const { owners, listed } = input.owners.at(mutant.source, mutant.position);
      const evidence = input.evidence();
      const targets = targetsOf(mutant, evidence.baseline, owners, input.oracleFiles);
      const found = typeof ending === "string" ? undefined : ending;
      const judged = {
        mutant,
        owners,
        listed,
        targets,
        wasCut: ending === "cut",
        isMistyped: ending === "mistyped",
        isExclusive: false,
      };
      if (owners.size === 0 || targets.oracleTargets.length === 0) {
        finish(judged, []);
        return;
      }
      const isTarget = found !== undefined && targets.oracleTargets.includes(found.file);
      const unit = isTarget ? rejectingUnit(found) : undefined;
      if (unit !== undefined && judgementOf(judged, [unit]).outcome === "killed") {
        finish(judged, [unit]);
        return;
      }
      await judgeOwned(judged);
    },
  };
};
