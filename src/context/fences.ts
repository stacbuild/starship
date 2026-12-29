import { Array, Option, String } from "effect";

export function stripFencedCodeBlocks(markdown: string): string {
  const lines = String.split(markdown, "\n");
  const out: Array<string> = [];
  let fenceChar: string | undefined;
  let fenceLen = 0;

  for (const line of lines) {
    const trimmed = String.trimStart(line);
    if (fenceChar === undefined) {
      const open = Option.getOrNull(String.match(/^(`{3,}|~{3,})/)(trimmed));
      if (open !== null && open[1] !== undefined) {
        fenceChar = open[1][0];
        fenceLen = open[1].length;
        continue;
      }
      out.push(line);
    } else {
      const closePattern = fenceChar === "`" ? /^`+\s*$/ : /^~+\s*$/;
      if (closePattern.test(trimmed) && String.trim(trimmed).length >= fenceLen) {
        fenceChar = undefined;
        fenceLen = 0;
      }
    }
  }
  return Array.join(out, "\n");
}
