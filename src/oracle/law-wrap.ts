import { Array, Function, String } from "effect";
export const BULLET = "- ";

const BULLET_CONTINUATION = "  ";

export const wrapWords: {
  (width: number): (text: string) => ReadonlyArray<string>;
  (text: string, width: number): ReadonlyArray<string>;
} = Function.dual(2, (text: string, width: number): ReadonlyArray<string> => {
  const lines: Array<string> = [];
  let current = "";
  for (const word of String.split(text, " ")) {
    if (current.length === 0) {
      current = word;
    } else if (current.length + 1 + word.length <= width) {
      current = `${current} ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current.length > 0) {
    lines.push(current);
  }
  return lines;
});

export const wrapLawText: {
  (width: number): (text: string) => ReadonlyArray<string>;
  (text: string, width: number): ReadonlyArray<string>;
} = Function.dual(2, (text: string, width: number): ReadonlyArray<string> =>
  Array.flatMap(String.split(text, "\n"), (line) => {
    if (line.length === 0) {
      return [""];
    }
    return String.startsWith(BULLET)(line)
      ? Array.map(
          wrapWords(String.slice(BULLET.length)(line), width - BULLET.length),
          (part, index) => `${index === 0 ? BULLET : BULLET_CONTINUATION}${part}`,
        )
      : wrapWords(line, width);
  }),
);
