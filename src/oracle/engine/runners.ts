import type { CaseTable } from "./case-table.ts";
import type { Bundle, FileRead, PackageSetup, RunnerRequest, TaskReply } from "./messages.ts";
import type { QueuedTask } from "./scheduler.ts";
import { createScheduler } from "./scheduler.ts";

type Runner = {
  worker: Worker;
  bundles: Set<string>;
  cases: Set<string>;
  running: { readonly queued: QueuedTask; readonly since: number } | undefined;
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
  readonly onRead: (owner: number, path: string | undefined) => void;
};

const LOOK_EVERY_MS = 250;
const NOTHING_LEFT: TaskReply = { kind: "nothing left" };

const cutReply = ({ task, limit }: QueuedTask): TaskReply => {
  if (task.kind === "search") {
    const unclear = task.mutants.map(({ number }) => number);
    return {
      kind: "searched",
      search: { rejected: [], left: [], unclear, notStarted: [], tried: 0 },
    };
  }
  return {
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

const startWorker = (): Worker => new Worker(new URL("./worker.ts", import.meta.url).href);

const post = ({ worker }: Runner, request: RunnerRequest): void => {
  worker.postMessage(request);
};

export const startRunners = (count: number, { onReply, onRead }: RunnersListener): Runners => {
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
      onReply(running.queued, reply);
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
          onRead(runner.running.queued.package, data.path);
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
    for (const [owner, setup] of setups) {
      post(runner, { kind: "package", package: owner, setup });
    }
  };

  const replace = (runner: Runner): void => {
    void runner.worker.terminate();
    runner.worker = startWorker();
    runner.bundles = new Set();
    runner.cases = new Set();
    connect(runner);
  };

  const start = (runner: Runner, queued: QueuedTask): void => {
    const { task } = queued;
    const needsBundle = !runner.bundles.has(task.bundle);
    const needsCases = task.kind === "search" && !runner.cases.has(task.bundle);
    runner.running = { queued, since: performance.now() };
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

  const runners = Array.from({ length: count }, (): Runner => {
    const runner = {
      worker: startWorker(),
      bundles: new Set<string>(),
      cases: new Set<string>(),
      running: undefined,
    };
    connect(runner);
    return runner;
  });

  setInterval(() => {
    for (const runner of runners) {
      const { running } = runner;
      if (running !== undefined && performance.now() - running.since > running.queued.limit.ms) {
        finish(runner, cutReply(running.queued));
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
      for (const runner of runners.filter((each) => each.bundles.delete(bundle))) {
        post(runner, { kind: "drop", bundle });
      }
    },
    add: (queued) => {
      scheduler.add(queued);
      feedSoon();
    },
    cancel: (owner, id) => {
      scheduler.remove((queued) => queued.package === owner && queued.id === id);
    },
    leave: (owner) => {
      scheduler.remove((queued) => queued.package === owner);
    },
  };
};
