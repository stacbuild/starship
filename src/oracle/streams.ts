import { Function, Option, String } from "effect";
export type OracleIo = {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
};

export const processIo: OracleIo = {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
};

export function describeError(error: unknown): string {
  return error instanceof Error ? error.message : globalThis.String(error);
}

export const pumpLines: {
  (onLine: (line: string) => void): (stream: ReadableStream<Uint8Array>) => Promise<void>;
  (stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void>;
} = Function.dual(
  2,
  async (stream: ReadableStream<Uint8Array>, onLine: (line: string) => void): Promise<void> => {
    const decoder = new TextDecoder();
    let pending = "";
    for await (const chunk of stream) {
      pending += decoder.decode(chunk, { stream: true });
      let newline = Option.getOrElse(String.indexOf("\n")(pending), () => -1);
      while (newline !== -1) {
        onLine(String.slice(0, newline)(pending));
        pending = String.slice(newline + 1)(pending);
        newline = Option.getOrElse(String.indexOf("\n")(pending), () => -1);
      }
    }
    pending += decoder.decode();
    if (pending.length > 0) {
      onLine(pending);
    }
  },
);
