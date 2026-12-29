import { Array } from "effect";
import { describe, expect, test } from "bun:test";
import type { SharedCounters, Task } from "./messages.ts";
import type { QueuedTask, RunnerState } from "./scheduler.ts";
import { createScheduler } from "./scheduler.ts";
import { claimTest, newSharedRun } from "./shared-run.ts";

const LIMIT = { ms: 1000, cause: "out of time" };
const TESTS = 10;

let ids = 0;

const queued = (task: Task, cost: number): QueuedTask => {
  ids += 1;
  return { package: 0, id: ids, cost, limit: LIMIT, task };
};

const share = (bundle: string, isFirst: boolean, counters: SharedCounters): Task => ({
  kind: "share",
  file: bundle,
  bundle,
  isFirst,
  counters,
});

const whole = (bundle: string): Task => ({
  kind: "whole",
  file: bundle,
  bundle,
  select: null,
  records: true,
});

const search = (bundle: string): Task => ({
  kind: "search",
  file: bundle,
  bundle,
  mutants: [],
  tries: 1,
  until: Infinity,
  checksWork: false,
  callBudget: 1,
  horizon: 1,
});

const runnerWith = (...bundles: ReadonlyArray<string>): RunnerState => ({
  bundles: new Set(bundles),
  running: undefined,
});

const busyWith = (task: QueuedTask): RunnerState => ({
  bundles: new Set([task.task.bundle]),
  running: { queued: task, since: 0 },
});

const scheduled = (...tasks: ReadonlyArray<QueuedTask>) => {
  const scheduler = createScheduler();
  for (const task of tasks) {
    scheduler.add(task);
  }
  const chosenBy = (runner: RunnerState, others: ReadonlyArray<RunnerState> = [], now = 0) => {
    const choice = scheduler.choose(runner, [runner, ...others], now);
    return choice.kind === "run" ? choice.queued.id : choice;
  };
  return { ...scheduler, chosenBy };
};

describe("the engine's queue", () => {
  test("starts the unmutated run of every file first, the largest file before the others", () => {
    const small = queued(share("small", true, newSharedRun()), 1);
    const large = queued(share("large", true, newSharedRun()), 9);
    const later = queued(search("large"), 100);
    const { chosenBy } = scheduled(later, small, large);
    const runner = runnerWith();
    expect(Array.map([1, 2, 3, 4], () => chosenBy(runner))).toEqual([
      large.id,
      small.id,
      later.id,
      { kind: "nothing" },
    ]);
  });

  test("lets a runner join a shared run only once its tests are known and it lasts long enough", () => {
    const counters = newSharedRun();
    const first = queued(share("file", true, counters), 1);
    const helper = queued(share("file", false, counters), 1);
    const { chosenBy, removeNeedlessShares } = scheduled(helper);
    const busy: RunnerState = { bundles: new Set(["file"]), running: { queued: first, since: 0 } };
    expect(chosenBy(runnerWith(), [busy], 500)).toEqual({ kind: "nothing" });
    claimTest(counters, TESTS);
    expect(chosenBy(runnerWith(), [busy], 10)).toMatchObject({ kind: "wait" });
    expect(removeNeedlessShares()).toEqual([]);
    expect(chosenBy(runnerWith(), [busy], 500)).toBe(helper.id);
  });

  test("drops the places in a shared run that has too few tests left", () => {
    const counters = newSharedRun();
    const helper = queued(share("file", false, counters), 1);
    const { removeNeedlessShares } = scheduled(helper);
    for (let taken = 0; taken < TESTS; taken += 1) {
      claimTest(counters, TESTS);
    }
    expect(removeNeedlessShares()).toEqual([helper]);
  });

  test("keeps a runner on the file it has open, and takes up another file only for enough work", () => {
    const own = queued(search("own"), 5);
    const held = queued(search("held"), 20);
    const long = queued(search("long"), 500);
    const { chosenBy } = scheduled(held, long, own);
    const others = [runnerWith("held"), runnerWith("long")];
    const runner = runnerWith("own");
    expect(chosenBy(runner, others)).toBe(own.id);
    expect(chosenBy(runner, others)).toBe(long.id);
    expect(chosenBy(runner, others)).toMatchObject({ kind: "wait" });
    expect(chosenBy(runnerWith("held"))).toBe(held.id);
  });

  test("takes up a small task once the runners with its file have been busy for long", () => {
    const small = queued(search("held"), 5);
    const endless = queued(search("held"), 1);
    const { chosenBy } = scheduled(small);
    const stuck: RunnerState = {
      bundles: new Set(["held"]),
      running: { queued: endless, since: 0 },
    };
    expect(chosenBy(runnerWith(), [stuck], 10)).toMatchObject({ kind: "wait" });
    expect(chosenBy(runnerWith(), [stuck], 500)).toBe(small.id);
  });

  test("puts the whole run of a long file before the searches in other files", () => {
    const counters = newSharedRun();
    const shared = queued(share("long", true, counters), 1);
    const reference = queued(whole("long"), 200);
    const other = queued(search("other"), 900);
    const scheduler = scheduled(other, reference);
    scheduler.finished(shared, 300);
    expect(scheduler.chosenBy(runnerWith("other"))).toBe(reference.id);
  });

  test("starts an exclusive task only when every other task has ended, and nothing beside it", () => {
    const ordinary = queued(search("file"), 1);
    const alone = { ...queued(search("file"), 9), isExclusive: true };
    const late = queued(search("file"), 1);
    const { add, chosenBy } = scheduled(alone, ordinary);
    const idle = runnerWith("file");
    expect(chosenBy(idle)).toBe(ordinary.id);
    expect(chosenBy(idle, [busyWith(ordinary)], 500)).toEqual({ kind: "nothing" });
    expect(chosenBy(idle)).toBe(alone.id);
    add(late);
    expect(chosenBy(idle, [busyWith(alone)], 500)).toEqual({ kind: "nothing" });
    expect(chosenBy(idle)).toBe(late.id);
  });

  test("removes the tasks of a cancelled check", () => {
    const kept = queued(search("file"), 1);
    const gone = queued(search("file"), 2);
    const { chosenBy, remove } = scheduled(kept, gone);
    expect(remove(({ id }) => id === gone.id)).toEqual([gone]);
    expect([chosenBy(runnerWith()), chosenBy(runnerWith())]).toEqual([
      kept.id,
      { kind: "nothing" },
    ]);
  });
});
