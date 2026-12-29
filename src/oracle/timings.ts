import { Array, Function, Option, Result, Schema, String } from "effect";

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

export const timingsOf: {
  (results: ReadonlyArray<NamedMutant>): (arg0: EngineTimings) => OracleTimings;
  (arg0: EngineTimings, results: ReadonlyArray<NamedMutant>): OracleTimings;
} = Function.dual(
  2,
  (
    { slowestMutants, ...timings }: EngineTimings,
    results: ReadonlyArray<NamedMutant>,
  ): OracleTimings => {
    const byName = new Map(
      Array.map(results, (result) => [
        result.number === undefined ? result.id : globalThis.String(result.number),
        result,
      ]),
    );
    return {
      ...timings,
      slowestMutants: Array.flatMap(slowestMutants, ({ name, ...spent }) => {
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
  },
);

const shown = (seconds: number): string => `${seconds.toFixed(2)}s`;

const oneLine = (text: string): string => {
  const line = String.trim(String.replaceAll(SPACE, " ")(text));
  return line.length > LONGEST_CELL ? `${String.slice(0, LONGEST_CELL - 3)(line)}...` : line;
};

const alignedLines = ({ head, rows }: Table): ReadonlyArray<string> => {
  const lines = [head, ...rows];
  const widths = Array.map(head, (_, column) =>
    Math.max(...Array.map(lines, (line) => (line[column] ?? "").length)),
  );
  return Array.map(lines, (line) =>
    Array.join(
      Array.map(line, (cell, column) =>
        column === line.length - 1 ? cell : String.padStart(widths[column] ?? 0)(cell),
      ),
      "  ",
    ),
  );
};

const phasesTable = ({ phases }: OracleTimings): Table => ({
  head: ["wall", "phase"],
  rows: Array.map(PHASE_LABELS, ([phase, label]) => [shown(phases[phase]), label]),
});

const filesTable = ({ files }: OracleTimings, most: number): Table => ({
  head: ["baseline cpu", "wall", "mutants cpu", "wall", "oracle file"],
  rows: Array.map(files.slice(0, most), ({ file, baseline, mutants }) => [
    shown(baseline.cpuSeconds),
    shown(baseline.wallSeconds),
    shown(mutants.cpuSeconds),
    shown(mutants.wallSeconds),
    oneLine(file),
  ]),
});

const mutantsTable = ({ slowestMutants }: OracleTimings): Table => ({
  head: ["cpu", "wall", "mutant"],
  rows: Array.map(
    slowestMutants,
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
  rows: Array.map(slowestTests, ({ file, test, seconds }) => [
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

export const withTimings: {
  (timings: OracleTimings): (results: string) => string;
  (results: string, timings: OracleTimings): string;
} = Function.dual(2, (results: string, timings: OracleTimings): string =>
  Option.match(decodeReport(results), {
    onNone: () => results,
    onSome: (report) =>
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 1 }))({
          ...report,
          timings,
        }),
      ),
  }),
);

export const timingsSection = (timings: OracleTimings): string => {
  const lines = linesOf(timings, timings.files.length);
  const matches = Option.getOrElse(String.match(/`+/g)(Array.join(lines, "\n")), () => []);
  const longest = Math.max(0, ...Array.map(matches, (run) => run.length));
  const fence = String.repeat(Math.max(3, longest + 1))("`");
  return Array.join(["", "## Timings", "", `${fence}text`, ...lines, fence, ""], "\n");
};
