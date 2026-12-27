export const BULLET = "- ";

const BULLET_CONTINUATION = "  ";

export function wrapWords(text: string, width: number): ReadonlyArray<string> {
  const lines: Array<string> = [];
  let current = "";
  for (const word of text.split(" ")) {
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
}

export function wrapLawText(text: string, width: number): ReadonlyArray<string> {
  return text.split("\n").flatMap((line) => {
    if (line.length === 0) {
      return [""];
    }
    return line.startsWith(BULLET)
      ? wrapWords(line.slice(BULLET.length), width - BULLET.length).map(
          (part, index) => `${index === 0 ? BULLET : BULLET_CONTINUATION}${part}`,
        )
      : wrapWords(line, width);
  });
}
