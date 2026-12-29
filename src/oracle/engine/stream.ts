import { Array } from "effect";
import { join } from "node:path";
import { escapeControls, streamLine } from "@tanstack/oracles/oracle-gaps/stream.mjs";

export type Stream = {
  readonly log: (line: string) => void;
  readonly text: () => string;
};

export const logNote = (out: string): string =>
  streamLine("note", `log ${escapeControls(join(out, "stream.log"))}`);

export const createStream = (): Stream => {
  const lines: Array<string> = [];
  return {
    log: (line) => {
      lines.push(line);
    },
    text: () => `${Array.join(lines, "\n")}\n`,
  };
};
