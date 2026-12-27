import type { AstComment } from "./ast.ts";

const LINE_BREAK = /\r\n|[\r\n\u2028\u2029]/;

function blankComment(lines: Array<string>, comment: AstComment): void {
  const { start, end } = comment.loc;
  for (let line = start.line; line <= end.line; line++) {
    const text = lines[line - 1] ?? "";
    const from = line === start.line ? start.column : 0;
    const to = line === end.line ? end.column : text.length;
    lines[line - 1] =
      `${text.slice(0, from)}${" ".repeat(Math.max(0, to - from))}${text.slice(to)}`;
  }
}

export function codeLineNumbers(
  text: string,
  comments: ReadonlyArray<AstComment>,
): ReadonlyArray<number> {
  const lines = text.split(LINE_BREAK);
  for (const comment of comments) {
    blankComment(lines, comment);
  }
  return lines.flatMap((line, index) => (line.trim() === "" ? [] : [index + 1]));
}
