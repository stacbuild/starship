import { Array, Record } from "effect";
type Finished = () => void;

let written: Array<string> = [];

const write = (
  chunk: string | Uint8Array,
  encoding?: BufferEncoding | Finished,
  finished?: Finished,
): boolean => {
  written.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString());
  const done = typeof encoding === "function" ? encoding : finished;
  done?.();
  return true;
};

const ignore = (): void => undefined;

const originalConsole = globalThis.console;

const quietConsole = (): Console => {
  const methods = Array.filter(Record.keys(originalConsole), (name) => /^[a-z]/.test(name));
  return {
    ...originalConsole,
    ...Record.fromEntries(Array.map(methods, (name) => [name, ignore])),
  };
};

export const captureOutput = (): void => {
  written = [];
  process.stdout.write = write;
  process.stderr.write = write;
  globalThis.console = quietConsole();
};

export const capturedOutput = (): string => Array.join(written, "");
