import { String } from "effect";

type Stored = {
  readonly url: string;
  readonly keys: () => ReadonlyArray<string>;
  readonly requests: () => ReadonlyArray<string>;
  readonly replaceAll: (bytes: Uint8Array) => void;
  readonly stop: () => Promise<void>;
};

export const REMOTE_TOKEN = "a token";

export const startRemoteCache = (failure?: number): Stored => {
  const artifacts = new Map<string, Uint8Array>();
  const requests: Array<string> = [];
  const server = Bun.serve({
    port: 0,
    routes: {
      "/v8/artifacts/:key": async (request) => {
        const { key } = request.params;
        const team = new URL(request.url).searchParams.get("slug");
        requests.push(`${request.method} ${team}`);
        const userAgent = request.headers.get("User-Agent");
        if (userAgent === null || !String.includes("turbo")(userAgent)) {
          return new Response("Not Found", { status: 404 });
        }
        if (
          failure !== undefined ||
          request.headers.get("Authorization") !== `Bearer ${REMOTE_TOKEN}`
        ) {
          return new Response("refused", { status: failure ?? 403 });
        }
        if (request.method === "PUT") {
          const bytes = await request.bytes();
          if (artifacts.has(key)) {
            return new Response("Conflict", { status: 409 });
          }
          artifacts.set(key, bytes);
          return new Response(null, { status: 201 });
        }
        const found = artifacts.get(key);
        return found === undefined
          ? new Response("Not Found", { status: 404 })
          : new Response(found);
      },
    },
  });
  return {
    url: server.url.href,
    keys: () => [...artifacts.keys()],
    requests: () => requests.splice(0),
    replaceAll: (bytes) => {
      for (const key of artifacts.keys()) {
        artifacts.set(key, bytes);
      }
    },
    stop: () => server.stop(true),
  };
};

export const NO_REMOTE_ENV = {
  TURBO_API: "",
  TURBO_CACHE: "",
  TURBO_FORCE: "",
  TURBO_REMOTE_CACHE_READ_ONLY: "",
  TURBO_REMOTE_CACHE_SIGNATURE_KEY: "",
  TURBO_TEAM: "",
  TURBO_TEAMID: "",
  TURBO_TOKEN: "",
} as const;

export const remoteEnv = (url: string) => ({
  ...NO_REMOTE_ENV,
  TURBO_API: url,
  TURBO_TOKEN: REMOTE_TOKEN,
  TURBO_TEAM: "acme",
});
