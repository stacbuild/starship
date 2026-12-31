import { Array, Order, String } from "effect";
import type { FileSpending, MutantSpending, SpentSeconds } from "../timings.ts";
import type { MutantCopy, Task, TaskReply } from "./messages.ts";
import type { Spent } from "./meter.ts";
import { NOTHING_SPENT, plus } from "./meter.ts";

type Spending = {
  readonly add: (task: Task, reply: TaskReply) => void;
  readonly files: (nameOf: (file: string) => string) => ReadonlyArray<FileSpending>;
  readonly slowestMutants: (most: number) => ReadonlyArray<MutantSpending>;
};

type FileSpent = { baseline: Spent; mutants: Spent };

const inSeconds = ({ wallMs, cpuMs }: Spent): SpentSeconds => ({
  cpuSeconds: cpuMs / 1000,
  wallSeconds: wallMs / 1000,
});

const isBaseline = (task: Task): boolean =>
  task.kind === "share" || (task.kind === "whole" && (task.records || task.seed !== undefined));

const nameOfCopy = ({ mutant, file, bundle }: MutantCopy): string =>
  mutant < 0 ? String.slice(file.length + 1)(bundle) : globalThis.String(mutant);

const wallOf = ({ baseline, mutants }: FileSpent): number => baseline.wallMs + mutants.wallMs;

export const createSpending = (): Spending => {
  const files = new Map<string, FileSpent>();
  const mutants = new Map<string, Spent>();

  const addMutant = (name: string, spent: Spent): void => {
    mutants.set(name, plus(mutants.get(name) ?? NOTHING_SPENT, spent));
  };

  return {
    add: (task, reply) => {
      const { spent = NOTHING_SPENT } = reply;
      const file = files.get(task.file) ?? { baseline: NOTHING_SPENT, mutants: NOTHING_SPENT };
      files.set(task.file, file);
      if (isBaseline(task)) {
        file.baseline = plus(file.baseline, spent);
        return;
      }
      file.mutants = plus(file.mutants, spent);
      if (task.kind === "copy") {
        addMutant(nameOfCopy(task), spent);
      } else if (reply.kind === "searched") {
        for (const searched of reply.search.spent) {
          addMutant(globalThis.String(searched.mutant), searched);
        }
      }
    },
    files: (nameOf) =>
      Array.map(
        Array.sort(
          [...files],
          Order.make<readonly [string, FileSpent]>(([, a], [, b]) => {
            const diff = wallOf(b) - wallOf(a);
            return diff < 0 ? -1 : diff > 0 ? 1 : 0;
          }),
        ),
        ([file, spent]) => ({
          file: nameOf(file),
          baseline: inSeconds(spent.baseline),
          mutants: inSeconds(spent.mutants),
        }),
      ),
    slowestMutants: (most) =>
      Array.map(
        Array.sort(
          [...mutants],
          Order.make<readonly [string, Spent]>(([, a], [, b]) => {
            const diff = b.wallMs - a.wallMs;
            return diff < 0 ? -1 : diff > 0 ? 1 : 0;
          }),
        ).slice(0, most),
        ([name, spent]) => ({ name, ...inSeconds(spent) }),
      ),
  };
};
