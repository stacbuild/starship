import { Array, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import type { RemoteCache } from "./remote-cache.ts";
import { remoteCache } from "./remote-cache.ts";
import { remoteEnv, startRemoteCache } from "./remote-cache.testkit.ts";

const KEY = String.repeat(64)("a");
const BYTES = new TextEncoder().encode("a result");

const servers: Array<ReturnType<typeof startRemoteCache>> = [];

afterEach(async () => {
  await Promise.all(Array.map(servers.splice(0), ({ stop }) => stop()));
});

const serve = (failure?: number): ReturnType<typeof startRemoteCache> => {
  const server = startRemoteCache(failure);
  servers.push(server);
  return server;
};

type Machine = {
  readonly url: string;
  readonly isCi?: boolean;
  readonly env?: Readonly<Record<string, string>>;
};

const machine = ({
  url,
  isCi = false,
  env = {},
}: Machine): RemoteCache & { told: Array<string> } => {
  const told: Array<string> = [];
  const cache = remoteCache({
    env: { ...remoteEnv(url), ...env },
    isCi,
    tell: (line) => {
      told.push(line);
    },
  });
  return { ...cache, told };
};

const textIn = async (cache: RemoteCache, key = KEY): Promise<string | undefined> => {
  const bytes = await cache.download(key);
  return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
};

const uploadFrom = async (from: Machine): Promise<ReadonlyArray<string>> => {
  const cache = machine(from);
  cache.upload(KEY, BYTES);
  await cache.finish();
  return cache.told;
};

describe("the remote cache", () => {
  test("gives every machine of the team what CI uploaded", async () => {
    const { url, requests } = serve();
    expect(await textIn(machine({ url }))).toBeUndefined();
    expect(await uploadFrom({ url, isCi: true })).toEqual([]);

    expect(await textIn(machine({ url }))).toBe("a result");
    expect(await textIn(machine({ url, isCi: true }))).toBe("a result");
    expect(requests()).toEqual(["GET acme", "PUT acme", "GET acme", "GET acme"]);
  });

  test("takes uploads from CI only, and follows Turbo's settings", async () => {
    const { url, requests } = serve();
    await uploadFrom({ url });
    await uploadFrom({ url, isCi: true, env: { TURBO_REMOTE_CACHE_READ_ONLY: "true" } });
    await uploadFrom({ url, isCi: true, env: { TURBO_CACHE: "local:rw,remote:r" } });
    await uploadFrom({ url, isCi: true, env: { TURBO_CACHE: "local:rw" } });
    await uploadFrom({ url, isCi: true, env: { TURBO_TOKEN: "" } });
    await textIn(machine({ url, env: { TURBO_CACHE: "local:rw" } }));
    await textIn(machine({ url, env: { TURBO_API: "" } }));

    expect(requests()).toEqual([]);
  });

  test("ignores what was changed on the way or signed with another key", async () => {
    const { url, replaceAll } = serve();
    const env = { TURBO_REMOTE_CACHE_SIGNATURE_KEY: "a secret" };
    await uploadFrom({ url, isCi: true, env });
    const stranger = machine({ url });

    expect(await textIn(machine({ url, env }))).toBe("a result");
    expect(await textIn(stranger)).toBeUndefined();
    expect(
      await textIn(machine({ url, env: { ...env, TURBO_REMOTE_CACHE_SIGNATURE_KEY: "no" } })),
    ).toBeUndefined();
    replaceAll(BYTES);
    expect(await textIn(machine({ url, env }))).toBeUndefined();
    expect(stranger.told).toEqual([]);
  });

  test("goes on when another run already uploaded the same key", async () => {
    const { url, requests } = serve();
    await uploadFrom({ url, isCi: true });
    const late = machine({ url, isCi: true });
    late.upload(KEY, new TextEncoder().encode("a later result"));
    await late.finish();

    expect(await textIn(late)).toBe("a result");
    expect(late.told).toEqual([]);
    expect(requests()).toEqual(["PUT acme", "PUT acme", "GET acme"]);
  });

  test("is asked once and then left out when it does not work", async () => {
    const { url, requests } = serve(500);
    const cache = machine({ url, isCi: true });
    expect(await textIn(cache)).toBeUndefined();
    expect(await textIn(cache)).toBeUndefined();
    cache.upload(KEY, BYTES);
    await cache.finish();

    expect(requests()).toEqual(["GET acme"]);
    expect(cache.told).toEqual([
      `goes on without the remote cache at ${url}: it answered HTTP 500`,
    ]);
  });
});
