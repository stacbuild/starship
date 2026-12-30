import { Array, Function, String } from "effect";
import type { CaseTable } from "./case-table.ts";
import type {
  Bundle,
  CancelSignal,
  FileRead,
  PackageSetup,
  RunnerRequest,
  TaskReply,
} from "./messages.ts";
import type { Spent } from "./meter.ts";
import type { QueuedTask } from "./scheduler.ts";
import { createScheduler } from "./scheduler.ts";

type RunningTask = {
  readonly queued: QueuedTask;
  readonly since: number;
  cancelledAt: number | undefined;
};

type Runner = {
  worker: Worker;
  signal: CancelSignal;
  bundles: Set<string>;
  cases: Set<string>;
  running: RunningTask | undefined;
};

export type Runners = {
  readonly setUp: (owner: number, setup: PackageSetup) => void;
  readonly provide: (bundle: Bundle) => void;
  readonly provideCases: (bundle: string, table: CaseTable) => void;
  readonly drop: (bundle: string) => void;
  readonly add: (queued: QueuedTask) => void;
  readonly cancel: (owner: number, id: number) => void;
  readonly leave: (owner: number) => void;
};

type RunnersListener = {
  readonly onReply: (queued: QueuedTask, reply: TaskReply) => void;
  readonly onRead: (owner: number, path: string | undefined, oracleFile: string) => void;
  readonly onSpent?: (queued: QueuedTask, reply: TaskReply) => void;
  readonly workerUrl?: string;
};

const LOOK_EVERY_MS = 250;
const CANCEL_GRACE_MS = 250;
const NOTHING_LEFT: TaskReply = { kind: "nothing left" };

const spinningSince = (since: number): Spent => {
  const ms = performance.now() - since;
  return { wallMs: ms, cpuMs: ms };
};

const cutReply = ({ task, limit }: QueuedTask, spent: Spent): TaskReply => {
  if (task.kind === "search") {
    const unclear = Array.map(task.mutants, ({ number }) => number);
    const share = { wallMs: spent.wallMs / unclear.length, cpuMs: spent.cpuMs / unclear.length };
    return {
      spent,
      kind: "searched",
      search: {
        rejected: [],
        left: [],
        unclear,
        notStarted: [],
        tried: 0,
        spent: Array.map(unclear, (mutant) => ({ mutant, ...share })),
      },
    };
  }
  return {
    spent,
    kind: "finished",
    copy: {
      unit: { file: task.file, timedOut: true, seconds: limit.ms / 1000, cause: limit.cause },
      output: "",
      recorded: [],
    },
  };
};

const madeNoProgress = (reply: TaskReply): boolean =>
  reply.kind === "finished" && reply.copy.unit.cause === "no progress";

const defaultWorkerUrl = (): string =>
  new URL(String.endsWith(".ts")(import.meta.url) ? "./worker.ts" : "./worker.js", import.meta.url)
    .href;

const startWorker = (url: string): Worker => new Worker(url);

const createCancelSignal = (): CancelSignal => new Int32Array(new SharedArrayBuffer(4));

const post = ({ worker }: Runner, request: RunnerRequest): void => {
  worker.postMessage(request);
};

export const startRunners: {
  (arg1: RunnersListener): (count: number) => Runners;
  (count: number, arg1: RunnersListener): Runners;
} = Function.dual(
  2,
  (
    count: number,
    { onReply, onRead, onSpent, workerUrl = defaultWorkerUrl() }: RunnersListener,
  ): Runners => {
    const scheduler = createScheduler();
    const bundles = new Map<string, Bundle>();
    const tables = new Map<string, CaseTable>();
    const setups = new Map<number, PackageSetup>();
    let isFeedPlanned = false;
    let nextLook: ReturnType<typeof setTimeout> | undefined;

    const finish = (runner: Runner, reply: TaskReply): void => {
      const { running } = runner;
      runner.running = undefined;
      if (running !== undefined) {
        scheduler.finished(running.queued, performance.now() - running.since);
        onSpent?.(running.queued, reply);
        if (running.cancelledAt === undefined) {
          onReply(running.queued, reply);
        }
        feedAfterExclusive(running);
      }
    };

    const feedAfterExclusive = ({ queued }: RunningTask): void => {
      if (queued.isExclusive === true) {
        feedSoon();
      }
    };

    const connect = (runner: Runner): void => {
      const { worker } = runner;
      worker.onmessage = ({ data }: MessageEvent<TaskReply | FileRead>) => {
        if (runner.worker !== worker) {
          return;
        }
        if (data.kind === "read") {
          if (runner.running !== undefined) {
            const { queued } = runner.running;
            onRead(queued.package, data.path, queued.task.file);
          }
        } else {
          finish(runner, data);
          if (madeNoProgress(data)) {
            replace(runner);
          }
          feed(runner);
        }
      };
      worker.onerror = ({ message }) => {
        if (runner.worker === worker) {
          finish(runner, { kind: "failed", error: `a worker failed: ${message}` });
          replace(runner);
          feed(runner);
        }
      };
      post(runner, { kind: "signal", signal: runner.signal });
      for (const [owner, setup] of setups) {
        post(runner, { kind: "package", package: owner, setup });
      }
    };

    const replace = (runner: Runner): void => {
      void runner.worker.terminate();
      runner.worker = startWorker(workerUrl);
      runner.signal = createCancelSignal();
      runner.bundles = new Set();
      runner.cases = new Set();
      connect(runner);
    };

    const start = (runner: Runner, queued: QueuedTask): void => {
      const { task } = queued;
      const needsBundle = !runner.bundles.has(task.bundle);
      const needsCases = task.kind === "search" && !runner.cases.has(task.bundle);
      Atomics.store(runner.signal, 0, 0);
      runner.running = { queued, since: performance.now(), cancelledAt: undefined };
      runner.bundles.add(task.bundle);
      if (needsCases) {
        runner.cases.add(task.bundle);
      }
      post(runner, {
        kind: "task",
        package: queued.package,
        task,
        bundle: needsBundle ? bundles.get(task.bundle) : undefined,
        cases: needsCases ? tables.get(task.bundle) : undefined,
      });
    };

    const feed = (runner: Runner): void => {
      if (runner.running !== undefined) {
        return;
      }
      for (const needless of scheduler.removeNeedlessShares()) {
        onReply(needless, NOTHING_LEFT);
      }
      const choice = scheduler.choose(runner, runners, performance.now());
      if (choice.kind === "run") {
        start(runner, choice.queued);
      } else if (choice.kind === "wait") {
        clearTimeout(nextLook);
        nextLook = setTimeout(feedAll, Math.max(1, choice.ms));
      }
    };

    const feedAll = (): void => {
      for (const runner of runners) {
        feed(runner);
      }
    };

    const feedSoon = (): void => {
      if (!isFeedPlanned) {
        isFeedPlanned = true;
        queueMicrotask(() => {
          isFeedPlanned = false;
          feedAll();
        });
      }
    };

    const runners = globalThis.Array.from({ length: count }, (): Runner => {
      const runner = {
        worker: startWorker(workerUrl),
        signal: createCancelSignal(),
        bundles: new Set<string>(),
        cases: new Set<string>(),
        running: undefined,
      };
      connect(runner);
      return runner;
    });

    const cancelMatching = (matches: (queued: QueuedTask) => boolean): void => {
      scheduler.remove(matches);
      const now = performance.now();
      for (const runner of runners) {
        if (runner.running !== undefined && matches(runner.running.queued)) {
          Atomics.store(runner.signal, 0, 1);
          runner.running.cancelledAt ??= now;
        }
      }
    };

    setInterval(() => {
      const now = performance.now();
      for (const runner of runners) {
        const { running } = runner;
        if (running === undefined) {
          continue;
        }
        if (running.cancelledAt !== undefined) {
          if (now - running.cancelledAt >= CANCEL_GRACE_MS) {
            runner.running = undefined;
            onSpent?.(running.queued, cutReply(running.queued, spinningSince(running.since)));
            replace(runner);
            feed(runner);
            feedAfterExclusive(running);
          }
        } else if (now - running.since > running.queued.limit.ms) {
          finish(runner, cutReply(running.queued, spinningSince(running.since)));
          replace(runner);
          feed(runner);
        }
      }
    }, LOOK_EVERY_MS).unref();

    return {
      setUp: (owner, setup) => {
        setups.set(owner, setup);
        for (const runner of runners) {
          post(runner, { kind: "package", package: owner, setup });
        }
      },
      provide: (bundle) => {
        bundles.set(bundle.id, bundle);
      },
      provideCases: (bundle, table) => {
        tables.set(bundle, table);
      },
      drop: (bundle) => {
        bundles.delete(bundle);
        for (const runner of Array.filter(runners, (each) => each.bundles.delete(bundle))) {
          post(runner, { kind: "drop", bundle });
        }
      },
      add: (queued) => {
        scheduler.add(queued);
        feedSoon();
      },
      cancel: (owner, id) => {
        cancelMatching((queued) => queued.package === owner && queued.id === id);
      },
      leave: (owner) => {
        cancelMatching((queued) => queued.package === owner);
      },
    };
  },
);
