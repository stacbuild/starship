import { bundleFile } from "./bundling.ts";
import { buildProblemOf } from "./error-text.ts";
import type { UnmutatedRuns } from "./evidence.ts";
import { HandOver, isHandOver } from "./hand-over.ts";
import type { Bundle, CopyRequest, FinishedCopy } from "./messages.ts";
import type { Pool, Slot, TimeLimit } from "./pool.ts";
import type { Queue, Task } from "./queue.ts";

const LIMIT: TimeLimit = { ms: 600_000, cause: "out of time" };

export const runUnmutated = (
  pool: Pool,
  slot: Slot,
  copy: Pick<CopyRequest, "file" | "select" | "records">,
): Promise<FinishedCopy> =>
  pool.ask(
    slot,
    {
      kind: "copy",
      ...copy,
      bundle: copy.file,
      mutant: null,
      ignore: [],
      callBudget: Infinity,
      horizon: undefined,
    },
    LIMIT,
  );

const bundleOrHandOver = async (
  file: string,
  code: ReadonlyMap<string, string>,
): Promise<Bundle> => {
  try {
    return await bundleFile({ file, replaced: code });
  } catch (error) {
    throw isHandOver(error)
      ? error
      : new HandOver(`${file} does not build: ${buildProblemOf(error).message}`);
  }
};

export const runTwice = async (
  file: string,
  code: ReadonlyMap<string, string>,
  pool: Pool,
  queue: Queue,
): Promise<UnmutatedRuns> => {
  pool.provide(await bundleOrHandOver(file, code));
  const first = Promise.withResolvers<FinishedCopy>();
  const second = Promise.withResolvers<FinishedCopy>();
  const taskFor = ({ resolve, reject }: typeof first): Task => ({
    run: async (slot) => {
      try {
        resolve(await runUnmutated(pool, slot, { file, select: null, records: true }));
      } catch (error) {
        reject(error);
      }
    },
  });
  queue.add("unmutated", [taskFor(first), taskFor(second)]);
  return Promise.all([first.promise, second.promise]);
};
