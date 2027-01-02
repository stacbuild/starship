import { Array, Option, Order, String } from "effect";
import type { Pass } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { BaselineFile } from "@tanstack/oracles/oracle-gaps/report.mjs";
import {
  baselineLines,
  blockedLines,
  replayLines,
  streamLine,
  verdictLine,
} from "@tanstack/oracles/oracle-gaps/stream.mjs";
import type { Evidence } from "./evidence.ts";
import type { Owners } from "./ownership.ts";
import type { PackageTimings } from "./package-messages.ts";
import type { SeedRun } from "./seed-runs.ts";

const SLOWEST_TESTS = 10;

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

type DescribedRun = {
  readonly evidence: Evidence;
  readonly relative: (file: string) => string;
};

export const describeBaseline = ({
  file,
  owners,
  relative,
  evidence: { first, broken },
}: Pick<DescribedRun, "relative"> & {
  readonly evidence: Pick<Evidence, "first" | "broken">;
  readonly file: string;
  readonly owners: Owners;
}): BaselineFile => {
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

export type FailedSeed = { readonly file: string; readonly seed: string; readonly replay: string };

const REPLAY = "  replay: ";

export const failedSeed = ({
  file,
  seed,
  seedVariable,
}: Omit<FailedSeed, "replay"> & { readonly seedVariable: string }): FailedSeed => {
  const [line = ""] = replayLines(["bun", "test", `./${file}`], "posix");
  return {
    file,
    seed,
    replay: `${seedVariable}=${seed} ${String.slice(REPLAY.length)(line)}`,
  };
};

export const describeSeedFailure = ({
  file,
  owners,
  relative,
  seedVariable,
  run: { seed, pass },
}: Pick<DescribedRun, "relative"> & {
  readonly file: string;
  readonly owners: Owners;
  readonly seedVariable: string;
  readonly run: SeedRun;
}): BaselineFile => {
  const broken = new Set(Array.filter([file], (each) => pass.failing.get(each)?.[0] === each));
  const described = describeBaseline({ file, owners, relative, evidence: { first: pass, broken } });
  const { failure = "", tests } = described;
  const onSeed = `with ${seedVariable}=${seed}: `;
  const failing = Option.getOrUndefined(Array.findFirst(tests, ({ state }) => state === "failed"));
  const name = failing === undefined ? "" : `${failing.fullName}: `;
  return {
    ...described,
    replays: false,
    failure: `${name}${onSeed}${String.slice(name.length)(failure)}`,
    tests: Array.map(tests, (test) =>
      test.state === "failed" ? { ...test, message: `${onSeed}${test.message}` } : test,
    ),
  };
};

export const seedLines = ({
  seeds,
  runs,
  failed,
}: {
  readonly seeds: ReadonlyArray<string>;
  readonly runs: ReadonlyArray<SeedRun>;
  readonly failed: ReadonlyArray<FailedSeed>;
}): ReadonlyArray<string> => {
  if (runs.length === 0) {
    return [];
  }
  const seconds = Array.reduce(runs, 0, (sum, { copy }) => sum + copy.unit.seconds).toFixed(1);
  return [
    streamLine(
      "progress",
      `unmutated on ${seeds.length} more seed(s) (${Array.join(seeds, ", ")}): ${runs.length} runs in ${seconds}s, ${failed.length} failed`,
    ),
    ...Array.flatMap(failed, ({ file, seed, replay }) => [
      streamLine("baseline", `fail ${file} on seed ${seed}`),
      `${REPLAY}${replay}`,
    ]),
    ...(failed.length > 0
      ? [
          streamLine(
            "note",
            "no mutant was judged, because an oracle file fails on a baseline seed",
          ),
        ]
      : []),
  ];
};

export const slowestTestsOf = ({
  relative,
  evidence: { judging, ofFile },
}: DescribedRun): PackageTimings["slowestTests"] =>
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

export const describeUnread = ({
  file,
  failure,
}: Pick<BaselineFile, "file" | "failure">): BaselineFile => ({
  file,
  ordinary: true,
  replays: false,
  failure,
  laws: undefined,
  tests: [],
});

export const baselineLog = ({
  baseline,
  evidence,
}: {
  readonly baseline: ReadonlyArray<BaselineFile>;
  readonly evidence: Evidence;
}): ReadonlyArray<string> => [
  ...baselineLines(baseline),
  verdictLine(baseline),
  ...blockedLines(baseline),
  unmutatedLine(evidence),
];
