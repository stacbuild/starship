import { Array } from "effect";
import type { Task } from "./messages.ts";
import { isWorthJoining, testsOfSharedRun } from "./shared-run.ts";

export type TimeLimit = { readonly ms: number; readonly cause: string };

export type QueuedTask = {
  readonly package: number;
  readonly id: number;
  readonly cost: number;
  readonly limit: TimeLimit;
  readonly isExclusive?: boolean | undefined;
  readonly task: Task;
};

export type RunnerState = {
  readonly bundles: ReadonlySet<string>;
  readonly running: { readonly queued: QueuedTask; readonly since: number } | undefined;
};

type Choice =
  | { readonly kind: "run"; readonly queued: QueuedTask }
  | { readonly kind: "wait"; readonly ms: number }
  | { readonly kind: "nothing" };

type Scheduler = {
  readonly add: (queued: QueuedTask) => void;
  readonly remove: (isRemoved: (queued: QueuedTask) => boolean) => ReadonlyArray<QueuedTask>;
  readonly removeNeedlessShares: () => ReadonlyArray<QueuedTask>;
  readonly finished: (queued: QueuedTask, ms: number) => void;
  readonly choose: (
    runner: RunnerState,
    runners: ReadonlyArray<RunnerState>,
    now: number,
  ) => Choice;
};

type BundleWork = {
  readonly bundle: string;
  cost: number;
  holders: number;
  soonFree: number;
  next: QueuedTask;
};

type Rank = readonly [tier: number, value: number];

const TAKE_UP_MS = 60;
const LONG_SHARED_RUN_MS = 120;
const TIER = { longWholeRun: 3, sharedRun: 2, ownBundle: 1, otherBundle: 0 } as const;

const isFirstShare = ({ task }: QueuedTask): boolean => task.kind === "share" && task.isFirst;

const isWaitingShare = ({ task }: QueuedTask): boolean =>
  task.kind === "share" && testsOfSharedRun(task.counters) === undefined;

const urgencyOf = ({ task, cost }: QueuedTask): number => {
  switch (task.kind) {
    case "whole":
      return Infinity;
    case "share":
      return Number.MAX_SAFE_INTEGER;
    default:
      return cost;
  }
};

const workByBundle = (queue: ReadonlyArray<QueuedTask>): ReadonlyMap<string, BundleWork> => {
  const works = new Map<string, BundleWork>();
  for (const queued of queue) {
    if (queued.isExclusive === true || isFirstShare(queued) || isWaitingShare(queued)) {
      continue;
    }
    const { bundle } = queued.task;
    const known = works.get(bundle);
    if (known === undefined) {
      works.set(bundle, { bundle, cost: queued.cost, holders: 0, soonFree: 0, next: queued });
      continue;
    }
    known.cost += queued.cost;
    if (urgencyOf(queued) > urgencyOf(known.next)) {
      known.next = queued;
    }
  }
  return works;
};

const nextExclusive = (
  queue: ReadonlyArray<QueuedTask>,
  runners: ReadonlyArray<RunnerState>,
): QueuedTask | undefined =>
  Array.every(runners, ({ running }) => running === undefined) &&
  Array.every(queue, ({ isExclusive }) => isExclusive === true)
    ? queue[0]
    : undefined;

const costliestFirstShare = (queue: ReadonlyArray<QueuedTask>): QueuedTask | undefined => {
  let costliest: QueuedTask | undefined;
  for (const queued of queue) {
    if (isFirstShare(queued) && queued.cost > (costliest?.cost ?? -1)) {
      costliest = queued;
    }
  }
  return costliest;
};

const rankOf = (
  { bundle, cost, holders, soonFree, next }: BundleWork,
  runner: RunnerState,
  sharedFor: number,
): Rank | { readonly waitMs: number } => {
  if (next.task.kind === "share") {
    const waitMs = TAKE_UP_MS * holders - sharedFor;
    return waitMs > 0 ? { waitMs } : [TIER.sharedRun, sharedFor];
  }
  if (next.task.kind === "whole" && sharedFor >= LONG_SHARED_RUN_MS) {
    return [TIER.longWholeRun, sharedFor];
  }
  const left = cost / Math.max(1, soonFree);
  if (runner.bundles.has(bundle)) {
    return [TIER.ownBundle, left];
  }
  return soonFree > 0 && left < TAKE_UP_MS ? { waitMs: TAKE_UP_MS } : [TIER.otherBundle, left];
};

export const createScheduler = (): Scheduler => {
  let queue: Array<QueuedTask> = [];
  const sharedMs = new Map<string, number>();

  const remove: Scheduler["remove"] = (isRemoved) => {
    const removed = Array.filter(queue, isRemoved);
    if (removed.length > 0) {
      queue = Array.filter(queue, (queued) => !isRemoved(queued));
    }
    return removed;
  };

  const sharedRunsNow = (
    runners: ReadonlyArray<RunnerState>,
    now: number,
  ): ReadonlyMap<string, number> => {
    const lasting = new Map(sharedMs);
    for (const { running } of runners) {
      if (running?.queued.task.kind === "share") {
        const { bundle } = running.queued.task;
        lasting.set(bundle, Math.max(lasting.get(bundle) ?? 0, now - running.since));
      }
    }
    return lasting;
  };

  return {
    add: (queued) => {
      queue.push(queued);
    },
    remove,
    removeNeedlessShares: () =>
      remove(
        ({ task }) => task.kind === "share" && !task.isFirst && !isWorthJoining(task.counters),
      ),
    finished: ({ task }, ms) => {
      if (task.kind === "share") {
        sharedMs.set(task.bundle, (sharedMs.get(task.bundle) ?? 0) + ms);
      }
    },
    choose: (runner, runners, now) => {
      const take = (queued: QueuedTask): Choice => {
        queue.splice(queue.indexOf(queued), 1);
        return { kind: "run", queued };
      };
      if (Array.some(runners, ({ running }) => running?.queued.isExclusive === true)) {
        return { kind: "nothing" };
      }
      const first = nextExclusive(queue, runners) ?? costliestFirstShare(queue);
      if (first !== undefined) {
        return take(first);
      }
      const works = workByBundle(queue);
      for (const { bundles, running } of runners) {
        const isSoonFree = running === undefined || now - running.since < TAKE_UP_MS;
        for (const bundle of bundles) {
          const work = works.get(bundle);
          if (work !== undefined) {
            work.holders += 1;
            work.soonFree += isSoonFree ? 1 : 0;
          }
        }
      }
      const lasting = sharedRunsNow(runners, now);
      let best: { readonly rank: Rank; readonly next: QueuedTask } | undefined;
      let waitMs = Infinity;
      for (const work of works.values()) {
        const rank = rankOf(work, runner, lasting.get(work.bundle) ?? 0);
        if ("waitMs" in rank) {
          waitMs = Math.min(waitMs, rank.waitMs);
        } else if (
          best === undefined ||
          rank[0] > best.rank[0] ||
          (rank[0] === best.rank[0] && rank[1] > best.rank[1])
        ) {
          best = { rank, next: work.next };
        }
      }
      if (best !== undefined) {
        return take(best.next);
      }
      return waitMs === Infinity ? { kind: "nothing" } : { kind: "wait", ms: waitMs };
    },
  };
};
