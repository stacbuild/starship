import { Function } from "effect";
export type Spent = { readonly wallMs: number; readonly cpuMs: number };

const MICROSECONDS = 1000;

const monotonic = performance.now.bind(performance);
const threadCpu = process.threadCpuUsage.bind(process);

export const NOTHING_SPENT: Spent = { wallMs: 0, cpuMs: 0 };

const threadNow = (): Spent => {
  const { user, system } = threadCpu();
  return { wallMs: monotonic(), cpuMs: (user + system) / MICROSECONDS };
};

export const plus: {
  (b: Spent): (a: Spent) => Spent;
  (a: Spent, b: Spent): Spent;
} = Function.dual(2, (a: Spent, b: Spent): Spent => ({
  wallMs: a.wallMs + b.wallMs,
  cpuMs: a.cpuMs + b.cpuMs,
}));

export const minus: {
  (b: Spent): (a: Spent) => Spent;
  (a: Spent, b: Spent): Spent;
} = Function.dual(2, (a: Spent, b: Spent): Spent => ({
  wallMs: a.wallMs - b.wallMs,
  cpuMs: a.cpuMs - b.cpuMs,
}));

export const startMeter = (): (() => Spent) => {
  const began = threadNow();
  return () => minus(threadNow(), began);
};
