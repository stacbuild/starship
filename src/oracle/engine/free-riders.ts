import { Array, Function, Order, String } from "effect";
import { posix } from "node:path";
import { judgeMutant, targetsOf } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { Unit } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import { splitEntry } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import { countOnly, cutByTime } from "@tanstack/oracles/oracle-gaps/plan.mjs";
import type { JudgedMutant } from "@tanstack/oracles/oracle-gaps/report.mjs";
import type { Mutant } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
import { escapeControls, streamLine } from "@tanstack/oracles/oracle-gaps/stream.mjs";
import type { LawClaims } from "./checks.ts";
import type { Evidence } from "./evidence.ts";
import { backgroundOf, passesAlone } from "./evidence.ts";
import type { Owners } from "./ownership.ts";
import type { PackageClient } from "./package-client.ts";
import { TYPE_ERROR } from "./type-rejections.ts";
import type { OracleFile } from "./unmutated.ts";

export type FreeRider = {
  readonly file: string;
  readonly law: string;
  readonly source: string;
  readonly reached: number;
};

type FreeRidersInput = {
  readonly client: PackageClient;
  readonly owners: Owners;
  readonly files: ReadonlyMap<string, OracleFile>;
  readonly oracleFiles: ReadonlySet<string>;
  readonly evidence: () => Evidence;
  readonly relative: (file: string) => string;
  readonly settleWork: (files: ReadonlyArray<string>) => Promise<void>;
  readonly laws: ReadonlyArray<LawClaims>;
  readonly mutants: ReadonlyArray<Mutant>;
  readonly results: ReadonlyArray<JudgedMutant>;
  readonly credited: ReadonlySet<string>;
  readonly findMistyped: (
    mutants: ReadonlyArray<JudgedMutant>,
  ) => Promise<ReadonlySet<JudgedMutant>>;
  readonly log: (line: string) => void;
};

type Claim = {
  readonly file: string;
  readonly law: string;
  readonly source: string;
  readonly claimed: ReadonlyArray<JudgedMutant>;
  readonly inSource: ReadonlyArray<JudgedMutant>;
};

type LawTests = {
  readonly keys: ReadonlyArray<string>;
  readonly keySet: ReadonlySet<string>;
};

type ProbeTarget = {
  readonly mutant: Mutant;
  readonly reaching: ReadonlySet<string> | "background";
};

export type FreeRiders = {
  readonly found: ReadonlyArray<FreeRider>;
  readonly unproven: ReadonlySet<string>;
};

type Verdict = FreeRider | "earned" | "unproven";

type ProbeAnswer = "kills" | "passes" | "undecided";

const SETTLED: ReadonlySet<string> = new Set(["killed", TYPE_ERROR]);
const COPY_COST_MS = 10;
const ANY_FUNCTION = "";

export const creditKey: {
  (source: string): (test: string) => string;
  (test: string, source: string): string;
} = Function.dual(2, (test: string, source: string): string => `${test}\0${source}`);

const describeFreeRider = ({ file, law, source, reached }: FreeRider): string =>
  escapeControls(
    `free-rider owns: law "${law}" in ${file} claims ${source} but ${reached === 0 ? "reaches 0 mutants in it" : `kills 0 of the ${reached} mutants it reaches there`}`,
  );

export const freeRiderLine = (freeRider: FreeRider): string =>
  streamLine("note", describeFreeRider(freeRider));

export const freeRidersSection = (freeRiders: ReadonlyArray<FreeRider>): string =>
  freeRiders.length === 0
    ? ""
    : `\n## Free-rider owns\n\n${Array.join(
        Array.map(freeRiders, (freeRider) => `- ${describeFreeRider(freeRider)}\n`),
        "",
      )}`;

const undecidedLine = ({ file, law, source }: FreeRider): string =>
  streamLine(
    "note",
    escapeControls(
      `free-rider owns: whether law "${law}" in ${file} kills a mutant in ${source} stays undecided: a clock ended its copies, or its tests vary`,
    ),
  );

const functionsBySource = (
  owns: ReadonlyArray<string>,
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const functions = new Map<string, Array<string>>();
  for (const entry of owns) {
    const [path, name = ANY_FUNCTION] = splitEntry(entry);
    const source = posix.normalize(path);
    const names = functions.get(source) ?? [];
    names.push(name);
    functions.set(source, names);
  }
  return functions;
};

const isIn = (functions: ReadonlyArray<string>, name: string | undefined): boolean =>
  Array.some(
    functions,
    (owned) => owned === ANY_FUNCTION || String.startsWith(`${owned}.`)(`${name ?? ""}.`),
  );

const claimsOf = (
  { file, id, owns }: LawClaims,
  bySource: ReadonlyMap<string, ReadonlyArray<JudgedMutant>>,
): ReadonlyArray<Claim> =>
  Array.flatMap([...functionsBySource(owns)], ([source, functions]) => {
    const inSource = bySource.get(source) ?? [];
    const claimed = Array.filter(
      inSource,
      (mutant) => mutant.outcome !== "unowned" && isIn(functions, mutant.function),
    );
    return claimed.length === 0 ? [] : [{ file, law: id, source, claimed, inSource }];
  });

const reachability = (
  path: string,
  evidence: Evidence,
  keys: ReadonlyArray<string>,
  claims: ReadonlyArray<Claim>,
  credited: ReadonlySet<string>,
) => {
  const relevant = new Set<number>();
  const uncreditedRelevant = new Set<number>();
  const earned = new Set<string>();
  for (const { source, inSource } of claims) {
    const hasCredit = Array.some(keys, (key) => credited.has(creditKey(key, source)));
    if (hasCredit) {
      earned.add(source);
    }
    for (const { number } of inSource) {
      if (number !== undefined) {
        relevant.add(number);
        if (!hasCredit) {
          uncreditedRelevant.add(number);
        }
      }
    }
  }

  const passes = [evidence.first, evidence.second];
  const background = new Set<number>();
  for (const { rows } of passes) {
    for (const mutant of rows.get(backgroundOf(path))?.infected ?? []) {
      if (relevant.has(mutant)) {
        background.add(mutant);
      }
    }
  }

  const direct = new Map<number, Set<string>>();
  const reachedOnly = new Set<number>();
  for (const { rows } of passes) {
    for (const key of keys) {
      for (const mutant of rows.get(key)?.infected ?? []) {
        if (!relevant.has(mutant) || background.has(mutant)) {
          continue;
        }
        if (!uncreditedRelevant.has(mutant)) {
          reachedOnly.add(mutant);
          continue;
        }
        let reaching = direct.get(mutant);
        if (reaching === undefined) {
          reaching = new Set();
          direct.set(mutant, reaching);
        }
        reaching.add(key);
      }
    }
  }
  return {
    earned,
    isReached: ({ number }: JudgedMutant) =>
      number !== undefined &&
      (background.has(number) || direct.has(number) || reachedOnly.has(number)),
    reaching: (number: number): ProbeTarget["reaching"] | undefined =>
      background.has(number) ? "background" : direct.get(number),
  };
};

const probeOrder = (
  candidates: ReadonlyArray<JudgedMutant>,
  byNumber: ReadonlyMap<number, Mutant>,
  reach: ReturnType<typeof reachability>,
  tests: LawTests,
): ReadonlyArray<ProbeTarget> => {
  const targets = Array.flatMap(candidates, ({ number }): ReadonlyArray<ProbeTarget> => {
    const mutant = number === undefined ? undefined : byNumber.get(number);
    if (mutant === undefined) {
      return [];
    }
    const reaching = reach.reaching(mutant.number);
    return reaching === undefined ? [] : [{ mutant, reaching }];
  });
  const count = ({ reaching }: ProbeTarget) =>
    reaching === "background" ? tests.keys.length : reaching.size;
  return Array.sort(
    targets,
    Order.combineAll([
      Order.flip(Order.mapInput(Order.Number, count)),
      Order.mapInput(Order.Number, ({ mutant }: ProbeTarget) => mutant.number),
    ]),
  );
};

const onlyTests = (unit: Unit, keys: ReadonlySet<string>, path: string): Unit =>
  unit.timedOut
    ? {
        ...unit,
        builtIn: Array.filter(unit.builtIn ?? [], ({ key }) => key !== undefined && keys.has(key)),
        earlyVerdicts: Array.filter(unit.earlyVerdicts ?? [], ({ test }) =>
          keys.has(`${path} > ${test}`),
        ),
      }
    : {
        ...unit,
        tests: Array.filter(unit.tests, ({ key }) => keys.has(key)),
        rows: Array.filter(unit.rows, ([key]) => keys.has(key)),
      };

const inWaves = (
  mutants: ReadonlyArray<ProbeTarget>,
  widest: number,
): ReadonlyArray<ReadonlyArray<ProbeTarget>> => {
  const waves: Array<ReadonlyArray<ProbeTarget>> = [];
  let size = 1;
  for (let start = 0; start < mutants.length; start += waves.at(-1)?.length ?? size) {
    waves.push(mutants.slice(start, start + size));
    size = Math.min(widest, size * 2);
  }
  return waves;
};

const answerOf = (answers: ReadonlyArray<ProbeAnswer>): ProbeAnswer => {
  if (answers.includes("kills")) {
    return "kills";
  }
  return answers.includes("undecided") ? "undecided" : "passes";
};

const createProbe = (input: FreeRidersInput) => {
  const { client, owners, oracleFiles } = input;
  const passing = new Map<string, Promise<boolean>>();

  const runCopy = async (
    mutant: Mutant,
    path: string,
    select: ReadonlyArray<string> | null,
    isExclusive: boolean,
  ): Promise<Unit | undefined> => {
    const { callBudgetFor, horizonMs, ignored, limitMs } = input.evidence().ofFile(path);
    const copy = await client.copy(
      {
        kind: "copy",
        file: path,
        bundle: path,
        mutant: mutant.number,
        select,
        ignore: ignored,
        callBudget: callBudgetFor(select),
        horizon: horizonMs,
        stopsAtKill: select !== null,
      },
      input.files.get(path)?.cases()?.ms ?? COPY_COST_MS,
      { limit: { ms: limitMs, cause: "out of time" }, isExclusive },
    ).done;
    return copy?.unit;
  };

  const passesUnmutated = async (path: string, select: ReadonlyArray<string>): Promise<boolean> => {
    const copy = await client.copy(
      { kind: "whole", file: path, bundle: path, select, records: false },
      COPY_COST_MS,
    ).done;
    return copy !== undefined && passesAlone(input.evidence(), copy.unit);
  };

  const passesOnce = (path: string, select: ReadonlyArray<string>): Promise<boolean> => {
    const key = `${path}\0${Array.join(select, "\0")}`;
    const known = passing.get(key) ?? passesUnmutated(path, select);
    passing.set(key, known);
    return known;
  };

  const readUnit = (
    mutant: Mutant,
    path: string,
    keys: ReadonlySet<string>,
    unit: Unit | undefined,
  ): ProbeAnswer => {
    const { baseline } = input.evidence();
    const owned = owners.at(mutant.source, mutant.position);
    if (unit === undefined) {
      return "undecided";
    }
    const counted = countOnly(onlyTests(unit, keys, path), baseline.work);
    const { outcome } = judgeMutant(mutant, {
      owners: owned.owners,
      listed: owned.listed,
      targets: targetsOf(mutant, baseline, owned.owners, oracleFiles),
      units: [counted],
      baseline,
    });
    if (outcome === "killed") {
      return "kills";
    }
    return cutByTime(unit) ? "undecided" : "passes";
  };

  return async (
    { mutant, reaching }: ProbeTarget,
    path: string,
    tests: LawTests,
    isExclusive: boolean,
  ): Promise<ProbeAnswer> => {
    const keys = tests.keySet;
    const select = reaching === "background" ? tests.keys : [...reaching];
    const answer = readUnit(mutant, path, keys, await runCopy(mutant, path, select, isExclusive));
    return answer !== "kills" || (await passesOnce(path, select))
      ? answer
      : readUnit(mutant, path, keys, await runCopy(mutant, path, null, isExclusive));
  };
};

export const findFreeRiders = async (input: FreeRidersInput): Promise<FreeRiders> => {
  const { client, results, credited, relative } = input;
  const paths = new Map(Array.map([...input.files.keys()], (path) => [relative(path), path]));
  const byNumber = new Map(Array.map(input.mutants, (mutant) => [mutant.number, mutant]));
  const probe = createProbe(input);
  const bySource = new Map<string, Array<JudgedMutant>>();
  for (const result of results) {
    if (result.probeGuard !== true) {
      const known = bySource.get(result.source) ?? [];
      known.push(result);
      bySource.set(result.source, known);
    }
  }

  const isExecutable = async (mutants: ReadonlyArray<JudgedMutant>): Promise<boolean> => {
    if (Array.some(mutants, ({ schema }) => schema !== true)) {
      return true;
    }
    const mistyped = await input.findMistyped(mutants);
    return Array.some(mutants, (mutant) => !mistyped.has(mutant));
  };

  const answerFor = async (
    mutants: ReadonlyArray<ProbeTarget>,
    path: string,
    tests: LawTests,
  ): Promise<ProbeAnswer> => {
    const undecided: Array<ProbeTarget> = [];
    for (const wave of inWaves(mutants, client.workers)) {
      const answers = await Promise.all(
        Array.map(wave, (target) => probe(target, path, tests, false)),
      );
      if (answers.includes("kills")) {
        return "kills";
      }
      undecided.push(...Array.filter(wave, (_, at) => answers[at] === "undecided"));
    }
    const again: Array<ProbeAnswer> = [];
    for (const target of undecided) {
      const answer = await probe(target, path, tests, true);
      if (answer === "kills") {
        return answer;
      }
      again.push(answer);
    }
    return answerOf(again);
  };

  const checkProbes = async (
    path: string,
    tests: LawTests,
    inOrder: ReadonlyArray<ProbeTarget>,
    candidates: ReadonlyArray<JudgedMutant>,
    found: FreeRider,
  ): Promise<Verdict> => {
    await input.settleWork([path]);
    const answer = await answerFor(inOrder, path, tests);
    if (answer === "kills") {
      return "earned";
    }
    if (!(await isExecutable(candidates))) {
      return "unproven";
    }
    const { leftOut } = input.evidence().baseline;
    if (answer === "undecided" || Array.some(tests.keys, (key) => leftOut.has(key))) {
      input.log(undecidedLine(found));
      return "unproven";
    }
    return found;
  };

  const verdicts: Array<Verdict> = [];
  const pending: Array<Promise<void>> = [];
  const record = async (at: number, result: Promise<Verdict>): Promise<void> => {
    verdicts[at] = await result;
  };
  const check = (
    { file, law, source, claimed, inSource, at }: Claim & { readonly at: number },
    path: string,
    tests: LawTests,
    reach: ReturnType<typeof reachability>,
  ): void => {
    const reached = Array.filter(inSource, reach.isReached);
    const found = { file, law, source, reached: reached.length };
    if (reached.length === 0) {
      const result = isExecutable(claimed).then((ok): Verdict => (ok ? found : "unproven"));
      pending.push(record(at, result));
      return;
    }
    if (reach.earned.has(source)) {
      verdicts[at] = "earned";
      return;
    }
    const candidates = Array.filter(reached, ({ outcome }) => SETTLED.has(outcome));
    if (candidates.length === 0) {
      verdicts[at] = "unproven";
      return;
    }
    const inOrder = probeOrder(candidates, byNumber, reach, tests);
    pending.push(record(at, checkProbes(path, tests, inOrder, candidates, found)));
  };

  const claims = Array.flatMap(input.laws, (law) =>
    paths.has(law.file) ? claimsOf(law, bySource) : [],
  );
  const evidence = input.evidence();
  const indexed = Array.map(claims, (claim, at) => ({ ...claim, at }));
  for (const [file, group] of Map.groupBy(indexed, (claim) => claim.file)) {
    const path = paths.get(file);
    const unit = path === undefined ? undefined : evidence.unmutated.get(path);
    const byLaw = Map.groupBy(unit?.tests ?? [], ({ names }) => names?.[0]);
    for (const [law, entries] of Map.groupBy(group, (claim) => claim.law)) {
      const keys = Array.dedupe(Array.map(byLaw.get(law) ?? [], ({ key }) => key));
      if (path === undefined || keys.length === 0) {
        for (const { at } of entries) {
          verdicts[at] = "unproven";
        }
        continue;
      }
      const tests = { keys, keySet: new Set(keys) };
      const reach = reachability(path, evidence, keys, entries, credited);
      for (const claim of entries) {
        check(claim, path, tests, reach);
      }
    }
  }
  await Promise.all(pending);
  return {
    found: Array.flatMap(verdicts, (verdict) => (typeof verdict === "string" ? [] : [verdict])),
    unproven: new Set(
      Array.flatMap(claims, ({ file }, at) => (verdicts[at] === "earned" ? [] : [file])),
    ),
  };
};
