import { Array, Function, Order, String } from "effect";
import { posix } from "node:path";
import { judgeMutant, targetsOf } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { TestRow, Unit } from "@tanstack/oracles/oracle-gaps/classify.mjs";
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
};

type LawTests = {
  readonly keys: ReadonlyArray<string>;
  readonly reachedBy: ReadonlyMap<number, ReadonlyArray<string>>;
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
    functions.set(source, [...(functions.get(source) ?? []), name]);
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
    const claimed = Array.filter(
      bySource.get(source) ?? [],
      (mutant) => mutant.outcome !== "unowned" && isIn(functions, mutant.function),
    );
    return claimed.length === 0 ? [] : [{ file, law: id, source, claimed }];
  });

const testsOfLaw = (law: string, path: string, evidence: Evidence): LawTests => {
  const unit = evidence.unmutated.get(path);
  const keys = Array.flatMap(unit?.tests ?? [], ({ key, names }) =>
    names?.[0] === law ? [key] : [],
  );
  const reachedBy = new Map<number, Array<string>>();
  const add = (row: TestRow | undefined, reaching: ReadonlyArray<string>): void => {
    for (const mutant of row?.infected ?? []) {
      reachedBy.set(mutant, [...new Set([...(reachedBy.get(mutant) ?? []), ...reaching])]);
    }
  };
  if (keys.length > 0) {
    for (const { rows } of [evidence.first, evidence.second]) {
      for (const key of keys) {
        add(rows.get(key), [key]);
      }
      add(rows.get(backgroundOf(path)), keys);
    }
  }
  return { keys, reachedBy };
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
  mutants: ReadonlyArray<Mutant>,
  widest: number,
): ReadonlyArray<ReadonlyArray<Mutant>> => {
  const waves: Array<ReadonlyArray<Mutant>> = [];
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
    mutant: Mutant,
    path: string,
    tests: LawTests,
    isExclusive: boolean,
  ): Promise<ProbeAnswer> => {
    const keys = new Set(tests.keys);
    const select = tests.reachedBy.get(mutant.number) ?? [];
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
    mutants: ReadonlyArray<Mutant>,
    path: string,
    tests: LawTests,
  ): Promise<ProbeAnswer> => {
    const undecided: Array<Mutant> = [];
    for (const wave of inWaves(mutants, client.workers)) {
      const answers = await Promise.all(
        Array.map(wave, (mutant) => probe(mutant, path, tests, false)),
      );
      if (answers.includes("kills")) {
        return "kills";
      }
      undecided.push(...Array.filter(wave, (_, at) => answers[at] === "undecided"));
    }
    const again: Array<ProbeAnswer> = [];
    for (const mutant of undecided) {
      const answer = await probe(mutant, path, tests, true);
      if (answer === "kills") {
        return answer;
      }
      again.push(answer);
    }
    return answerOf(again);
  };

  const check = async ({ file, law, source, claimed }: Claim): Promise<Verdict> => {
    const path = paths.get(file);
    if (path === undefined) {
      return "unproven";
    }
    const tests = testsOfLaw(law, path, input.evidence());
    if (tests.keys.length === 0) {
      return "unproven";
    }
    const reached = Array.filter(
      bySource.get(source) ?? [],
      ({ number }) => number !== undefined && tests.reachedBy.has(number),
    );
    const found: FreeRider = { file, law, source, reached: reached.length };
    if (reached.length === 0) {
      return (await isExecutable(claimed)) ? found : "unproven";
    }
    if (Array.some(tests.keys, (key) => credited.has(creditKey(key, source)))) {
      return "earned";
    }
    const candidates = Array.filter(reached, ({ outcome }) => SETTLED.has(outcome));
    if (candidates.length === 0) {
      return "unproven";
    }
    await input.settleWork([path]);
    const reaching = (mutant: Mutant): number => tests.reachedBy.get(mutant.number)?.length ?? 0;
    const inOrder = Array.sort(
      Array.flatMap(candidates, ({ number }) => {
        const mutant = number === undefined ? undefined : byNumber.get(number);
        return mutant === undefined ? [] : [mutant];
      }),
      Order.combineAll([
        Order.flip(Order.mapInput(Order.Number, reaching)),
        Order.mapInput(Order.Number, ({ number }: Mutant) => number),
      ]),
    );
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

  const claims = Array.flatMap(input.laws, (law) =>
    paths.has(law.file) ? claimsOf(law, bySource) : [],
  );
  const checked = await Promise.all(Array.map(claims, check));
  return {
    found: Array.flatMap(checked, (verdict) => (typeof verdict === "string" ? [] : [verdict])),
    unproven: new Set(
      Array.flatMap(claims, ({ file }, at) => (checked[at] === "earned" ? [] : [file])),
    ),
  };
};
