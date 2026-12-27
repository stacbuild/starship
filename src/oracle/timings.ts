import { Option, Schema } from "effect";

const Seconds = Schema.Finite;

const PhaseSeconds = Schema.Struct({
  planning: Seconds,
  owners: Seconds,
  typecheck: Seconds,
  bundling: Seconds,
  baselines: Seconds,
  mutants: Seconds,
  schemaMistakes: Seconds,
  total: Seconds,
});

const SpentSeconds = Schema.Struct({ cpuSeconds: Seconds, wallSeconds: Seconds });

const FileSpending = Schema.Struct({
  file: Schema.String,
  baseline: SpentSeconds,
  mutants: SpentSeconds,
});

const MutantSpending = Schema.Struct({ name: Schema.String, ...SpentSeconds.fields });

const TestSeconds = Schema.Struct({ file: Schema.String, test: Schema.String, seconds: Seconds });

export const EngineTimings = Schema.Struct({
  workers: Schema.Int,
  phases: PhaseSeconds,
  files: Schema.Array(FileSpending),
  slowestMutants: Schema.Array(MutantSpending),
  slowestTests: Schema.Array(TestSeconds),
});

export type EngineTimings = typeof EngineTimings.Type;
export type PhaseSeconds = typeof PhaseSeconds.Type;
export type TimedPhase = Exclude<keyof PhaseSeconds, "total">;
export type SpentSeconds = typeof SpentSeconds.Type;
export type FileSpending = typeof FileSpending.Type;
export type MutantSpending = typeof MutantSpending.Type;
type TestSeconds = typeof TestSeconds.Type;

type NamedMutant = {
  readonly number?: number;
  readonly id: string;
  readonly source?: string;
  readonly line?: number;
  readonly original?: string;
  readonly replacement?: string;
  readonly outcome: string;
};

type SlowMutant = SpentSeconds & {
  readonly id: string;
  readonly source: string;
  readonly line: number | null;
  readonly original: string | null;
  readonly replacement: string | null;
  readonly outcome: string;
};

export type OracleTimings = Omit<EngineTimings, "slowestMutants"> & {
  readonly slowestMutants: ReadonlyArray<SlowMutant>;
};

type Table = {
  readonly head: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<ReadonlyArray<string>>;
};

const PHASE_LABELS: ReadonlyArray<readonly [phase: keyof PhaseSeconds, label: string]> = [
  ["planning", "planning"],
  ["owners", "owners"],
  ["typecheck", "typecheck"],
  ["bundling", "bundling"],
  ["baselines", "unmutated baselines"],
  ["mutants", "mutant trials"],
  ["schemaMistakes", "typecheck of schema mistakes"],
  ["total", "total"],
];
const FILES_SHOWN = 10;
const LONGEST_CELL = 80;
const SPACE = /[\p{Cc}\s]+/gu;

const decodeReport = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);

export const timingsOf = (
  { slowestMutants, ...timings }: EngineTimings,
  results: ReadonlyArray<NamedMutant>,
): OracleTimings => {
  const byName = new Map(
    results.map((result) => [
      result.number === undefined ? result.id : String(result.number),
      result,
    ]),
  );
  return {
    ...timings,
    slowestMutants: slowestMutants.flatMap(({ name, ...spent }) => {
      const found = byName.get(name);
      return found === undefined
        ? []
        : [
            {
              id: found.id,
              source: found.source ?? "",
              line: found.line ?? null,
              original: found.original ?? null,
              replacement: found.replacement ?? null,
              outcome: found.outcome,
              ...spent,
            },
          ];
    }),
  };
};

const shown = (seconds: number): string => `${seconds.toFixed(2)}s`;

const oneLine = (text: string): string => {
  const line = text.replaceAll(SPACE, " ").trim();
  return line.length > LONGEST_CELL ? `${line.slice(0, LONGEST_CELL - 3)}...` : line;
};

const alignedLines = ({ head, rows }: Table): ReadonlyArray<string> => {
  const lines = [head, ...rows];
  const widths = head.map((_, column) =>
    Math.max(...lines.map((line) => (line[column] ?? "").length)),
  );
  return lines.map((line) =>
    line
      .map((cell, column) =>
        column === line.length - 1 ? cell : cell.padStart(widths[column] ?? 0),
      )
      .join("  "),
  );
};

const phasesTable = ({ phases }: OracleTimings): Table => ({
  head: ["wall", "phase"],
  rows: PHASE_LABELS.map(([phase, label]) => [shown(phases[phase]), label]),
});

const filesTable = ({ files }: OracleTimings, most: number): Table => ({
  head: ["baseline cpu", "wall", "mutants cpu", "wall", "oracle file"],
  rows: files
    .slice(0, most)
    .map(({ file, baseline, mutants }) => [
      shown(baseline.cpuSeconds),
      shown(baseline.wallSeconds),
      shown(mutants.cpuSeconds),
      shown(mutants.wallSeconds),
      oneLine(file),
    ]),
});

const mutantsTable = ({ slowestMutants }: OracleTimings): Table => ({
  head: ["cpu", "wall", "mutant"],
  rows: slowestMutants.map(
    ({ id, line, original, replacement, outcome, cpuSeconds, wallSeconds }) => {
      const at = line === null ? "" : ` L${line}`;
      const change =
        original === null || replacement === null
          ? ""
          : `: ${oneLine(original)} -> ${oneLine(replacement) || "(removed)"}`;
      return [shown(cpuSeconds), shown(wallSeconds), `${id}${at} ${outcome}${change}`];
    },
  ),
});

const testsTable = ({ slowestTests }: OracleTimings): Table => ({
  head: ["wall", "unmutated test"],
  rows: slowestTests.map(({ file, test, seconds }) => [
    shown(seconds),
    oneLine(`${file} > ${test}`),
  ]),
});

const section = (table: Table): ReadonlyArray<string> =>
  table.rows.length === 0 ? [] : ["", ...alignedLines(table)];

const linesOf = (timings: OracleTimings, mostFiles: number): ReadonlyArray<string> => {
  const hidden = timings.files.length - mostFiles;
  return [
    `timings on ${timings.workers} worker thread(s); phases overlap, so they do not add up to the total`,
    ...section(phasesTable(timings)),
    ...section(filesTable(timings, mostFiles)),
    ...(hidden > 0 ? [`and ${hidden} more oracle file(s) in the report`] : []),
    ...section(mutantsTable(timings)),
    ...section(testsTable(timings)),
  ];
};

export const timingsText = (timings: OracleTimings): ReadonlyArray<string> =>
  linesOf(timings, FILES_SHOWN);

export const withTimings = (results: string, timings: OracleTimings): string =>
  Option.match(decodeReport(results), {
    onNone: () => results,
    onSome: (report) => JSON.stringify({ ...report, timings }, null, 1),
  });

export const timingsSection = (timings: OracleTimings): string => {
  const lines = linesOf(timings, timings.files.length);
  const longest = Math.max(
    0,
    ...(lines
      .join("\n")
      .match(/`+/g)
      ?.map((run) => run.length) ?? []),
  );
  const fence = "`".repeat(Math.max(3, longest + 1));
  return ["", "## Timings", "", `${fence}text`, ...lines, fence, ""].join("\n");
};
