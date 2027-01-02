import { Array, Function, Order, Record, Result, Schema, String } from "effect";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GapOptions } from "@tanstack/oracles/oracle-gaps/args.mjs";
import { renderReport, renderStdout } from "@tanstack/oracles/oracle-gaps/report.mjs";
import type { BaselineFile, JudgedMutant } from "@tanstack/oracles/oracle-gaps/report.mjs";
import { escapeControls, streamLine } from "@tanstack/oracles/oracle-gaps/stream.mjs";
import type { TypecheckReport } from "@tanstack/oracles/oracle-gaps/typecheck.mjs";
import type { FailedSeed } from "./baseline-report.ts";
import type { Evidence } from "./evidence.ts";
import type { FreeRider } from "./free-riders.ts";
import { freeRidersSection } from "./free-riders.ts";
import type { Stream } from "./stream.ts";
import type { Tally } from "./tally.ts";

type FinishedRun = {
  readonly options: GapOptions;
  readonly sources: ReadonlyArray<string>;
  readonly testFiles: ReadonlyArray<string>;
  readonly oracleFiles: ReadonlySet<string>;
  readonly authoredCount: number;
  readonly relative: (file: string) => string;
  readonly evidence: Evidence;
  readonly baseline: ReadonlyArray<BaselineFile>;
  readonly extraSeeds: ReadonlyArray<string>;
  readonly failedSeeds: ReadonlyArray<FailedSeed>;
  readonly typecheck: TypecheckReport;
  readonly tally: Tally;
  readonly results: ReadonlyArray<JudgedMutant>;
  readonly freeRiders: ReadonlyArray<FreeRider>;
  readonly reusedFiles: ReadonlyArray<string>;
  readonly mutantSeconds: number;
};

const RUN_ID_LENGTH = 12;
const UNDECIDING: ReadonlySet<string> = new Set([
  "auditReuse",
  "daemon",
  "gapsOf",
  "mutants",
  "noStore",
  "out",
  "pkg",
]);

const runId = ({ options, sources, testFiles, relative }: FinishedRun): string => {
  const hash = new Bun.CryptoHasher("sha1");
  const judged = Array.map(sources, (source) => join(options.pkg, source));
  for (const file of Array.sort([...judged, ...testFiles], Order.String)) {
    hash.update(`${relative(file)}\0${readFileSync(file, "utf8")}\0`);
  }
  const decisive = Array.filter(
    Record.toEntries({ ...options, only: [...(options.only ?? [])] }),
    ([name]) => !UNDECIDING.has(name),
  );
  hash.update(
    Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(["bun", ...decisive]),
    ),
  );
  return String.slice(0, RUN_ID_LENGTH)(hash.digest("hex"));
};

const inputsOf = (run: FinishedRun): string => {
  const { options, sources, testFiles, oracleFiles, authoredCount } = run;
  const isPartial = options.only !== undefined || options.sample !== undefined;
  return Array.join(
    [
      `${sources.length} source files`,
      `${oracleFiles.size} oracle files`,
      `${testFiles.length - oracleFiles.size} ordinary test files`,
      `${authoredCount} authored mutants`,
      `seed ${options.seed ?? "(none)"}`,
      `pool ${options.pool}${isPartial ? "; a partial run (--only, --sample, or --diff-base)" : ""}`,
    ],
    ", ",
  );
};

const countTests = ({ tests, ...file }: BaselineFile) => {
  const inState = (state: string): number =>
    Array.filter(tests, (test) => test.state === state).length;
  return {
    ...file,
    passed: inState("passed"),
    failed: inState("failed"),
    skipped: inState("skipped"),
  };
};

const resultsJson = (run: FinishedRun, id: string, inputs: string): string => {
  const { options, sources, evidence, typecheck, tally, results, mutantSeconds } = run;
  const { found, config, checked, uncovered, skipped, diagnostics } = typecheck;
  return Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 1 }))({
      run: { id, inputs },
      options: { ...options, sources, only: options.only && [...options.only] },
      provisional: evidence.first.failed.size > 0 || run.failedSeeds.length > 0,
      baseline: Array.map(run.baseline, countTests),
      extraSeeds: run.extraSeeds,
      failedSeeds: run.failedSeeds,
      excluded: [],
      nondeterministic: [...evidence.baseline.nondeterministic],
      typecheck: found ? { config, checked, uncovered, skipped, diagnostics } : undefined,
      mutantSeconds,
      evidence: tally.counts(),
      results,
      freeRiders: run.freeRiders,
      reusedFiles: run.reusedFiles,
    }),
  );
};

const REST_JUDGED = "; the rest are judged.";
const NONE_JUDGED = "; an oracle file fails on a baseline seed, so no mutant was judged.";

const failedSeedsSection = (failed: ReadonlyArray<FailedSeed>): string =>
  failed.length === 0
    ? ""
    : `\n\n## Failed baseline seeds\n\n${Array.join(
        Array.map(failed, ({ file, seed, replay }) => `- ${file}, seed ${seed}: \`${replay}\``),
        "\n",
      )}\n`;

export const writeReport: {
  (stream: Stream): (run: FinishedRun) => string;
  (run: FinishedRun, stream: Stream): string;
} = Function.dual(2, (run: FinishedRun, stream: Stream): string => {
  const { options, baseline, typecheck, results, tally, mutantSeconds } = run;
  const { out, pkg } = options;
  const id = runId(run);
  const inputs = inputsOf(run);
  const report = { results, run: { id, inputs }, excluded: [], baseline, typecheck };
  const describe = (text: string): string =>
    run.failedSeeds.length === 0 ? text : String.replace(REST_JUDGED, NONE_JUDGED)(text);
  const write = (name: string, text: string): void => {
    writeFileSync(join(out, name), text);
  };
  write("results.json", resultsJson(run, id, inputs));
  write(
    "results.jsonl",
    Array.join(
      Array.map(
        results,
        (result) =>
          `${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(result))}\n`,
      ),
      "",
    ),
  );
  write(
    "summary.md",
    `${describe(renderReport(report))}${failedSeedsSection(run.failedSeeds)}${freeRidersSection(run.freeRiders)}`,
  );
  write("test-output.log", tally.output());
  const summary = describe(
    renderStdout({
      ...report,
      pkg,
      paths: {
        report: escapeControls(join(out, "summary.md")),
        results: join(out, "results.json"),
      },
    }),
  );
  const seconds = mutantSeconds.toFixed(1);
  stream.log(streamLine("progress", `mutant phase: ${results.length} mutants in ${seconds}s`));
  stream.log(streamLine("note", `test output in ${escapeControls(join(out, "test-output.log"))}`));
  stream.log(String.split(summary, "\n").at(-1) ?? "");
  write("stream.log", stream.text());
  return summary;
});
