import { Array, Function, String } from "effect";
export const PATH_PARAM = "\u0000";

const ORIGIN = /^[a-z][\d+.a-z-]*:\/\/[^/]*/i;

const DYNAMIC_PREFIX = new RegExp(`^(?:${PATH_PARAM}+|\\*\\*)(?=/)`);

function pathSegments(path: string): ReadonlyArray<string> | undefined {
  const bare = String.split(path, /[?#]/)[0] ?? "";
  const rooted = String.replace(DYNAMIC_PREFIX, "")(String.replace(ORIGIN, "")(bare));
  if (!String.startsWith("/")(rooted)) {
    return undefined;
  }
  return String.split(String.replace(/\/+$/, "")(rooted), "/").slice(1);
}

function routeSegments(path: string): ReadonlyArray<string> | undefined {
  const segments = pathSegments(path);
  return segments === undefined
    ? undefined
    : Array.map(
        Array.filter(
          segments,
          (segment) => !String.startsWith("_")(segment) && !/^\(.*\)$/.test(segment),
        ),
        (segment) => (segment.length > 1 ? String.replace(/_$/, "")(segment) : segment),
      );
}

const isSplat = (segment: string): boolean => segment === "$" || segment === "*";

const isParam = (segment: string): boolean =>
  segment.length > 1 && (String.startsWith(":")(segment) || String.startsWith("$")(segment));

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

export const routeCovered: {
  (strings: ReadonlySet<string>): (target: string) => boolean;
  (target: string, strings: ReadonlySet<string>): boolean;
} = Function.dual(2, (target: string, strings: ReadonlySet<string>): boolean => {
  const wanted = routeSegments(target);
  return (
    wanted !== undefined &&
    Array.some([...strings], (text) => {
      const used = pathSegments(text);
      return used !== undefined && segmentsMatch(wanted, used);
    })
  );
});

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

export const requestCovers: {
  (request: HttpRequest, endpoints: ReadonlyArray<Endpoint>): (endpoint: Endpoint) => boolean;
  (endpoint: Endpoint, request: HttpRequest, endpoints: ReadonlyArray<Endpoint>): boolean;
} = Function.dual(
  3,
  (endpoint: Endpoint, request: HttpRequest, endpoints: ReadonlyArray<Endpoint>): boolean => {
    if (!pathMatches(endpoint.path, request.path)) {
      return false;
    }
    return (
      endpoint.method === undefined ||
      request.method === endpoint.method ||
      (request.method === undefined &&
        Array.every(
          endpoints,
          ({ method, path }) => method === endpoint.method || !pathMatches(path, request.path),
        ))
    );
  },
);
