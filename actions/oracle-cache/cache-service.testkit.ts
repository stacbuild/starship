import { Array, Result, Schema, String } from "effect";

type Entry = {
  readonly key: string;
  readonly version: string;
  readonly chunks: Array<Uint8Array>;
};

type CacheService = {
  readonly url: string;
  readonly keys: () => ReadonlyArray<string>;
  readonly stop: () => Promise<void>;
};

const API = "/_apis/artifactcache";

const Reservation = Schema.Struct({ key: Schema.String, version: Schema.String });

const decodeReservation = Schema.decodeUnknownResult(Reservation);

const reservationIn = (input: unknown) => Result.getOrThrow(decodeReservation(input));

export const startCacheService = (): CacheService => {
  const entries = new Map<number, Entry>();

  const find = (keys: ReadonlyArray<string>, version: string): number | undefined => {
    const newestFirst = Array.reverse([...entries.entries()]);
    const matches = Array.flatMap(keys, (key) =>
      Array.filter(
        newestFirst,
        ([, entry]) => entry.version === version && String.startsWith(key)(entry.key),
      ),
    );
    return matches[0]?.[0];
  };

  const server = Bun.serve({
    port: 0,
    routes: {
      [`${API}/cache`]: (request) => {
        const { origin, searchParams } = new URL(request.url);
        const id = find(
          String.split(searchParams.get("keys") ?? "", ","),
          searchParams.get("version") ?? "",
        );
        return id === undefined
          ? new Response(null, { status: 204 })
          : Response.json({
              cacheKey: entries.get(id)?.key,
              archiveLocation: `${origin}/archives/${id}`,
            });
      },
      [`${API}/caches`]: async (request) => {
        const reservation = reservationIn(await request.json());
        const cacheId = entries.size + 1;
        entries.set(cacheId, { ...reservation, chunks: [] });
        return Response.json({ cacheId }, { status: 201 });
      },
      [`${API}/caches/:id`]: async (request) => {
        if (request.method === "PATCH") {
          entries.get(Number(request.params.id))?.chunks.push(await request.bytes());
        }
        return new Response(null, { status: 204 });
      },
      "/archives/:id": (request) =>
        new Response(new Blob(entries.get(Number(request.params.id))?.chunks ?? [])),
    },
  });
  return {
    url: server.url.href,
    keys: () => Array.map([...entries.values()], ({ key }) => key),
    stop: () => server.stop(true),
  };
};
