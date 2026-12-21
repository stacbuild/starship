export function pathSegments(path: string): ReadonlyArray<string> {
  return path
    .replaceAll("\\", "/")
    .split("/")
    .filter((segment) => segment !== "" && segment !== ".");
}

const GLOB_SPECIAL = /[.+^${}()|[\]\\*?]/g;

function segmentSource(pattern: string): string {
  return pattern.replaceAll(GLOB_SPECIAL, (char) =>
    char === "*" ? "[^/]*" : char === "?" ? "[^/]" : `\\${char}`,
  );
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

export function matchGlob(pattern: string, path: string): boolean {
  return matchSegments(pathSegments(pattern), pathSegments(path));
}

export function matchGlobWithin(pattern: string, path: string): boolean {
  return matchSegments([...pathSegments(pattern), "**"], pathSegments(path));
}

function charsCover(q: string, p: string): boolean {
  if (q === "") {
    return p === "";
  }
  const head = q.charAt(0);
  if (head === "*") {
    return charsCover(q.slice(1), p) || (p !== "" && charsCover(q, p.slice(1)));
  }
  const first = p.charAt(0);
  return (
    p !== "" &&
    (head === "?" ? first !== "*" : head === first) &&
    charsCover(q.slice(1), p.slice(1))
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

export function globCovers(q: string, p: string): boolean {
  return segmentsCover(pathSegments(q), pathSegments(p));
}
