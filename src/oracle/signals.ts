import { Array } from "effect";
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

const SIGNALS: ReadonlyArray<OracleSignal> = ["SIGINT", "SIGTERM"];

export const processSignals: OracleSignals = {
  on: (signal, listener) => {
    process.on(signal, listener);
  },
  off: (signal, listener) => {
    process.off(signal, listener);
  },
};

export function createRelay(
  signals: OracleSignals,
): SignalRelay & { readonly dispose: () => void } {
  let received: OracleSignal | undefined;
  const children = new Set<Child>();
  const listeners = Array.map(SIGNALS, (signal) => {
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
