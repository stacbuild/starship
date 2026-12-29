import { Array, Function } from "effect";

const ESCALATE_MS = 5000;

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const KILL_GROUP_WHEN_STDIN_CLOSES = 'cat >/dev/null; kill -KILL -"$1" 2>/dev/null';

type Finished = { readonly status: number; readonly overLimit: boolean };

const killGroup = (group: number, signal: NodeJS.Signals = "SIGKILL"): void => {
  try {
    process.kill(-group, signal);
  } catch {
    return;
  }
};

export const runWithin: {
  (
    limitMs: number,
    env: Record<string, string | undefined>,
    escalateMs?: number,
  ): (command: Array<string>) => Promise<Finished>;
  (
    command: Array<string>,
    limitMs: number,
    env: Record<string, string | undefined>,
    escalateMs?: number,
  ): Promise<Finished>;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  async (
    command: Array<string>,
    limitMs: number,
    env: Record<string, string | undefined>,
    escalateMs: number = ESCALATE_MS,
  ): Promise<Finished> => {
    let group: number | undefined;
    let pendingSignal: NodeJS.Signals | undefined;
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const forward = (signal: NodeJS.Signals): void => {
      if (group === undefined) {
        pendingSignal = signal;
        return;
      }
      const pid = group;
      killGroup(pid, signal);
      escalation ??= setTimeout(() => killGroup(pid), escalateMs);
    };
    for (const signal of SIGNALS) {
      process.on(signal, forward);
    }
    try {
      const child = Bun.spawn(command, {
        env,
        detached: true,
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
      });
      group = child.pid;
      const supervisor = Bun.spawn(
        ["/bin/sh", "-c", KILL_GROUP_WHEN_STDIN_CLOSES, "supervisor", String(child.pid)],
        { detached: true, stdin: "pipe", stdout: "ignore", stderr: "ignore" },
      );
      let overLimit = false;
      const limit = setTimeout(() => {
        overLimit = true;
        killGroup(child.pid);
      }, limitMs);
      if (pendingSignal !== undefined) {
        forward(pendingSignal);
      }
      try {
        const status = await child.exited;
        return { status, overLimit };
      } finally {
        clearTimeout(limit);
        killGroup(child.pid);
        void supervisor.stdin.end();
        await supervisor.exited;
      }
    } finally {
      clearTimeout(escalation);
      if (group !== undefined) {
        killGroup(group);
      }
      for (const signal of SIGNALS) {
        process.off(signal, forward);
      }
    }
  },
);
