import { String } from "effect";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { isOn } from "./environment.ts";
import type { Environment } from "./environment.ts";
import { describeError } from "./streams.ts";

export type RemoteCache = {
  readonly download: (key: string) => Promise<Uint8Array | undefined>;
  readonly upload: (key: string, bytes: Uint8Array) => void;
  readonly finish: () => Promise<void>;
};

type RemoteSettings = {
  readonly env: Environment;
  readonly isCi: boolean;
  readonly tell: (line: string) => void;
};

type Transfer = {
  readonly method: "GET" | "PUT";
  readonly timeout: number;
  readonly body?: Uint8Array;
};

type RemoteMode = { readonly reads: boolean; readonly writes: boolean };

const REMOTE_MODE = /(?:^|,)remote:(?<mode>[rw]*)/;
const USER_AGENT = "starship (turbo-compatible)";
const SEAL_BYTES = 32;
const EXPECTED_STATUS = { GET: 404, PUT: 409 } as const;
const DOWNLOAD_MS = 10_000;
const UPLOAD_MS = 60_000;

const NO_REMOTE: RemoteCache = {
  download: () => Promise.resolve(undefined),
  upload: () => undefined,
  finish: () => Promise.resolve(),
};

const modeOf = ({ env, isCi }: RemoteSettings): RemoteMode => {
  const chosen = env["TURBO_CACHE"] ?? "";
  const mode = chosen === "" ? "rw" : (REMOTE_MODE.exec(chosen)?.groups?.["mode"] ?? "");
  return {
    reads: String.includes("r")(mode),
    writes: isCi && String.includes("w")(mode) && !isOn(env["TURBO_REMOTE_CACHE_READ_ONLY"]),
  };
};

const addressOf = (api: string, env: Environment): ((key: string) => string) => {
  const team = new URLSearchParams();
  for (const [name, value] of [
    ["slug", env["TURBO_TEAM"]],
    ["teamId", env["TURBO_TEAMID"]],
  ] as const) {
    if (value !== undefined && value !== "") {
      team.set(name, value);
    }
  }
  return (key) => `${String.replace(/\/+$/, "")(api)}/v8/artifacts/${key}?${team}`;
};

const sealWith =
  (secret: string | undefined) =>
  (key: string, body: Uint8Array): Buffer => {
    const seal =
      secret === undefined || secret === "" ? createHash("sha256") : createHmac("sha256", secret);
    return seal.update(`${key}\0`).update(body).digest();
  };

export const remoteCache = (settings: RemoteSettings): RemoteCache => {
  const { env, tell } = settings;
  const { TURBO_API: api = "", TURBO_TOKEN: token = "" } = env;
  const { reads, writes } = modeOf(settings);
  if (api === "" || token === "" || !(reads || writes)) {
    return NO_REMOTE;
  }
  const address = addressOf(api, env);
  const sealOf = sealWith(env["TURBO_REMOTE_CACHE_SIGNATURE_KEY"]);
  const uploads: Array<Promise<unknown>> = [];
  let isDown = false;

  const transfer = async (key: string, { timeout, ...request }: Transfer): Promise<Response> => {
    const response = await fetch(address(key), {
      ...request,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/octet-stream",
        "User-Agent": USER_AGENT,
      },
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok && response.status !== EXPECTED_STATUS[request.method]) {
      throw new Error(`it answered HTTP ${response.status}`);
    }
    return response;
  };

  const orGiveUp = async <Value>(work: () => Promise<Value>): Promise<Value | undefined> => {
    if (isDown) {
      return undefined;
    }
    try {
      return await work();
    } catch (error) {
      if (!isDown) {
        isDown = true;
        tell(`goes on without the remote cache at ${api}: ${describeError(error)}`);
      }
      return undefined;
    }
  };

  const opened = (key: string, sealed: Uint8Array): Uint8Array | undefined => {
    const body = sealed.subarray(SEAL_BYTES);
    const seal = sealed.subarray(0, SEAL_BYTES);
    return seal.length === SEAL_BYTES && timingSafeEqual(seal, sealOf(key, body))
      ? body
      : undefined;
  };

  return {
    download: async (key) =>
      reads
        ? orGiveUp(async () => {
            const response = await transfer(key, { method: "GET", timeout: DOWNLOAD_MS });
            return response.ok ? opened(key, await response.bytes()) : undefined;
          })
        : undefined,
    upload: (key, bytes) => {
      if (writes) {
        const body = Buffer.concat([sealOf(key, bytes), bytes]);
        uploads.push(orGiveUp(() => transfer(key, { method: "PUT", timeout: UPLOAD_MS, body })));
      }
    },
    finish: async () => {
      await Promise.all(uploads.splice(0));
    },
  };
};
