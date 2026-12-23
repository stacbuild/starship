import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { GapOptions } from "@tanstack/oracles/oracle-gaps/args.mjs";
import { renderReport, renderStdout } from "@tanstack/oracles/oracle-gaps/report.mjs";
import type { BaselineFile, JudgedMutant } from "@tanstack/oracles/oracle-gaps/report.mjs";
import { escapeControls, streamLine } from "@tanstack/oracles/oracle-gaps/stream.mjs";
import type { TypecheckReport } from "@tanstack/oracles/oracle-gaps/typecheck.mjs";
import type { Evidence } from "./evidence.ts";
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
  readonly typecheck: TypecheckReport;
  readonly tally: Tally;
  readonly results: ReadonlyArray<JudgedMutant>;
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
  const judged = sources.map((source) => join(options.pkg, source));
  for (const file of [...judged, ...testFiles].toSorted()) {
    hash.update(`${relative(file)}\0${readFileSync(file, "utf8")}\0`);
  }
  const decisive = Object.entries({ ...options, only: [...(options.only ?? [])] }).filter(
    ([name]) => !UNDECIDING.has(name),
  );
  hash.update(JSON.stringify(["bun", ...decisive]));
  return hash.digest("hex").slice(0, RUN_ID_LENGTH);
};

const inputsOf = (run: FinishedRun): string => {
  const { options, sources, testFiles, oracleFiles, authoredCount } = run;
  const isPartial = options.only !== undefined || options.sample !== undefined;
  return [
    `${sources.length} source files`,
    `${oracleFiles.size} oracle files`,
    `${testFiles.length - oracleFiles.size} ordinary test files`,
    `${authoredCount} authored mutants`,
    `seed ${options.seed ?? "(none)"}`,
    `pool ${options.pool}${isPartial ? "; a partial run (--only, --sample, or --diff-base)" : ""}`,
  ].join(", ");
};

const countTests = ({ tests, ...file }: BaselineFile) => {
  const inState = (state: string): number => tests.filter((test) => test.state === state).length;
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
  return JSON.stringify(
    {
      run: { id, inputs },
      options: { ...options, sources, only: options.only && [...options.only] },
      provisional: evidence.first.failed.size > 0,
      baseline: run.baseline.map(countTests),
      excluded: [],
      nondeterministic: [...evidence.baseline.nondeterministic],
      typecheck: found ? { config, checked, uncovered, skipped, diagnostics } : undefined,
      mutantSeconds,
      evidence: tally.counts(),
      results,
    },
    null,
    1,
  );
};

export const writeReport = (run: FinishedRun, stream: Stream): string => {
  const { options, baseline, typecheck, results, tally, mutantSeconds } = run;
  const { out, pkg, config } = options;
  const id = runId(run);
  const inputs = inputsOf(run);
  const report = { results, run: { id, inputs }, excluded: [], baseline, config, typecheck };
  const write = (name: string, text: string): void => {
    writeFileSync(join(out, name), text);
  };
  write("results.json", resultsJson(run, id, inputs));
  write("results.jsonl", results.map((result) => `${JSON.stringify(result)}\n`).join(""));
  write("summary.md", renderReport(report));
  write("test-output.log", tally.output());
  const summary = renderStdout({
    ...report,
    pkg,
    paths: { report: escapeControls(join(out, "summary.md")), results: join(out, "results.json") },
  });
  const seconds = mutantSeconds.toFixed(1);
  stream.log(streamLine("progress", `mutant phase: ${results.length} mutants in ${seconds}s`));
  stream.log(streamLine("note", `test output in ${escapeControls(join(out, "test-output.log"))}`));
  stream.log(summary.split("\n").at(-1) ?? "");
  write("stream.log", stream.text());
  return summary;
};
