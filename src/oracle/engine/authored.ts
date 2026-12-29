import { Array, Function, Option, Order, Result, Schema } from "effect";
import { readFileSync } from "node:fs";
import { blockedOr, blockersOf, judgeAuthored } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { Unit } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { OwnedUnit } from "@tanstack/oracles/oracle-gaps/owners.mjs";
import { countOnly, lawCut } from "@tanstack/oracles/oracle-gaps/plan.mjs";
import { authoredKey } from "@tanstack/oracles/oracle-gaps/report.mjs";
import type { JudgedMutant } from "@tanstack/oracles/oracle-gaps/report.mjs";
import { bundleFile } from "./bundling.ts";
import { buildProblemOf } from "./error-text.ts";
import type { Evidence } from "./evidence.ts";
import type { PatchedSource } from "./instrumenting.ts";
import type { Bundle } from "./messages.ts";
import type { Owners } from "./ownership.ts";
import type { PackageClient } from "./package-client.ts";
import type { Tally } from "./tally.ts";
import { isRefusal } from "./refusals.ts";
import { isUndecided } from "./undecided.ts";

type AuthoredInput = {
  readonly client: PackageClient;
  readonly tally: Tally;
  readonly owners: Owners;
  readonly testFiles: ReadonlySet<string>;
  readonly code: ReadonlyMap<string, string>;
  readonly evidence: Evidence;
};

type AuthoredResult = JudgedMutant & { outcome: string };

type Job = {
  readonly result: AuthoredResult;
  readonly unit: OwnedUnit;
  readonly patched: PatchedSource;
  readonly files: ReadonlyArray<string>;
  readonly units: Map<string, Unit>;
};

const NO_MUTANT = -1;
const COST = 100;

const failingSource = (source: string, error: unknown, original: string): string => {
  const { message, position } = buildProblemOf(error);
  const at = position === undefined ? "" : ` (${source}:${position.line}:${position.column})`;
  const text = Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(
      `Transform failed with 1 error: ${message}${at}`,
    ),
  );
  return `throw new Error(${text});\n${original}`;
};

const bundlePatched = async (
  { patched: { path, code, mutant } }: Job,
  file: string,
  id: string,
  instrumented: ReadonlyMap<string, string>,
): Promise<Bundle> => {
  const bundleWith = (text: string): Promise<Bundle> =>
    bundleFile({ file, id, replaced: new Map([...instrumented, [path, text]]) });
  try {
    return await bundleWith(code);
  } catch (error) {
    if (isRefusal(error)) {
      throw error;
    }
    const original = instrumented.get(path) ?? readFileSync(path, "utf8");
    return bundleWith(failingSource(mutant.source, error, original));
  }
};

const resultOf = (
  { mutant, applied }: PatchedSource,
  outcome: string,
  name = "authored mutants",
): AuthoredResult => {
  const described = {
    id: `authored:${mutant.id}`,
    authored: true,
    authoredId: mutant.id,
    source: mutant.source,
    key: authoredKey(mutant.source, mutant.id),
    operator: "authored",
    function: name,
    intent: mutant.intent,
    author: mutant.author,
    original: mutant.find,
    replacement: mutant.replace,
    line: applied?.line,
  };
  return { ...described, outcome };
};

const judge = ({ result, unit, files, units }: Job, evidence: Evidence): void => {
  const ordered = Array.flatMap(files, (file) => {
    const found = units.get(file);
    return found === undefined ? [] : [found];
  });
  const cut = Option.getOrElse(
    Array.findFirstIndex(ordered, (each) => lawCut(each, evidence.failingLaws)),
    () => -1,
  );
  const counted = cut < 0 ? ordered : ordered.slice(0, cut + 1);
  const { first, baseline } = evidence;
  Object.assign(
    result,
    { class: undefined, detail: undefined, detectedOutcome: undefined },
    blockedOr(
      judgeAuthored(counted, baseline, unit.listed),
      blockersOf(unit.owners, first, undefined, baseline, counted),
    ),
  );
};

export const judgeAuthoredMutants: {
  (
    arg1: AuthoredInput,
  ): (patchedSources: ReadonlyArray<PatchedSource>) => Promise<ReadonlyArray<JudgedMutant>>;
  (
    patchedSources: ReadonlyArray<PatchedSource>,
    arg1: AuthoredInput,
  ): Promise<ReadonlyArray<JudgedMutant>>;
} = Function.dual(
  2,
  async (
    patchedSources: ReadonlyArray<PatchedSource>,
    { client, tally, owners, testFiles, code, evidence }: AuthoredInput,
  ): Promise<ReadonlyArray<JudgedMutant>> => {
    const jobs: Array<Job> = [];

    const runFile = async (job: Job, file: string, isExclusive: boolean): Promise<void> => {
      const id = `${file}\0${job.result.id}`;
      client.provide(await bundlePatched(job, file, id, code));
      const { callBudget, horizonMs, ignored } = evidence.ofFile(file);
      const copy = await client.copy(
        {
          kind: "copy",
          file,
          bundle: id,
          mutant: NO_MUTANT,
          select: null,
          ignore: ignored,
          callBudget,
          horizon: horizonMs,
          stopsAtKill: true,
        },
        COST,
        { limit: { ms: horizonMs, cause: "backstop" }, isExclusive },
      ).done;
      client.drop(id);
      if (copy !== undefined) {
        tally.count(copy);
        job.units.set(file, countOnly(copy.unit, evidence.baseline.work));
      }
    };

    const results = Array.map(patchedSources, (patched) => {
      if (patched.applied === undefined) {
        return resultOf(patched, "does-not-apply");
      }
      const unit = owners.at(patched.mutant.source, patched.applied.position);
      if (unit.owners.size === 0) {
        return resultOf(patched, "uncovered", unit.name);
      }
      const files = Array.sort(
        Array.filter([...unit.owners], (file) => testFiles.has(file)),
        Order.String,
      );
      const result = resultOf(patched, "", unit.name);
      jobs.push({ result, unit, patched, files, units: new Map() });
      return result;
    });

    const steps = Array.flatMap(jobs, (job) =>
      Array.map(job.files, (file) => ({ job, file })),
    ).values();
    const runNext = async (): Promise<void> => {
      for (const { job, file } of steps) {
        await runFile(job, file, false);
      }
    };
    await Promise.all(globalThis.Array.from({ length: client.workers }, runNext));
    for (const job of jobs) {
      judge(job, evidence);
    }
    for (const job of Array.filter(jobs, ({ result }) => isUndecided(result))) {
      for (const file of job.files) {
        await runFile(job, file, true);
      }
      judge(job, evidence);
    }
    return results;
  },
);
