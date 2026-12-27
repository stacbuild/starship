export const PATH_PARAM = "\u0000";

const ORIGIN = /^[a-z][\d+.a-z-]*:\/\/[^/]*/i;

const DYNAMIC_PREFIX = new RegExp(`^(?:${PATH_PARAM}+|\\*\\*)(?=/)`);

function pathSegments(path: string): ReadonlyArray<string> | undefined {
  const bare = path.split(/[?#]/)[0] ?? "";
  const rooted = bare.replace(ORIGIN, "").replace(DYNAMIC_PREFIX, "");
  if (!rooted.startsWith("/")) {
    return undefined;
  }
  return rooted.replace(/\/+$/, "").split("/").slice(1);
}

function routeSegments(path: string): ReadonlyArray<string> | undefined {
  return pathSegments(path)
    ?.filter((segment) => !segment.startsWith("_") && !/^\(.*\)$/.test(segment))
    .map((segment) => (segment.length > 1 ? segment.replace(/_$/, "") : segment));
}

const isSplat = (segment: string): boolean => segment === "$" || segment === "*";

const isParam = (segment: string): boolean =>
  segment.length > 1 && (segment.startsWith(":") || segment.startsWith("$"));

function segmentsMatch(target: ReadonlyArray<string>, used: ReadonlyArray<string>): boolean {
  for (const [index, segment] of target.entries()) {
    if (isSplat(segment) && index === target.length - 1) {
      return used.length >= index;
    }
    const actual = used[index];
    if (actual === undefined || !(isParam(segment) ? actual.length > 0 : actual === segment)) {
      return false;
    }
  }
  return used.length === target.length;
}

export const isPath = (text: string): boolean => pathSegments(text) !== undefined;

export function routeCovered(target: string, strings: ReadonlySet<string>): boolean {
  const wanted = routeSegments(target);
  return (
    wanted !== undefined &&
    [...strings].some((text) => {
      const used = pathSegments(text);
      return used !== undefined && segmentsMatch(wanted, used);
    })
  );
}

export type HttpRequest = {
  readonly method: string | undefined;
  readonly path: string;
};

type Endpoint = {
  readonly method: string | undefined;
  readonly path: string;
};

function pathMatches(target: string, path: string): boolean {
  const wanted = pathSegments(target);
  const used = pathSegments(path);
  return wanted !== undefined && used !== undefined && segmentsMatch(wanted, used);
}

export function requestCovers(
  endpoint: Endpoint,
  request: HttpRequest,
  endpoints: ReadonlyArray<Endpoint>,
): boolean {
  if (!pathMatches(endpoint.path, request.path)) {
    return false;
  }
  return (
    endpoint.method === undefined ||
    request.method === endpoint.method ||
    (request.method === undefined &&
      endpoints.every(
        ({ method, path }) => method === endpoint.method || !pathMatches(path, request.path),
      ))
  );
}
