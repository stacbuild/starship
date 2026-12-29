import { Function, String } from "effect";
import { spawn, spawnSync } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_POSTGRES_MAJOR } from "../args.ts";
import { findPostgres, isAccepting, runTool, toolEnv } from "./binaries.ts";
import type { Settings } from "./data-folder.ts";
import {
  dataOf,
  hasData,
  initialize,
  ownFolder,
  serverFolder,
  SETTINGS,
  settingsStamp,
  stampOf,
  sweepInits,
} from "./data-folder.ts";
import { liveRuns } from "./run.ts";
import { withStartLock } from "./start-lock.ts";

const START_SECONDS = 60;

const START_ATTEMPTS = 3;

const PID_FILE_WAIT_MS = 2000;

export type ServerOptions = {
  readonly major?: number | undefined;
  readonly folder?: string;
  readonly bin?: string;
  readonly settings?: Settings;
  readonly liveRuns?: (host: string) => Promise<number>;
  readonly detached?: boolean;
  readonly pidFileWaitMs?: number;
};

type Server = {
  readonly folder: string;
  readonly bin: string;
  readonly major: number;
  readonly settings: Settings;
  readonly stamp: string;
  readonly liveRuns: (host: string) => Promise<number>;
  readonly detached: boolean;
  readonly pidFileWaitMs: number;
};

type PidFile = "none" | "server" | "stale" | "unreadable";

const say = (message: string): void => {
  process.stderr.write(`starship-test: ${message}\n`);
};

function commandOf(pid: number): string {
  if (process.platform === "linux") {
    try {
      return String.replaceAll("\0", " ")(readFileSync(`/proc/${pid}/cmdline`, "utf8"));
    } catch {
      return "";
    }
  }
  const ps = spawnSync("ps", ["-ww", "-o", "command=", "-p", globalThis.String(pid)], {
    encoding: "utf8",
  });
  return `${String.trim(ps.stdout ?? "")} `;
}

function pidFileOf(folder: string): PidFile {
  const data = dataOf(folder);
  let text: string;
  try {
    text = readFileSync(join(data, "postmaster.pid"), "utf8");
  } catch {
    return "none";
  }
  const pid = Number(String.split(text, "\n")[0]);
  if (!Number.isInteger(pid) || pid <= 0) {
    return "unreadable";
  }
  return String.includes(` -D ${data} `)(commandOf(pid)) ? "server" : "stale";
}

async function waitFor(check: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() >= deadline) {
      return false;
    }
    await Bun.sleep(50);
  }
  return true;
}

const pgCtl = (folder: string, ...args: ReadonlyArray<string>): Array<string> => [
  "-D",
  dataOf(folder),
  "-w",
  "-t",
  globalThis.String(START_SECONDS),
  ...args,
];

export const stopServer: {
  (bin: string): (folder: string) => void;
  (folder: string, bin: string): void;
} = Function.dual(2, (folder: string, bin: string): void => {
  const stopped = runTool(bin, "pg_ctl", pgCtl(folder, "-m", "fast", "stop"));
  if (!stopped.ok) {
    throw new Error(`Stopping the test PostgreSQL in ${folder} failed: ${stopped.output}`);
  }
});

function launch({ bin, folder, detached }: Server): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(
      join(bin, "pg_ctl"),
      pgCtl(folder, "-l", join(folder, "server.log"), "start"),
      { env: toolEnv(), detached, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => (output += globalThis.String(chunk)));
    child.stderr.on("data", (chunk: Buffer) => (output += globalThis.String(chunk)));
    child.on("error", (error) => resolve({ ok: false, output: error.message }));
    child.on("close", (status) => resolve({ ok: status === 0, output: String.trim(output) }));
  });
}

async function retireOtherSettings(server: Server): Promise<void> {
  const { bin, folder, stamp } = server;
  if (isAccepting(bin, folder) || pidFileOf(folder) === "server") {
    if (stampOf(folder) === stamp) {
      return;
    }
    const runs = await server.liveRuns(folder);
    if (runs > 0) {
      throw new Error(
        `The test PostgreSQL in ${folder} runs with other settings than this checkout's, and ${runs} run(s) use it now. It restarts once they end: run again then.`,
      );
    }
    say(`restarting the test PostgreSQL in ${folder}: its settings changed.`);
    stopServer(folder, bin);
    rmSync(dataOf(folder), { recursive: true, force: true });
  } else if (hasData(folder) && stampOf(folder) !== stamp) {
    rmSync(dataOf(folder), { recursive: true, force: true });
  }
}

async function settledPidFile({ folder, pidFileWaitMs }: Server): Promise<PidFile> {
  if (await waitFor(() => pidFileOf(folder) !== "unreadable", pidFileWaitMs)) {
    return pidFileOf(folder);
  }
  throw new Error(
    `${dataOf(folder)}/postmaster.pid names no process, so a server may be writing it. If no server runs on ${dataOf(folder)}, remove the file.`,
  );
}

async function startServer(server: Server): Promise<void> {
  const { bin, folder } = server;
  let output = "";
  for (let attempt = 1; attempt <= START_ATTEMPTS; attempt++) {
    const holder = await settledPidFile(server);
    if (holder === "server") {
      if (await waitFor(() => isAccepting(bin, folder), START_SECONDS * 1000)) {
        return;
      }
      throw new Error(
        `A server runs on ${dataOf(folder)} but does not accept connections (its log: ${folder}/server.log).`,
      );
    }
    if (holder === "stale") {
      rmSync(join(dataOf(folder), "postmaster.pid"), { force: true });
    }
    const started = await launch(server);
    if (started.ok) {
      say(`started the test PostgreSQL in ${folder}; it stays up for later runs.`);
      return;
    }
    output = started.output;
  }
  throw new Error(
    `The test server in ${folder} did not start: ${output} (its log: ${folder}/server.log)`,
  );
}

export async function ensureServer(options: ServerOptions = {}): Promise<string> {
  const major = options.major ?? DEFAULT_POSTGRES_MAJOR;
  const settings = options.settings ?? SETTINGS;
  const server: Server = {
    folder: options.folder ?? serverFolder(major),
    bin: options.bin ?? findPostgres(major),
    major,
    settings,
    stamp: settingsStamp(major, settings),
    liveRuns: options.liveRuns ?? liveRuns,
    detached: options.detached ?? true,
    pidFileWaitMs: options.pidFileWaitMs ?? PID_FILE_WAIT_MS,
  };
  const { folder, bin, stamp } = server;
  const isCurrent = (): boolean => isAccepting(bin, folder) && stampOf(folder) === stamp;
  ownFolder(folder);
  if (isCurrent()) {
    return folder;
  }
  return withStartLock(folder, async () => {
    if (isCurrent()) {
      return folder;
    }
    await retireOtherSettings(server);
    sweepInits(folder);
    if (!hasData(folder)) {
      initialize(bin, folder, major, settings);
    }
    await startServer(server);
    return folder;
  });
}
