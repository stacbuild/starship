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
