import { Array, Function } from "effect";
import { availableParallelism } from "node:os";
import type { PackageCheck } from "./checks.ts";

const FEWEST_WORKERS = 2;
const MOST_WORKERS = 16;
const CPUS_PER_COMPILING_WORKER = 3;
const CONTEXTS = "--contexts";

export const workersFor: {
  (cpus?: number): (checks: ReadonlyArray<Pick<PackageCheck, "args">>) => number;
  (checks: ReadonlyArray<Pick<PackageCheck, "args">>, cpus?: number): number;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  (
    checks: ReadonlyArray<Pick<PackageCheck, "args">>,
    cpus: number = availableParallelism(),
  ): number => {
    const given = Array.flatMap(checks, ({ args }) => {
      const at = args.indexOf(CONTEXTS);
      return at < 0 ? [] : [Number(args[at + 1])];
    });
    return given.length > 0
      ? Math.max(...given)
      : Math.max(FEWEST_WORKERS, Math.min(MOST_WORKERS, cpus));
  },
);

export const compilesInBackground: {
  (cpus?: number): (checks: ReadonlyArray<Pick<PackageCheck, "args">>) => boolean;
  (checks: ReadonlyArray<Pick<PackageCheck, "args">>, cpus?: number): boolean;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  (
    checks: ReadonlyArray<Pick<PackageCheck, "args">>,
    cpus: number = availableParallelism(),
  ): boolean => workersFor(checks, cpus) * CPUS_PER_COMPILING_WORKER <= cpus,
);
