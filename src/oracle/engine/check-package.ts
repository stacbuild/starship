import { Array, Function, Option, Order, String } from "effect";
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
import { bundleFile, bundleFiles, failingBundle } from "./bundling.ts";
import type { PackageCheck } from "./checks.ts";
import { buildProblemOf } from "./error-text.ts";
import type { Evidence } from "./evidence.ts";
import { readEvidence } from "./evidence.ts";
import type { InstrumentedPackage } from "./instrumenting.ts";
import { instrumentPackage } from "./instrumenting.ts";
import { createJudge } from "./judging.ts";
import type { Bundle } from "./messages.ts";
import type { Owners } from "./ownership.ts";
import { ownersIn, ownersOfFiles, wholeFileOwners } from "./ownership.ts";
import { namesFunctions, ownersRequest } from "./owners-request.ts";
import type { PackageClient } from "./package-client.ts";
import type { PackageTimings } from "./package-messages.ts";
import { createPhases } from "./phases.ts";
import { isRefusal } from "./refusals.ts";
import { writeReport } from "./report.ts";
import type { Stream } from "./stream.ts";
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

const LISTED_NAMES = 10;
const UNREAD =
  "it has no oracleProperty call with an owns list that the engine can read, so none of its laws judges a mutant";
const PROGRESS_EVERY = 25;
const SLOWEST_TESTS = 10;

const selectAuthored = (
  authored: ReadonlyArray<AuthoredMutant>,
  only: ReadonlySet<string> | undefined,
): ReadonlyArray<AuthoredMutant> =>
  Array.filter(
    authored,
    ({ id, source }) =>
      only === undefined || only.has(`authored:${id}`) || only.has(authoredKey(source, id)),
  );

const unknownNames = (
  only: ReadonlySet<string>,
  mutants: ReadonlyArray<Mutant>,
  authored: ReadonlyArray<AuthoredMutant>,
): ReadonlyArray<string> => {
  const known = new Set<string | undefined>([
    ...Array.flatMap(mutants, ({ id, key }) => [id, key]),
    ...Array.flatMap(authored, ({ id, source }) => [`authored:${id}`, authoredKey(source, id)]),
  ]);
  return Array.filter([...only], (name) => !known.has(name));
};

const unknownLine = (names: ReadonlyArray<string>): string => {
  const listed = Array.join(Array.map(names.slice(0, LISTED_NAMES), escapeControls), ", ");
  const others = names.length - LISTED_NAMES;
  const more = others > 0 ? `, and ${others} more` : "";
  return streamLine(
    "note",
    `${names.length} of the selected names are no mutant of this run, so it does not judge them: ${listed}${more}`,
  );
};

const secondsOf = ({ units }: Pass): string =>
  Array.reduce(units, 0, (sum, { seconds }) => sum + seconds).toFixed(1);

const unmutatedLine = ({ first, second, baseline }: Evidence): string => {
  const tests = Array.filter(
    [...first.rows.values()],
    ({ background }) => background !== true,
  ).length;
  return streamLine(
    "progress",
    `unmutated: ${tests} tests in ${secondsOf(first)}s and ${secondsOf(second)}s; nondeterministic: ${baseline.nondeterministic.size}`,
  );
};

const againLine = (undecided: number): string =>
  streamLine(
    "progress",
    `undecided: ${undecided} mutants ended by a clock or only by tests that vary; judging each once more with nothing else running`,
  );

const byNumber = (a: JudgedMutant, b: JudgedMutant): number =>
  (a.number ?? 0) - (b.number ?? 0) || String.localeCompare(b.source)(a.source);

const unlessRefused = async <Value>(
  building: Promise<Value>,
  otherwise: (problem: string) => Value | Promise<Value>,
): Promise<Value> => {
  try {
    return await building;
  } catch (error) {
    if (isRefusal(error)) {
      throw error;
    }
    return otherwise(buildProblemOf(error).message);
  }
};

const bundleOrFail = (
  file: string,
  code: ReadonlyMap<string, string>,
  onLoaded: PackageClient["loaded"],
): Promise<Bundle> =>
  unlessRefused(bundleFile({ file, replaced: code, onLoaded }), (problem) =>
    failingBundle(file, problem),
  );

const bundleAll = (
  files: ReadonlyArray<string>,
  pkg: string,
  code: ReadonlyMap<string, string>,
  onLoaded: PackageClient["loaded"],
): Promise<ReadonlyArray<Bundle>> =>
  unlessRefused(bundleFiles(files, pkg, code, onLoaded), () =>
    Promise.all(Array.map(files, (file) => bundleOrFail(file, code, onLoaded))),
  );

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

const describeBaseline = (
  file: string,
  { first, broken }: Evidence,
  owners: Owners,
  relative: (file: string) => string,
): BaselineFile => {
  const tests =
    Option.getOrUndefined(Array.findFirst(first.units, (unit) => unit.file === file))?.tests ?? [];
  const failing = broken.has(file) ? [] : (first.failing.get(file) ?? []);
  const laws = Array.map(failing, (key) => {
    const test = Option.getOrUndefined(Array.findFirst(tests, (each) => each.key === key));
    return Array.join([relative(file), ...(test?.names ?? [test?.fullName ?? ""])], " > ");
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

const whyUnread = (file: string, code: ReadonlyMap<string, string>): Promise<string> =>
  unlessRefused(
    bundleFile({ file, replaced: code }).then(() => UNREAD),
    (problem) => problem,
  );

const slowestTestsOf = (
  { judging, ofFile }: Evidence,
  relative: (file: string) => string,
): PackageTimings["slowestTests"] =>
  Array.sort(
    Array.flatMap(judging, (file) =>
      Array.map(ofFile(file).tests, ({ key, ms }) => ({
        file: relative(file),
        test: String.slice(file.length + " > ".length)(key),
        seconds: ms / 1000,
      })),
    ),
    Order.make<PackageTimings["slowestTests"][number]>((a, b) => {
      const diff = b.seconds - a.seconds;
      return diff < 0 ? -1 : diff > 0 ? 1 : 0;
    }),
  ).slice(0, SLOWEST_TESTS);

const describeUnread = (file: string, failure: string): BaselineFile => ({
  file,
  ordinary: true,
  replays: false,
  failure,
  laws: undefined,
  tests: [],
});

const logBaseline = (
  stream: Stream,
  baseline: ReadonlyArray<BaselineFile>,
  evidence: Evidence,
): void => {
  for (const line of [
    ...baselineLines(baseline),
    verdictLine(baseline),
    ...blockedLines(baseline),
    unmutatedLine(evidence),
  ]) {
    stream.log(line);
  }
};

export const checkPackage: {
  (arg1: PackageCheck, client: PackageClient): (options: GapOptions) => Promise<CheckOutput>;
  (options: GapOptions, arg1: PackageCheck, client: PackageClient): Promise<CheckOutput>;
} = Function.dual(
  3,
  async (
    options: GapOptions,
    { root, oracleFiles: listed, isExhaustive, isSubset, allowsSqlite }: PackageCheck,
    client: PackageClient,
  ): Promise<CheckOutput> => {
    const phases = createPhases();
    const planned = phases.enter("planning");
    const { pkg, out, only } = options;
    const authored = options.mutants === undefined ? [] : loadAuthored(options.mutants);
    const relative = (file: string): string => relativeWithin(pkg, file) ?? file;

    mkdirSync(out, { recursive: true });
    rmSync(join(out, "error.log"), { force: true });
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
    const instrumented = instrumentPackage(pkg, sources, selectAuthored(authored, only));
    const { mutants, code } = instrumented;
    client.setUp({
      directory: pkg,
      seedVariable: `${options.envPrefix}_SEED`,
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
    const trials = createTrials({
      client,
      tally,
      mutants,
      findMistyped: async (some) => {
        const mistyped = await phases.during("schemaMistakes", findMistyped(typed, some));
        for (const mutant of Array.filter(some, (each) => !mistyped.has(each))) {
          wellTyped.add(mutant.number);
        }
        return mistyped;
      },
      onError: failure.reject,
    });

    const open = async (names: ReadonlyArray<string>): Promise<void> => {
      const bundling = phases.during("bundling", bundleAll(names, pkg, code, client.loaded));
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
    const runAll = async (): Promise<void> => {
      await Promise.all(Array.map([...files.values()], (file) => file.start()));
    };
    const start = (): Promise<void> => {
      const running = phases.during("baselines", runAll());
      running.catch(failure.reject);
      return running;
    };

    let running: Promise<void> | undefined;
    let endMutants: (() => void) | undefined;
    const isWhole = only === undefined && options.sample === undefined && !isSubset;
    if (needsProgram && isWhole) {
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
        async (file) => describeUnread(relative(file), await whyUnread(file, code)),
      ),
    );
    unread.catch(failure.reject);

    const owners =
      askedOwners === undefined ? ownersOfFiles(asked) : ownersIn(await orFailure(askedOwners));
    nameMutants(pkg, sources, declarations, mutants, owners);
    const queued = keyAndSelect(mutants, { only, sample: options.sample, sources });
    const unknown = only === undefined ? [] : unknownNames(only, mutants, authored);
    if (unknown.length > 0) {
      stream.log(unknownLine(unknown));
    }
    const firstFiles = chooseFirstFiles(
      options,
      testFiles,
      oracleFiles,
      sources,
      owners,
      queued,
      instrumented,
    );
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
    tally.countUnmutated(
      Array.flatMap(runs, (file) => file.runs()),
      firstFiles.length + evidence.judging.length,
    );
    const baseline = [
      ...Array.map(firstFiles, (file) => describeBaseline(file, evidence, owners, relative)),
      ...(await unread),
    ];
    logBaseline(stream, baseline, evidence);
    const wasDeterministic = evidence.baseline.nondeterministic.size === 0;

    const results: Array<JudgedMutant> = [];
    let gaps = 0;
    const { judge, undecided, judgeUndecided } = createJudge({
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
      onResult: (result) => {
        results.push(result);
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
    const types = await orFailure(askedTypes);
    if (types.kind === "failed") {
      throw new Error(types.error);
    }
    if (undecided() > 0) {
      stream.log(againLine(undecided()));
      await orFailure(judgeUndecided());
    }
    results.sort(byNumber);
    const judged = await orFailure(
      phases.during("schemaMistakes", withTypeErrors(typed, results, wellTyped)),
    );
    for (const result of gapsOf([...Array.filter(judged, isUnnoticedSchemaMistake), ...patched])) {
      stream.log(gapLine(result));
    }
    endMutants();
    const mutantSeconds = phases.seconds().mutants;
    const typecheckReport = typecheck.reportWith(types.errors);
    for (const line of typecheckReport.notes) {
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
        typecheck: typecheckReport,
        tally,
        results: [...judged, ...patched],
        mutantSeconds,
      },
      stream,
    );
    return {
      stdout: `${logNote(out)}\n${summary}\n`,
      stderr: stream.text(),
      isRepeatable: wasDeterministic && evidence.baseline.nondeterministic.size === 0,
      timings: { phases: phases.seconds(), slowestTests: slowestTestsOf(evidence, relative) },
    };
  },
);
