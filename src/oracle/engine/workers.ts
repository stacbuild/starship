import { availableParallelism } from "node:os";
import type { PackageCheck } from "./checks.ts";

const FEWEST_WORKERS = 2;
const MOST_WORKERS = 16;
const CPUS_PER_COMPILING_WORKER = 3;
const CONTEXTS = "--contexts";

export const workersFor = (
  checks: ReadonlyArray<Pick<PackageCheck, "args">>,
  cpus = availableParallelism(),
): number => {
  const given = checks.flatMap(({ args }) => {
    const at = args.indexOf(CONTEXTS);
    return at < 0 ? [] : [Number(args[at + 1])];
  });
  return given.length > 0
    ? Math.max(...given)
    : Math.max(FEWEST_WORKERS, Math.min(MOST_WORKERS, cpus));
};

export const compilesInBackground = (
  checks: ReadonlyArray<Pick<PackageCheck, "args">>,
  cpus = availableParallelism(),
): boolean => workersFor(checks, cpus) * CPUS_PER_COMPILING_WORKER <= cpus;
