import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { declarationsIn, nameMutants } from "@tanstack/oracles/oracle-gaps/analysis.mjs";
import type { GapOptions } from "@tanstack/oracles/oracle-gaps/args.mjs";
import { loadAuthored } from "@tanstack/oracles/oracle-gaps/authored.mjs";
import type { AuthoredMutant } from "@tanstack/oracles/oracle-gaps/authored.mjs";
import type { Pass } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import { relativeWithin } from "@tanstack/oracles/oracle-gaps/paths.mjs";
import { firstPassFiles, firstPassOwners } from "@tanstack/oracles/oracle-gaps/plan.mjs";
import { authoredKey, gapsOf, keyAndSelect } from "@tanstack/oracles/oracle-gaps/report.mjs";
import type { BaselineFile, JudgedMutant } from "@tanstack/oracles/oracle-gaps/report.mjs";
import type { Mutant } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
import {
  baselineLines,
  blockedLines,
  escapeControls,
  gapLine,
  progressLine,
  streamLine,
  verdictLine,
} from "@tanstack/oracles/oracle-gaps/stream.mjs";
import { typescript } from "./syntax-nodes.ts";
import { judgeAuthoredMutants } from "./authored.ts";
import type { Evidence, UnmutatedRuns } from "./evidence.ts";
import { readEvidence } from "./evidence.ts";
import { HandOver } from "./hand-over.ts";
import type { InstrumentedPackage } from "./instrumenting.ts";
import { instrumentPackage } from "./instrumenting.ts";
import { createJudge } from "./judging.ts";
import type { Owners } from "./ownership.ts";
import { findOwners, namesFunctions } from "./ownership.ts";
import type { Pool } from "./pool.ts";
import { startPool } from "./pool.ts";
import type { Queue } from "./queue.ts";
import { createQueue } from "./queue.ts";
import { writeReport } from "./report.ts";
import type { Stream } from "./stream.ts";
import { createStream, logNote } from "./stream.ts";
import { createTally } from "./tally.ts";
import { testFilesOf } from "./test-files.ts";
import { startTypecheck } from "./typecheck.ts";
import { runTwice } from "./unmutated.ts";

type CheckOutput = { readonly stdout: string; readonly stderr: string };

const LISTED_NAMES = 10;
const PROGRESS_EVERY = 25;

const selectAuthored = (
  authored: ReadonlyArray<AuthoredMutant>,
  only: ReadonlySet<string> | undefined,
): ReadonlyArray<AuthoredMutant> =>
  authored.filter(
    ({ id, source }) =>
      only === undefined || only.has(`authored:${id}`) || only.has(authoredKey(source, id)),
  );

const unknownNames = (
  only: ReadonlySet<string>,
  mutants: ReadonlyArray<Mutant>,
  authored: ReadonlyArray<AuthoredMutant>,
): ReadonlyArray<string> => {
  const known = new Set<string | undefined>([
    ...mutants.flatMap(({ id, key }) => [id, key]),
    ...authored.flatMap(({ id, source }) => [`authored:${id}`, authoredKey(source, id)]),
  ]);
  return [...only].filter((name) => !known.has(name));
};

const unknownLine = (names: ReadonlyArray<string>): string => {
  const listed = names.slice(0, LISTED_NAMES).map(escapeControls).join(", ");
  const others = names.length - LISTED_NAMES;
  const more = others > 0 ? `, and ${others} more` : "";
  return streamLine(
    "note",
    `${names.length} of the selected names are no mutant of this run, so it does not judge them: ${listed}${more}`,
  );
};

const secondsOf = ({ units }: Pass): string =>
  units.reduce((sum, { seconds }) => sum + seconds, 0).toFixed(1);

const unmutatedLine = ({ first, second, baseline }: Evidence): string => {
  const tests = [...first.rows.values()].filter(({ background }) => background !== true).length;
  return streamLine(
    "progress",
    `unmutated: ${tests} tests in ${secondsOf(first)}s and ${secondsOf(second)}s; nondeterministic: ${baseline.nondeterministic.size}`,
  );
};

const byNumber = (a: JudgedMutant, b: JudgedMutant): number =>
  (a.number ?? 0) - (b.number ?? 0) || a.source.localeCompare(b.source);

const work = async (pool: Pool, queue: Queue): Promise<void> => {
  await Promise.all(
    pool.slots.map(async (slot) => {
      for (let task = await queue.next(); task !== undefined; task = await queue.next()) {
        await task.run(slot);
      }
    }),
  );
};

const chooseFirstFiles = (
  options: GapOptions,
  testFiles: ReadonlyArray<string>,
  oracleFiles: ReadonlySet<string>,
  sources: ReadonlyArray<string>,
  owners: Owners,
  queued: ReadonlyArray<Mutant>,
  { patched }: InstrumentedPackage,
): ReadonlyArray<string> => {
  const ownersAt = (source: string, position: number): ReadonlyArray<string> => [
    ...owners.at(source, position).owners,
  ];
  const files = firstPassFiles({
    testFiles,
    oracleFiles,
    owners: firstPassOwners({
      oracleFiles,
      sourced: options.sources !== undefined,
      only: options.only !== undefined,
      sourceOwners: owners.ofSources(sources),
      mutantOwners: new Set([
        ...queued.flatMap(({ source, position }) => ownersAt(source, position)),
        ...patched.flatMap(({ mutant, applied }) =>
          applied === undefined ? [] : ownersAt(mutant.source, applied.position),
        ),
      ]),
    }),
    ordinary: options.ordinary,
  });
  if (files.some((file) => !oracleFiles.has(file))) {
    throw new HandOver("the engine does not judge ordinary test files");
  }
  return files;
};

const describeBaseline = (
  file: string,
  { first, broken }: Evidence,
  owners: Owners,
  relative: (file: string) => string,
): BaselineFile => {
  const tests = first.units.find((unit) => unit.file === file)?.tests ?? [];
  const failing = broken.has(file) ? [] : (first.failing.get(file) ?? []);
  const laws = failing.map((key) => {
    const test = tests.find((each) => each.key === key);
    return [relative(file), ...(test?.names ?? [test?.fullName ?? ""])].join(" > ");
  });
  return {
    file: relative(file),
    ordinary: false,
    replays: owners.ownsFunction(file),
    failure: first.failed.get(file),
    laws: first.failed.has(file) ? laws : undefined,
    tests,
  };
};

const logBaseline = (
  stream: Stream,
  baseline: ReadonlyArray<BaselineFile>,
  evidence: Evidence,
  config: string | undefined,
): void => {
  stream.logBaseline([
    ...baselineLines(baseline, config),
    verdictLine(baseline),
    ...blockedLines(baseline),
    unmutatedLine(evidence),
  ]);
};

export const checkPackage = async (options: GapOptions, workers: number): Promise<CheckOutput> => {
  const { pkg, out, config, only } = options;
  const authored = options.mutants === undefined ? [] : loadAuthored(options.mutants);
  const typecheck = startTypecheck(pkg, options.tsconfig);
  const pool = startPool(workers);
  const relative = (file: string): string => relativeWithin(pkg, file) ?? file;

  mkdirSync(out, { recursive: true });
  rmSync(join(out, "error.log"), { force: true });
  const stream = createStream();
  stream.log(logNote(out));
  stream.log(streamLine("config", config ?? "none, Vitest's default discovery"));

  const testFiles = testFilesOf(pkg, config);
  const { sources, declarations } = declarationsIn(typescript, pkg, options.sources, testFiles);
  const oracleFiles = new Set(declarations.keys());
  const finding = findOwners(
    pkg,
    sources,
    authored.map(({ source }) => source),
    declarations,
  );
  finding.catch(() => undefined);
  const instrumented = instrumentPackage(pkg, sources, selectAuthored(authored, only));
  const { mutants, code } = instrumented;
  const typechecked = typecheck.report([...oracleFiles]);
  typechecked.catch(() => undefined);
  pool.setUp({
    kind: "setup",
    seedVariable: `${options.envPrefix}_SEED`,
    seed: options.seed,
    probes: instrumented.probes,
  });

  const queue = createQueue();
  const failure = Promise.withResolvers<never>();
  failure.promise.catch(() => undefined);
  const working = work(pool, queue);
  working.catch(failure.reject);

  const start = (files: Iterable<string>): ReadonlyMap<string, Promise<UnmutatedRuns>> =>
    new Map(
      Array.from(files, (file) => {
        const runs = runTwice(file, code, pool, queue);
        runs.catch(() => undefined);
        return [file, runs];
      }),
    );
  const early = namesFunctions(declarations) ? start(oracleFiles) : undefined;

  const owners = await finding;
  nameMutants(pkg, sources, declarations, mutants, owners);
  const queued = keyAndSelect(mutants, { only, sample: options.sample, sources });
  const unknown = only === undefined ? [] : unknownNames(only, mutants, authored);
  if (unknown.length > 0) {
    stream.log(unknownLine(unknown));
  }
  const files = chooseFirstFiles(
    options,
    testFiles,
    oracleFiles,
    sources,
    owners,
    queued,
    instrumented,
  );
  const running = early ?? start(files);

  const began = performance.now();
  const finished = new Map<string, UnmutatedRuns>();
  let evidence = readEvidence(finished, oracleFiles, options);
  const tally = createTally();
  const results: Array<JudgedMutant> = [];
  let gaps = 0;
  const judge = createJudge({
    pool,
    queue,
    tally,
    owners,
    oracleFiles,
    evidence: () => evidence,
    relative,
    onError: failure.reject,
    onResult: (result) => {
      results.push(result);
      if (gapsOf([result]).length > 0) {
        gaps += 1;
        stream.logAfterBaseline(gapLine(result));
      }
      if (results.length % PROGRESS_EVERY === 0) {
        stream.logAfterBaseline(
          progressLine({ judged: results.length, total: queued.length, gaps }),
        );
      }
    },
  });

  let unplanned = queued;
  const planReady = (): void => {
    evidence = readEvidence(finished, oracleFiles, options);
    const waitsFor = new Set(files.filter((file) => !finished.has(file)));
    unplanned = unplanned.filter((mutant) => {
      const isWaiting = [...owners.at(mutant.source, mutant.position).owners].some((file) =>
        waitsFor.has(file),
      );
      if (!isWaiting) {
        judge(mutant);
      }
      return isWaiting;
    });
  };

  const unmutated = Promise.all(
    files.map(async (file) => {
      const runs = await running.get(file);
      if (runs !== undefined) {
        finished.set(file, runs);
        if (finished.size < files.length && queue.hasIdleWorker()) {
          planReady();
        }
      }
    }),
  );
  await Promise.race([unmutated, failure.promise]);
  evidence = readEvidence(finished, oracleFiles, options);
  const byHand = judgeAuthoredMutants(instrumented.patched, {
    pool,
    queue,
    tally,
    owners,
    testFiles: new Set(testFiles),
    code,
    evidence,
  });
  planReady();
  queue.finish();

  const runs = files.flatMap((file) => finished.get(file) ?? []);
  tally.countUnmutated(runs, files.length + evidence.judging.length);
  const baseline = files.map((file) => describeBaseline(file, evidence, owners, relative));
  logBaseline(stream, baseline, evidence, config);
  await Promise.race([working, failure.promise]);
  results.sort(byNumber);
  results.push(...byHand);
  for (const result of gapsOf(byHand)) {
    stream.log(gapLine(result));
  }
  const mutantSeconds = (performance.now() - began) / 1000;
  const report = await typechecked;
  for (const line of report.notes) {
    stream.log(line);
  }
  const summary = writeReport(
    {
      options,
      sources,
      testFiles,
      oracleFiles,
      authoredCount: authored.length,
      relative,
      evidence,
      baseline,
      typecheck: report,
      tally,
      results,
      mutantSeconds,
    },
    stream,
  );
  return { stdout: `${logNote(out)}\n${summary}\n`, stderr: stream.text() };
};
