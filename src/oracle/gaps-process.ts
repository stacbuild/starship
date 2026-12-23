export type OracleIo = {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
};

export type OracleSignal = "SIGINT" | "SIGTERM";

export type OracleSignals = {
  readonly on: (signal: OracleSignal, listener: () => void) => void;
  readonly off: (signal: OracleSignal, listener: () => void) => void;
};

type Child = { kill(signal: OracleSignal): void };

export type SignalRelay = {
  readonly received: () => OracleSignal | undefined;
  readonly track: (child: Child) => () => void;
};

export type Spawned = {
  readonly code: number | undefined;
  readonly error: string | undefined;
};

export type LineHandler = (write: (text: string) => void) => (line: string) => void;

type GapsRun = {
  readonly command: ReadonlyArray<string>;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly relay: SignalRelay;
  readonly io: OracleIo;
  readonly onLine: LineHandler;
};

const SIGNALS: ReadonlyArray<OracleSignal> = ["SIGINT", "SIGTERM"];

export const processIo: OracleIo = {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
};

export const processSignals: OracleSignals = {
  on: (signal, listener) => {
    process.on(signal, listener);
  },
  off: (signal, listener) => {
    process.off(signal, listener);
  },
};

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function pumpLines(
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void,
): Promise<void> {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of stream) {
    pending += decoder.decode(chunk, { stream: true });
    let newline = pending.indexOf("\n");
    while (newline !== -1) {
      onLine(pending.slice(0, newline));
      pending = pending.slice(newline + 1);
      newline = pending.indexOf("\n");
    }
  }
  pending += decoder.decode();
  if (pending.length > 0) {
    onLine(pending);
  }
}

export async function spawnGaps({
  command,
  cwd,
  env,
  relay,
  io,
  onLine,
}: GapsRun): Promise<Spawned> {
  try {
    const child = Bun.spawn([...command], {
      cwd,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const untrack = relay.track(child);
    try {
      await Promise.all([
        pumpLines(child.stdout, onLine(io.stdout)),
        pumpLines(child.stderr, onLine(io.stderr)),
      ]);
      return { code: await child.exited, error: undefined };
    } finally {
      untrack();
    }
  } catch (error) {
    return {
      code: undefined,
      error: `could not start oracle-gaps under ${command[0] ?? "node"}: ${describeError(error)}`,
    };
  }
}

export function createRelay(
  signals: OracleSignals,
): SignalRelay & { readonly dispose: () => void } {
  let received: OracleSignal | undefined;
  const children = new Set<Child>();
  const listeners = SIGNALS.map((signal) => {
    const listener = (): void => {
      received ??= signal;
      for (const child of children) {
        child.kill(signal);
      }
    };
    signals.on(signal, listener);
    return { signal, listener };
  });
  return {
    received: () => received,
    track: (child) => {
      children.add(child);
      if (received !== undefined) {
        child.kill(received);
      }
      return () => {
        children.delete(child);
      };
    },
    dispose: () => {
      for (const { signal, listener } of listeners) {
        signals.off(signal, listener);
      }
    },
  };
}
