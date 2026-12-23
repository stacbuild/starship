import { join } from "node:path";
import { escapeControls, streamLine } from "@tanstack/oracles/oracle-gaps/stream.mjs";

export type Stream = {
  readonly log: (line: string) => void;
  readonly logAfterBaseline: (line: string) => void;
  readonly logBaseline: (lines: ReadonlyArray<string>) => void;
  readonly text: () => string;
};

export const logNote = (out: string): string =>
  streamLine("note", `log ${escapeControls(join(out, "stream.log"))}`);

export const createStream = (): Stream => {
  const lines: Array<string> = [];
  const held: Array<string> = [];
  let isHolding = true;
  return {
    log: (line) => {
      lines.push(line);
    },
    logAfterBaseline: (line) => {
      (isHolding ? held : lines).push(line);
    },
    logBaseline: (baseline) => {
      isHolding = false;
      lines.push(...baseline, ...held);
    },
    text: () => `${lines.join("\n")}\n`,
  };
};
