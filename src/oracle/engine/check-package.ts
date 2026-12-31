import { Array, Function, Option, Order, String } from "effect";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { declarationsIn, nameMutants } from "@tanstack/oracles/oracle-gaps/analysis.mjs";
import type { GapOptions } from "@tanstack/oracles/oracle-gaps/args.mjs";
import { loadAuthored } from "@tanstack/oracles/oracle-gaps/authored.mjs";
import { relativeWithin } from "@tanstack/oracles/oracle-gaps/paths.mjs";
import { firstPassFiles, firstPassOwners } from "@tanstack/oracles/oracle-gaps/plan.mjs";
import { gapsOf, keyAndSelect } from "@tanstack/oracles/oracle-gaps/report.mjs";
import type { JudgedMutant } from "@tanstack/oracles/oracle-gaps/report.mjs";
import type { Mutant } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
import { gapLine, progressLine, streamLine } from "@tanstack/oracles/oracle-gaps/stream.mjs";
import { typescript } from "./syntax-nodes.ts";
import { judgeAuthoredMutants } from "./authored.ts";
import {
  baselineLog,
  describeBaseline,
  describeSeedFailure,
  describeUnread,
  failedSeed,
  seedLines,
  slowestTestsOf,
} from "./baseline-report.ts";
import { extraSeedsIn } from "./baseline-seeds.ts";
import type { PackageCheck } from "./checks.ts";
import type { Evidence } from "./evidence.ts";
import { readEvidence } from "./evidence.ts";
import type { FreeRiders } from "./free-riders.ts";
import { creditKey, findFreeRiders, freeRiderLine } from "./free-riders.ts";
import type { InstrumentedPackage } from "./instrumenting.ts";
import { instrumentPackage } from "./instrumenting.ts";
import { createJudge } from "./judging.ts";
import { FILE_RESULTS } from "./kept-file-schema.ts";
import { fileResultsText, keptBaseline, planReuse } from "./kept-files.ts";
import { selectAuthored, unknownLine, unknownNames } from "./named-mutants.ts";
import { bundleAll, whyUnread } from "./open-bundles.ts";
import type { Owners } from "./ownership.ts";
import { ownersIn, ownersOfFiles, wholeFileOwners } from "./ownership.ts";
import { namesFunctions, ownersRequest } from "./owners-request.ts";
import type { PackageClient } from "./package-client.ts";
import type { PackageTimings } from "./package-messages.ts";
import { createPhases } from "./phases.ts";
import { writeReport } from "./report.ts";
import type { SeedRun } from "./seed-runs.ts";
import { hasFailed, runOnSeeds } from "./seed-runs.ts";
import { createStream, logNote } from "./stream.ts";
import { createTally } from "./tally.ts";
import { createTrials } from "./trials.ts";
import { findMistyped, isUnnoticedSchemaMistake, withTypeErrors } from "./type-rejections.ts";
import { planTypecheck } from "./typecheck.ts";
import type { OracleFile } from "./unmutated.ts";
import { openOracleFile } from "./unmutated.ts";

export type CheckOutput = {
  readonly stdout: string;
  readonly stderr: string;
  readonly isRepeatable: boolean;
  readonly timings: PackageTimings;
};

const PROGRESS_EVERY = 25;

const againLine = (undecided: number): string =>
  streamLine(
    "progress",
    `undecided: ${undecided} mutants ended by a clock or only by tests that vary; judging each once more with nothing else running`,
  );

const byNumber = (a: JudgedMutant, b: JudgedMutant): number =>
  (a.number ?? 0) - (b.number ?? 0) || String.localeCompare(b.source)(a.source);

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
  return firstPassFiles({
    testFiles,
    oracleFiles,
    owners: firstPassOwners({
      oracleFiles,
      sourced: options.sources !== undefined,
      only: options.only !== undefined,
      sourceOwners: owners.ofSources(sources),
      mutantOwners: new Set([
        ...Array.flatMap(queued, ({ source, position }) => ownersAt(source, position)),
        ...Array.flatMap(patched, ({ mutant, applied }) =>
          applied === undefined ? [] : ownersAt(mutant.source, applied.position),
        ),
      ]),
    }),
    ordinary: false,
  });
};

export const checkPackage: {
  (arg1: PackageCheck, client: PackageClient): (options: GapOptions) => Promise<CheckOutput>;
  (options: GapOptions, arg1: PackageCheck, client: PackageClient): Promise<CheckOutput>;
} = Function.dual(
  3,
  async (
    options: GapOptions,
    {
      root,
      args,
      oracleFiles: listed,
      laws,
      kept: keptFiles,
      isExhaustive,
      isSubset,
      allowsSqlite,
    }: PackageCheck,
    client: PackageClient,
  ): Promise<CheckOutput> => {
    const phases = createPhases();
    const planned = phases.enter("planning");
    const { pkg, out, only } = options;
    const extraSeeds = extraSeedsIn(args);
    const seedVariable = `${options.envPrefix}_SEED`;
    const authored = options.mutants === undefined ? [] : loadAuthored(options.mutants);
    const relative = (file: string): string => relativeWithin(pkg, file) ?? file;

    mkdirSync(out, { recursive: true });
    rmSync(join(out, "error.log"), { force: true });
    rmSync(join(out, FILE_RESULTS), { force: true });
    const stream = createStream();
    stream.log(logNote(out));

    const testFiles = Array.sort(
      Array.map(listed, (file) => join(pkg, file)),
      Order.String,
    );
    const { sources, declarations } = declarationsIn(typescript, pkg, options.sources, testFiles);
    const oracleFiles = new Set(declarations.keys());
    const authoredSources = Array.map(authored, ({ source }) => source);
    const asked = ownersRequest(pkg, sources, authoredSources, declarations);
    const needsProgram = namesFunctions(declarations);
    client.findOwners(needsProgram ? asked : undefined);
    const askedOwners = needsProgram ? phases.during("owners", client.owners) : undefined;
    const typecheck = planTypecheck(pkg, [...oracleFiles], options.tsconfig);
    client.findTypes(typecheck.projects);
    const askedTypes = phases.during("typecheck", client.types);
    const instrumented = instrumentPackage(pkg, sources, selectAuthored({ authored, only }));
    const { mutants, code } = instrumented;
    client.setUp({
      directory: pkg,
      seedVariable,
      seed: options.seed,
      probes: instrumented.probes,
      allowsSqlite,
    });
    planned();

    const failure = Promise.withResolvers<never>();
    failure.promise.catch(() => undefined);
    const orFailure = <Value>(value: Promise<Value>): Promise<Value> =>
      Promise.race([value, failure.promise]);
    const tally = createTally();
    const files = new Map<string, OracleFile>();
    const typed = { root, directory: pkg, tsconfig: options.tsconfig };
    const wellTyped = new Set<number | undefined>();
    const checkTypes = async (some: ReadonlyArray<Mutant>): Promise<ReadonlySet<Mutant>> => {
      const mistyped = await phases.during("schemaMistakes", findMistyped(typed, some));
      for (const mutant of Array.filter(some, (each) => !mistyped.has(each))) {
        wellTyped.add(mutant.number);
      }
      return mistyped;
    };
    const trials = createTrials({
      client,
      tally,
      mutants,
      findMistyped: checkTypes,
      onError: failure.reject,
    });

    const open = async (names: ReadonlyArray<string>): Promise<void> => {
      const bundling = phases.during(
        "bundling",
        bundleAll({ files: names, pkg, code, onLoaded: client.loaded }),
      );
      for (const bundle of await bundling) {
        client.provide(bundle);
        const file: OracleFile = openOracleFile({
          client,
          bundle,
          mutants: mutants.length,
          hangLimit: options.hangLimit,
          onCases: () => {
            trials.readFile(file);
          },
        });
        files.set(bundle.file, file);
        trials.open(file);
      }
    };
    const seedRuns = new Map<string, ReadonlyArray<SeedRun>>();
    const runAll = async (): Promise<void> => {
      await Promise.all(
        Array.map([...files.values()], async (file) => {
          await file.start();
          seedRuns.set(file.file, await runOnSeeds({ client, file, seeds: extraSeeds }));
        }),
      );
    };
    const start = (): Promise<void> => {
      const running = phases.during("baselines", runAll());
      running.catch(failure.reject);
      return running;
    };

    let running: Promise<void> | undefined;
    let endMutants: (() => void) | undefined;
    const isWhole = only === undefined && options.sample === undefined && !isSubset;
    const kept = new Map(
      isWhole ? Array.map(keptFiles, (each) => [join(pkg, each.file), each]) : [],
    );
    if (needsProgram && isWhole && kept.size === 0) {
      await open([...oracleFiles]);
      running = start();
      if (!isExhaustive) {
        const certain = wholeFileOwners(asked);
        endMutants = phases.enter("mutants");
        trials.search(mutants, ({ source, position }) => certain.at(source, position).owners);
      }
    }

    const unread = Promise.all(
      Array.map(
        Array.filter(testFiles, (file) => !oracleFiles.has(file)),
        async (file) =>
          describeUnread({ file: relative(file), failure: await whyUnread({ file, code }) }),
      ),
    );
    unread.catch(failure.reject);

    const owners =
      askedOwners === undefined ? ownersOfFiles(asked) : ownersIn(await orFailure(askedOwners));
    nameMutants(pkg, sources, declarations, mutants, owners);
    const selected = keyAndSelect(mutants, { only, sample: options.sample, sources });
    const reuse = await orFailure(
      planReuse({ kept, mutants: selected, owners, findMistyped: checkTypes }),
    );
    const queued = Array.filter(selected, (mutant) => !reuse.mutants.has(mutant));
    const unknown = unknownNames({ only, mutants, authored });
    if (unknown.length > 0) {
      stream.log(unknownLine(unknown));
    }
    const ownerFiles = chooseFirstFiles(
      options,
      testFiles,
      oracleFiles,
      sources,
      owners,
      selected,
      instrumented,
    );
    const firstFiles = Array.filter(ownerFiles, reuse.opens);
    if (running === undefined) {
      await open(firstFiles);
      running = start();
    }
    if (!isExhaustive) {
      trials.search(queued, ({ source, position }) => owners.at(source, position).owners);
    }
    trials.knowOwners();
    endMutants ??= phases.enter("mutants");
    await orFailure(running);

    const evidenceNow = (): Evidence =>
      readEvidence(
        new Map(
          Array.map(
            Array.flatMap(firstFiles, (name) => {
              const file = files.get(name);
              return file === undefined ? [] : [file];
            }),
            (file) => [file.file, file.runs()],
          ),
        ),
        oracleFiles,
        options,
      );
    let evidence = evidenceNow();
    const runs = Array.filter([...files.values()], ({ file }) => firstFiles.includes(file));
    const onSeeds = Array.flatMap(firstFiles, (file) => seedRuns.get(file) ?? []);
    tally.countUnmutated(
      Array.flatMap(runs, (file) => file.runs()),
      firstFiles.length + evidence.judging.length,
    );
    tally.countUnmutated(
      Array.map(onSeeds, ({ copy }) => copy),
      onSeeds.length,
    );
    const baseline = [
      ...Array.map(ownerFiles, (file) => {
        const unchanged = reuse.opens(file) ? undefined : kept.get(file);
        const failing = Option.getOrUndefined(Array.findFirst(seedRuns.get(file) ?? [], hasFailed));
        if (failing !== undefined) {
          return describeSeedFailure({ file, owners, relative, seedVariable, run: failing });
        }
        return unchanged === undefined
          ? describeBaseline({ file, evidence, owners, relative })
          : keptBaseline(unchanged);
      }),
      ...(await unread),
    ];
    const failedSeeds = Array.map(Array.filter(onSeeds, hasFailed), ({ seed, copy }) =>
      failedSeed({ file: relative(copy.unit.file), seed, seedVariable }),
    );
    for (const line of [
      ...baselineLog({ baseline, evidence }),
      ...seedLines({ seeds: extraSeeds, runs: onSeeds, failed: failedSeeds }),
    ]) {
      stream.log(line);
    }
    const wasDeterministic = evidence.baseline.nondeterministic.size === 0;
    const report = async (
      results: ReadonlyArray<JudgedMutant>,
      freeRiders: FreeRiders["found"],
    ): Promise<string> => {
      const types = await orFailure(askedTypes);
      if (types.kind === "failed") {
        throw new Error(types.error);
      }
      endMutants?.();
      const typecheckReport = typecheck.reportWith(types.errors);
      for (const line of typecheckReport.notes) {
        stream.log(line);
      }
      return writeReport(
        {
          options,
          sources,
          testFiles,
          oracleFiles,
          authoredCount: authored.length,
          relative,
          evidence,
          baseline,
          extraSeeds,
          failedSeeds,
          typecheck: typecheckReport,
          tally,
          results,
          freeRiders,
          reusedFiles: Array.map(
            Array.filter(ownerFiles, (file) => !reuse.opens(file)),
            relative,
          ),
          mutantSeconds: phases.seconds().mutants,
        },
        stream,
      );
    };
    const outputOf = (summary: string, isRepeatable: boolean): CheckOutput => ({
      stdout: `${logNote(out)}\n${summary}\n`,
      stderr: stream.text(),
      isRepeatable,
      timings: { phases: phases.seconds(), slowestTests: slowestTestsOf({ evidence, relative }) },
    });
    if (failedSeeds.length > 0) {
      return outputOf(await report([], []), false);
    }

    const results: Array<JudgedMutant> = [];
    const killedIn = new Map<number | undefined, string | undefined>();
    const credited = new Set<string>();
    let gaps = 0;
    const { judge, undecided, judgeUndecided, settleWork } = createJudge({
      client,
      tally,
      owners,
      files,
      oracleFiles,
      evidence: () => evidence,
      readAgain: () => {
        evidence = evidenceNow();
      },
      relative,
      isExhaustive,
      onResult: (result, killer) => {
        results.push(result);
        killedIn.set(result.number, killer);
        if (result.outcome === "killed" && killer !== undefined) {
          for (const test of result.by ?? []) {
            credited.add(creditKey(`${killer} > ${test}`, result.source));
          }
        }
        if (gapsOf([result]).length > 0 && !isUnnoticedSchemaMistake(result)) {
          gaps += 1;
          stream.log(gapLine(result));
        }
        if (results.length % PROGRESS_EVERY === 0) {
          stream.log(progressLine({ judged: results.length, total: queued.length, gaps }));
        }
      },
    });

    const judging: Array<Promise<void>> = [];
    const unjudged = new Set(queued);
    const startJudging = (mutant: Mutant): void => {
      if (unjudged.delete(mutant)) {
        const judged = judge(mutant, trials.endingOf(mutant));
        judged.catch(failure.reject);
        judging.push(judged);
      }
    };
    trials.follow(startJudging);
    for (const mutant of queued) {
      if (!trials.isOpen(mutant)) {
        startJudging(mutant);
      }
    }
    const byHand = judgeAuthoredMutants(instrumented.patched, {
      client,
      tally,
      owners,
      testFiles: new Set(testFiles),
      code,
      evidence,
    });
    byHand.catch(failure.reject);
    await orFailure(trials.finished);
    await orFailure(Promise.all(judging));
    const patched = await orFailure(byHand);
    if (undecided() > 0) {
      stream.log(againLine(undecided()));
      await orFailure(judgeUndecided());
    }
    for (const { result, killedIn: killer } of reuse.judged(evidence.baseline, oracleFiles)) {
      results.push(result);
      killedIn.set(result.number, killer);
    }
    results.sort(byNumber);
    const judged = await orFailure(
      phases.during("schemaMistakes", withTypeErrors(typed, results, wellTyped)),
    );
    for (const result of gapsOf([...Array.filter(judged, isUnnoticedSchemaMistake), ...patched])) {
      stream.log(gapLine(result));
    }
    const freeRiders: FreeRiders =
      isWhole && evidence.first.failed.size === 0
        ? await orFailure(
            findFreeRiders({
              client,
              owners,
              files,
              oracleFiles,
              evidence: () => evidence,
              relative,
              settleWork,
              laws,
              mutants,
              results: judged,
              credited,
              findMistyped: (some) => phases.during("schemaMistakes", findMistyped(typed, some)),
              log: stream.log,
            }),
          )
        : { found: [], unproven: new Set(Array.map(firstFiles, relative)) };
    for (const freeRider of freeRiders.found) {
      stream.log(freeRiderLine(freeRider));
    }
    const summary = await report([...judged, ...patched], freeRiders.found);
    const isRepeatable = wasDeterministic && evidence.baseline.nondeterministic.size === 0;
    if (isWhole && isRepeatable && !isExhaustive) {
      const described = new Map(Array.map(baseline, (each) => [join(pkg, each.file), each]));
      writeFileSync(
        join(out, FILE_RESULTS),
        fileResultsText({
          kept,
          mutants,
          owners,
          baseline: new Map(
            Array.flatMap(firstFiles, (file) => {
              const passed = described.get(file);
              return passed === undefined ||
                passed.failure !== undefined ||
                freeRiders.unproven.has(relative(file))
                ? []
                : [[file, passed]];
            }),
          ),
          judged: Array.map(judged, (result) => ({
            result,
            killedIn: killedIn.get(result.number),
          })),
        }),
      );
    }
    return outputOf(summary, isRepeatable);
  },
);
