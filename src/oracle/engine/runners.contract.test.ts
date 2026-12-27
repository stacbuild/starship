import { afterEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { lines, scratchDirs } from "../runner.testkit.ts";
import type { MutantCopy, TaskReply } from "./messages.ts";
import { startRunners } from "./runners.ts";
import type { QueuedTask } from "./scheduler.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const SPIN_WORKER = lines(
  "self.onmessage = ({ data }) => {",
  '  if (data.kind !== "task") {',
  "    return;",
  "  }",
  "  if (data.task.mutant === 1) {",
  '    postMessage({ kind: "read", path: "spinning" });',
  "    for (;;) {}",
  "  }",
  "  postMessage({",
  '    kind: "finished",',
  "    copy: {",
  "      unit: {",
  "        file: data.task.file,",
  "        timedOut: false,",
  "        seconds: 0,",
  "        duration: 0,",
  "        setupErrors: [],",
  "        hooks: [],",
  "        tests: [],",
  "        unhandled: [],",
  "        rows: [],",
  "        killed: false,",
  "      },",
  '      output: "",',
  "      recorded: [],",
  "    },",
  "  });",
  "};",
);

const COOPERATIVE_WORKER = lines(
  "let signal;",
  "let handled = 0;",
  "self.onmessage = ({ data }) => {",
  '  if (data.kind === "signal") {',
  "    signal = data.signal;",
  "    return;",
  "  }",
  '  if (data.kind !== "task") {',
  "    return;",
  "  }",
  "  handled += 1;",
  "  if (data.task.mutant === 1) {",
  '    postMessage({ kind: "read", path: "waiting" });',
  "    while (Atomics.load(signal, 0) === 0) {}",
  "  }",
  "  postMessage({",
  '    kind: "finished",',
  "    copy: {",
  "      unit: {",
  "        file: data.task.file,",
  "        timedOut: false,",
  "        seconds: 0,",
  "        duration: 0,",
  "        setupErrors: [],",
  "        hooks: [],",
  "        tests: [],",
  "        unhandled: [],",
  "        rows: [],",
  "        killed: false,",
  "      },",
  "      output: String(handled),",
  "      recorded: [],",
  "    },",
  "  });",
  "};",
);

const copyTask = (owner: number, id: number, mutant: number, limitMs: number): QueuedTask => {
  const task: MutantCopy = {
    kind: "copy",
    file: "/fixture/spin.oracle.test.ts",
    bundle: "/fixture/spin.oracle.test.ts",
    mutant,
    select: null,
    ignore: [],
    callBudget: 100_000,
    horizon: 60_000,
    stopsAtKill: true,
  };
  return {
    package: owner,
    id,
    cost: 10,
    limit: { ms: limitMs, cause: "out of time" },
    task,
  };
};

describe("runner cancellation terminates active workers", () => {
  test("cancelling an in-flight spinning task immediately frees the worker for queued work", async () => {
    const dir = scratch.make();
    const workerFile = join(dir, "spin-worker.ts");
    writeFileSync(workerFile, SPIN_WORKER);
    const spinning = Promise.withResolvers<void>();
    const replied = Promise.withResolvers<readonly [number, TaskReply]>();
    const replies: Array<number> = [];

    const runners = startRunners(1, {
      workerUrl: pathToFileURL(workerFile).href,
      onRead: (_owner, path) => {
        if (path === "spinning") {
          spinning.resolve();
        }
      },
      onReply: (queued, reply) => {
        replies.push(queued.id);
        replied.resolve([queued.id, reply]);
      },
    });
    runners.provide({
      id: "/fixture/spin.oracle.test.ts",
      file: "/fixture/spin.oracle.test.ts",
      code: "(async function () {})",
      installed: [],
    });

    runners.add(copyTask(0, 1, 1, 30_000));
    runners.add(copyTask(0, 2, 2, 5000));
    await spinning.promise;

    const cancelledAt = performance.now();
    runners.cancel(0, 1);
    const [repliedId, reply] = await replied.promise;
    const elapsedMs = performance.now() - cancelledAt;
    runners.leave(0);

    expect(repliedId).toBe(2);
    expect(replies).toEqual([2]);
    expect(reply.kind).toBe("finished");
    expect(elapsedMs).toBeLessThan(5000);
  });

  test("leaving a package terminates its active spinning worker so another package proceeds immediately", async () => {
    const dir = scratch.make();
    const workerFile = join(dir, "spin-worker.ts");
    writeFileSync(workerFile, SPIN_WORKER);
    const spinning = Promise.withResolvers<void>();
    const replied = Promise.withResolvers<readonly [number, number]>();

    const runners = startRunners(1, {
      workerUrl: pathToFileURL(workerFile).href,
      onRead: (_owner, path) => {
        if (path === "spinning") {
          spinning.resolve();
        }
      },
      onReply: (queued) => {
        replied.resolve([queued.package, queued.id]);
      },
    });
    runners.provide({
      id: "/fixture/spin.oracle.test.ts",
      file: "/fixture/spin.oracle.test.ts",
      code: "(async function () {})",
      installed: [],
    });

    runners.add(copyTask(0, 1, 1, 30_000));
    runners.add(copyTask(1, 1, 2, 5000));
    await spinning.promise;

    const leftAt = performance.now();
    runners.leave(0);
    const [owner, id] = await replied.promise;
    const elapsedMs = performance.now() - leftAt;
    runners.leave(1);

    expect([owner, id]).toEqual([1, 1]);
    expect(elapsedMs).toBeLessThan(5000);
  });

  test("cancelling a task that stops cooperatively keeps the warm worker alive for the next task", async () => {
    const dir = scratch.make();
    const workerFile = join(dir, "coop-worker.ts");
    writeFileSync(workerFile, COOPERATIVE_WORKER);
    const waiting = Promise.withResolvers<void>();
    const replied = Promise.withResolvers<readonly [number, TaskReply]>();
    const replies: Array<number> = [];

    const runners = startRunners(1, {
      workerUrl: pathToFileURL(workerFile).href,
      onRead: (_owner, path) => {
        if (path === "waiting") {
          waiting.resolve();
        }
      },
      onReply: (queued, reply) => {
        replies.push(queued.id);
        replied.resolve([queued.id, reply]);
      },
    });
    runners.provide({
      id: "/fixture/spin.oracle.test.ts",
      file: "/fixture/spin.oracle.test.ts",
      code: "(async function () {})",
      installed: [],
    });

    runners.add(copyTask(0, 1, 1, 30_000));
    runners.add(copyTask(0, 2, 2, 5000));
    await waiting.promise;

    runners.cancel(0, 1);
    const [repliedId, reply] = await replied.promise;
    runners.leave(0);

    expect(repliedId).toBe(2);
    expect(replies).toEqual([2]);
    expect(reply.kind).toBe("finished");
    expect(reply.kind === "finished" ? reply.copy.output : "").toBe("2");
  });
});

describe("the time that a runner reports", () => {
  test("includes tasks that a cancellation or a time limit ended", async () => {
    const dir = scratch.make();
    const workerFile = join(dir, "spin-worker.ts");
    writeFileSync(workerFile, SPIN_WORKER);
    const spinning = Promise.withResolvers<void>();
    const ended = Promise.withResolvers<void>();
    const spent: Array<readonly [id: number, isTimed: boolean]> = [];
    const runners = startRunners(1, {
      workerUrl: pathToFileURL(workerFile).href,
      onRead: () => {
        spinning.resolve();
      },
      onReply: ({ id }) => {
        if (id === 3) {
          ended.resolve();
        }
      },
      onSpent: ({ id }, { spent: time }) => {
        spent.push([id, time !== undefined && time.wallMs > 0 && time.cpuMs > 0]);
      },
    });
    runners.provide({
      id: "/fixture/spin.oracle.test.ts",
      file: "/fixture/spin.oracle.test.ts",
      code: "(async function () {})",
      installed: [],
    });

    runners.add(copyTask(0, 1, 1, 30_000));
    await spinning.promise;
    runners.cancel(0, 1);
    runners.add(copyTask(0, 2, 1, 100));
    runners.add(copyTask(0, 3, 2, 5000));
    await ended.promise;
    runners.leave(0);

    expect(spent).toEqual([
      [1, true],
      [2, true],
      [3, false],
    ]);
  });
});

describe("runner turns", () => {
  test("an exclusive task waits for the running tasks, and the tasks that wait for it run after it", async () => {
    const dir = scratch.make();
    const workerFile = join(dir, "coop-worker.ts");
    writeFileSync(workerFile, COOPERATIVE_WORKER);
    const waiting = Promise.withResolvers<void>();
    const ended = Promise.withResolvers<void>();
    const replies: Array<number> = [];
    const runners = startRunners(2, {
      workerUrl: pathToFileURL(workerFile).href,
      onRead: () => {
        waiting.resolve();
      },
      onReply: ({ id }) => {
        replies.push(id);
        if (id === 2) {
          runners.add(copyTask(0, 3, 2, 5000));
          runners.add({ ...copyTask(0, 4, 2, 5000), isExclusive: true });
        } else if (id === 4) {
          ended.resolve();
        }
      },
    });
    runners.provide({
      id: "/fixture/spin.oracle.test.ts",
      file: "/fixture/spin.oracle.test.ts",
      code: "(async function () {})",
      installed: [],
    });

    runners.add(copyTask(0, 1, 1, 30_000));
    await waiting.promise;
    runners.add({ ...copyTask(0, 2, 2, 5000), isExclusive: true });
    runners.add(copyTask(0, 5, 2, 5000));
    runners.cancel(0, 1);
    await ended.promise;
    runners.leave(0);

    expect(replies).toEqual([5, 2, 3, 4]);
  });
});
