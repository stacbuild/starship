import type { Slot } from "./pool.ts";

export type Task = {
  readonly run: (slot: Slot) => Promise<void>;
  readonly isNeeded?: () => boolean;
};

type Lane = "unmutated" | "urgent" | "mutants";

export type Queue = {
  readonly add: (lane: Lane, tasks: ReadonlyArray<Task>) => void;
  readonly open: (count: number) => void;
  readonly close: () => void;
  readonly finish: () => void;
  readonly next: () => Promise<Task | undefined>;
  readonly hasIdleWorker: () => boolean;
};

export const createQueue = (): Queue => {
  const lanes: Readonly<Record<Lane, Array<Task>>> = { unmutated: [], urgent: [], mutants: [] };
  const waiting: Array<(task: Task | undefined) => void> = [];
  let judging = 0;
  let isComplete = false;

  const take = (): Task | undefined => {
    for (const lane of [lanes.unmutated, lanes.urgent, lanes.mutants]) {
      for (let task = lane.shift(); task !== undefined; task = lane.shift()) {
        if (task.isNeeded?.() !== false) {
          return task;
        }
      }
    }
    return undefined;
  };

  const isOver = (): boolean => isComplete && judging === 0;

  const wake = (): void => {
    while (waiting.length > 0) {
      const task = take();
      if (task === undefined && !isOver()) {
        return;
      }
      waiting.shift()?.(task);
    }
  };

  return {
    add: (lane, tasks) => {
      lanes[lane].push(...tasks);
      wake();
    },
    open: (count) => {
      judging += count;
    },
    close: () => {
      judging -= 1;
      wake();
    },
    finish: () => {
      isComplete = true;
      wake();
    },
    next: () => {
      const task = take();
      return task !== undefined || isOver()
        ? Promise.resolve(task)
        : new Promise((resolve) => {
            waiting.push(resolve);
          });
    },
    hasIdleWorker: () => waiting.length > 0,
  };
};
