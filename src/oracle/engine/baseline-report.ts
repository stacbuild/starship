import { Array, Option, Order, String } from "effect";
import type { Pass } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { BaselineFile } from "@tanstack/oracles/oracle-gaps/report.mjs";
import {
  baselineLines,
  blockedLines,
  streamLine,
  verdictLine,
} from "@tanstack/oracles/oracle-gaps/stream.mjs";
import type { Evidence } from "./evidence.ts";
import type { Owners } from "./ownership.ts";
import type { PackageTimings } from "./package-messages.ts";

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
}: DescribedRun & { readonly file: string; readonly owners: Owners }): BaselineFile => {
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
