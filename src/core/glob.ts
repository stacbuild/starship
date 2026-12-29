import { Array, Function, Option, String } from "effect";
export function pathSegments(path: string): ReadonlyArray<string> {
  return Array.filter(
    String.split(String.replaceAll("\\", "/")(path), "/"),
    (segment) => segment !== "" && segment !== ".",
  );
}

const GLOB_SPECIAL = /[.+^${}()|[\]\\*?]/;

function segmentSource(pattern: string): string {
  let source = "";
  for (const char of pattern) {
    source +=
      char === "*" ? "[^/]*" : char === "?" ? "[^/]" : GLOB_SPECIAL.test(char) ? `\\${char}` : char;
  }
  return source;
}

function matchSegment(pattern: string, segment: string): boolean {
  return new RegExp(`^${segmentSource(pattern)}$`).test(segment);
}

function matchSegments(pattern: ReadonlyArray<string>, path: ReadonlyArray<string>): boolean {
  const [head, ...rest] = pattern;
  if (head === undefined) {
    return path.length === 0;
  }
  if (head === "**") {
    return matchSegments(rest, path) || (path.length > 0 && matchSegments(pattern, path.slice(1)));
  }
  const [first, ...tail] = path;
  return first !== undefined && matchSegment(head, first) && matchSegments(rest, tail);
}

export const matchGlob: {
  (path: string): (pattern: string) => boolean;
  (pattern: string, path: string): boolean;
} = Function.dual(2, (pattern: string, path: string): boolean =>
  matchSegments(pathSegments(pattern), pathSegments(path)),
);

export const matchGlobWithin: {
  (path: string): (pattern: string) => boolean;
  (pattern: string, path: string): boolean;
} = Function.dual(2, (pattern: string, path: string): boolean =>
  matchSegments([...pathSegments(pattern), "**"], pathSegments(path)),
);

function charsCover(q: string, p: string): boolean {
  if (q === "") {
    return p === "";
  }
  const head = Option.getOrUndefined(String.charAt(0)(q));
  if (head === "*") {
    return charsCover(String.slice(1)(q), p) || (p !== "" && charsCover(q, String.slice(1)(p)));
  }
  const first = Option.getOrUndefined(String.charAt(0)(p));
  return (
    p !== "" &&
    (head === "?" ? first !== "*" : head === first) &&
    charsCover(String.slice(1)(q), String.slice(1)(p))
  );
}

function segmentsCover(q: ReadonlyArray<string>, p: ReadonlyArray<string>): boolean {
  const [qHead, ...qRest] = q;
  if (qHead === undefined) {
    return true;
  }
  const [pHead, ...pRest] = p;
  if (qHead === "**") {
    return segmentsCover(qRest, p) || (pHead !== undefined && segmentsCover(q, pRest));
  }
  return (
    pHead !== undefined && pHead !== "**" && charsCover(qHead, pHead) && segmentsCover(qRest, pRest)
  );
}

export const globCovers: {
  (p: string): (q: string) => boolean;
  (q: string, p: string): boolean;
} = Function.dual(2, (q: string, p: string): boolean =>
  segmentsCover(pathSegments(q), pathSegments(p)),
);
