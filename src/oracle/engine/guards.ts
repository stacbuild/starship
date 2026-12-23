import { countUntilSettled, countWithCallback } from "./outside-work.ts";
import { PATH_MODULES } from "./package-directory.ts";
import { refuseCall } from "./refused-calls.ts";
import type { Wrap } from "./wrap.ts";
import { wrapMember } from "./wrap.ts";

type Refusal = { readonly what: string; readonly calls: ReadonlyArray<string> };

const FIX =
  "An oracle judges code in memory. Give the driver a fake, such as a Layer, and test the real call in a *.contract.test.ts file.";

const PROCESS = "a child process";
const THREAD = "a worker thread";
const NETWORK = "a network connection";
const SERVER = "a server";

const REFUSED = new Map<string, Refusal>([
  [
    "child_process",
    {
      what: PROCESS,
      calls: ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"],
    },
  ],
  ["cluster", { what: PROCESS, calls: ["fork"] }],
  ["worker_threads", { what: THREAD, calls: ["Worker"] }],
  [
    "net",
    {
      what: NETWORK,
      calls: ["connect", "createConnection", "createServer", "Socket", "Server"],
    },
  ],
  ["tls", { what: NETWORK, calls: ["connect", "createServer"] }],
  ["dgram", { what: NETWORK, calls: ["createSocket"] }],
  ["http", { what: NETWORK, calls: ["request", "get", "createServer"] }],
  ["https", { what: NETWORK, calls: ["request", "get", "createServer"] }],
  ["http2", { what: NETWORK, calls: ["connect", "createServer", "createSecureServer"] }],
  ["fs/promises", { what: "a file watcher or glob", calls: ["glob", "watch"] }],
  [
    "fs",
    {
      what: "a file stream, watcher, or glob",
      calls: ["createReadStream", "createWriteStream", "glob", "globSync", "watch", "watchFile"],
    },
  ],
]);

const ASYNCHRONOUS = new Map<string, RegExp>([
  ["fs", /^(?!exists$|constants$|promises$)[a-z](?!.*Sync$)/],
  ["fs/promises", /^(?!watch$|glob$)[a-z]/],
  ["dns", /^(?:lookup|resolve|reverse)/],
  ["dns/promises", /^[a-z]/],
  [
    "crypto",
    /^(?:scrypt|pbkdf2|hkdf|randomBytes|randomFill|randomInt|generateKey|generateKeyPair|generatePrime|checkPrime)$/,
  ],
  [
    "zlib",
    /^(?:deflate|inflate|gzip|gunzip|unzip|deflateRaw|inflateRaw|brotliCompress|brotliDecompress|zstdCompress|zstdDecompress)$/,
  ],
]);

const REFUSED_GLOBALS: ReadonlyArray<readonly [name: string, what: string]> = [
  ["fetch", NETWORK],
  ["WebSocket", NETWORK],
  ["EventSource", NETWORK],
  ["Worker", THREAD],
];

const REFUSED_BY_BUN: ReadonlyArray<readonly [name: string, what: string]> = [
  ["spawn", PROCESS],
  ["spawnSync", PROCESS],
  ["$", PROCESS],
  ["serve", SERVER],
  ["connect", NETWORK],
  ["listen", SERVER],
  ["udpSocket", NETWORK],
];

export const GUARDED_MODULES: ReadonlyArray<string> = [
  ...new Set([...REFUSED.keys(), ...ASYNCHRONOUS.keys(), ...PATH_MODULES]),
];

const refuse =
  (what: string, call: string): Wrap =>
  () =>
    function () {
      return refuseCall(`starts ${what} (${call})`, FIX);
    };

const guardModule = (name: string): void => {
  const module = process.getBuiltinModule(`node:${name}`);
  if (module === undefined) {
    return;
  }
  const refused = REFUSED.get(name);
  for (const call of refused?.calls ?? []) {
    wrapMember(module, call, refuse(refused?.what ?? "", `${name}.${call}`));
  }
  const asynchronous = ASYNCHRONOUS.get(name);
  if (asynchronous === undefined) {
    return;
  }
  const count = name === "crypto" ? countWithCallback : countUntilSettled;
  for (const call of Object.keys(module)) {
    if (asynchronous.test(call) && refused?.calls.includes(call) !== true) {
      wrapMember(module, call, count);
    }
  }
};

export const installGuards = (): void => {
  for (const name of GUARDED_MODULES) {
    guardModule(name);
  }
  for (const [name, what] of REFUSED_GLOBALS) {
    wrapMember(globalThis, name, refuse(what, name));
  }
  for (const [name, what] of REFUSED_BY_BUN) {
    wrapMember(Bun, name, refuse(what, `Bun.${name}`));
  }
};
