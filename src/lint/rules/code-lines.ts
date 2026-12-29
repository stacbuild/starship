import { Array, Function, String } from "effect";
import type { AstComment } from "./ast.ts";

const LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/;

function blankComment(lines: Array<string>, comment: AstComment): void {
  const { start, end } = comment.loc;
  for (let line = start.line; line <= end.line; line++) {
    const text = lines[line - 1] ?? "";
    const from = line === start.line ? start.column : 0;
    const to = line === end.line ? end.column : text.length;
    lines[line - 1] =
      `${String.slice(0, from)(text)}${String.repeat(Math.max(0, to - from))(" ")}${String.slice(to)(text)}`;
  }
}

export const codeLineNumbers: {
  (comments: ReadonlyArray<AstComment>): (text: string) => ReadonlyArray<number>;
  (text: string, comments: ReadonlyArray<AstComment>): ReadonlyArray<number>;
} = Function.dual(2, (text: string, comments: ReadonlyArray<AstComment>): ReadonlyArray<number> => {
  const lines = String.split(text, LINE_BREAK);
  for (const comment of comments) {
    blankComment(lines, comment);
  }
  return Array.flatMap(lines, (line, index) => (String.trim(line) === "" ? [] : [index + 1]));
});
