import { Array, Function, Record, Result, Schema, String } from "effect";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_POSTGRES_MAJOR } from "../args.ts";
import { runTool } from "./binaries.ts";

export type Settings = Readonly<Record<string, string>>;

export const SETTINGS = {
  listen_addresses: "",
  port: "5432",
  fsync: "off",
  synchronous_commit: "off",
  full_page_writes: "off",
  max_connections: "200",
  TimeZone: "UTC",
} as const satisfies Settings;

export const FOLDER_ENV = "STARSHIP_POSTGRES_DIR";

const INITDB_FLAGS: ReadonlyArray<string> = [
  "-U",
  "postgres",
  "--auth=trust",
  "-E",
  "utf8",
  "--no-locale",
  "--no-sync",
];

const MIN_FREE_BYTES = 2 * 1024 ** 3;

const STAMP_FILE = "starship-settings";

const MAX_SOCKET_PATH_BYTES_ON_MACOS = 103;

export const settingsStamp: {
  (settings?: Settings): (major: number) => string;
  (major: number, settings?: Settings): string;
} = Function.dual(
  (args) => typeof args[0] === "number",
  (major: number, settings: Settings = SETTINGS): string =>
    createHash("sha256")
      .update(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          major,
          initdb: INITDB_FLAGS,
          settings,
        }).pipe(Result.getOrThrow),
      )
      .digest("hex"),
);

const configurationOf = (settings: Settings): string =>
  Array.join(
    Array.map(
      Record.toEntries(settings),
      ([name, value]) => `${name} = '${String.replaceAll("'", "''")(value)}'\n`,
    ),
    "",
  );

export const dataOf = (folder: string): string => join(folder, "data");

export const hasData = (folder: string): boolean => existsSync(join(dataOf(folder), "PG_VERSION"));

function memoryHasRoom(): boolean {
  try {
    const { bavail, bsize } = statfsSync("/dev/shm");
    return bavail * bsize >= MIN_FREE_BYTES;
  } catch {
    return false;
  }
}

export function serverFolder(major = DEFAULT_POSTGRES_MAJOR): string {
  const chosen = process.env[FOLDER_ENV];
  if (chosen !== undefined && chosen !== "") {
    return chosen;
  }
  const disk = join(homedir(), ".cache", "starship", `postgres-${major}`);
  if (process.platform !== "linux") {
    return disk;
  }
  const memory = `/dev/shm/starship-${process.getuid?.() ?? 0}-postgres-${major}`;
  return hasData(memory) || (!hasData(disk) && memoryHasRoom()) ? memory : disk;
}

export function ownFolder(folder: string): void {
  if (Buffer.byteLength(join(folder, ".s.PGSQL.5432")) > MAX_SOCKET_PATH_BYTES_ON_MACOS) {
    throw new Error(`The test server's socket path in ${folder} is too long for a unix socket.`);
  }
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const info = lstatSync(folder);
  if (!info.isDirectory() || info.uid !== process.getuid?.()) {
    throw new Error(`${folder} is not a folder of this user's, so the test server cannot use it.`);
  }
  if ((info.mode & 0o777) !== 0o700) {
    chmodSync(folder, 0o700);
  }
}

export function stampOf(folder: string): string | undefined {
  try {
    return String.trim(readFileSync(join(dataOf(folder), STAMP_FILE), "utf8"));
  } catch {
    return undefined;
  }
}

export function sweepInits(folder: string): void {
  for (const name of readdirSync(folder)) {
    if (!String.startsWith("init-")(name)) {
      continue;
    }
    try {
      rmSync(join(folder, name), { recursive: true, force: true });
    } catch {
      continue;
    }
  }
}

export const initialize: {
  (folder: string, major: number, settings: Settings): (bin: string) => void;
  (bin: string, folder: string, major: number, settings: Settings): void;
} = Function.dual(4, (bin: string, folder: string, major: number, settings: Settings): void => {
  const data = dataOf(folder);
  if (existsSync(data)) {
    if (readdirSync(data).length > 0) {
      throw new Error(
        `${data} has files but no PG_VERSION, so it is no PostgreSQL data folder. Reset it with: rm -rf '${data}'`,
      );
    }
    rmSync(data, { recursive: true, force: true });
  }
  const temporary = mkdtempSync(join(folder, "init-"));
  const staged = join(temporary, "data");
  try {
    const init = runTool(bin, "initdb", ["-D", staged, ...INITDB_FLAGS]);
    if (!init.ok) {
      throw new Error(`initdb failed: ${init.output}`);
    }
    appendFileSync(
      join(staged, "postgresql.conf"),
      configurationOf({ ...settings, unix_socket_directories: folder }),
    );
    writeFileSync(join(staged, STAMP_FILE), `${settingsStamp(major, settings)}\n`);
    renameSync(staged, data);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
