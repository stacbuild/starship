import { Array, Result, Schema, String } from "effect";
import type { Order } from "effect";
import { afterEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serverVersion } from "./binaries.ts";
import { serverFolder, SETTINGS, settingsStamp } from "./data-folder.ts";
import type { ServerOptions } from "./server.ts";
import { ensureServer } from "./server.ts";

const localeOrder: Order.Order<string> = (a, b) => String.localeCompare(b)(a);

const dirs: Array<string> = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    for (const line of events(join(dir, "log"))) {
      if (String.startsWith("start ")(line)) {
        try {
          process.kill(Number(String.slice(6)(line)), "SIGKILL");
        } catch {
          continue;
        }
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

const rejectionOf = (started: Promise<unknown>) =>
  started.then(() => "resolved", globalThis.String);

const events = (log: string) =>
  existsSync(log)
    ? Array.filter(String.split(String.trim(readFileSync(log, "utf8")), "\n"), Boolean)
    : [];

const shellOption = (flag: string, as: string) =>
  `${as}=""; prev=""; for a in "$@"; do [ "$prev" = "${flag}" ] && ${as}="$a"; prev="$a"; done`;

function fakeMachine() {
  const root = mkdtempSync(join(tmpdir(), "starship-pg-fake-"));
  dirs.push(root);
  const bin = join(root, "bin");
  const log = join(root, "log");
  mkdirSync(bin);
  const tool = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/sh\nLOG='${log}'\n${body}\n`, { mode: 0o755 });
  tool(
    "initdb",
    `${shellOption("-D", "dir")}
mkdir -p "$dir" && echo 18 > "$dir/PG_VERSION" && echo "# initdb" > "$dir/postgresql.conf" && echo initdb >> "$LOG"`,
  );
  tool(
    "pg_ctl",
    `${shellOption("-D", "data")}
for a in "$@"; do command="$a"; done
folder=$(dirname "$data")
case "$command" in
start)
  env > "$folder/server-env"
  if ! (set -C; : > "$data/postmaster.pid") 2>/dev/null; then echo "lock file exists" >&2; exit 1; fi
  perl -e 'sleep 300' -- -D "$data" </dev/null >/dev/null 2>&1 &
  echo "$!" > "$data/postmaster.pid"
  : > "$folder/accepting"
  echo "start $!" >> "$LOG" ;;
stop)
  kill "$(head -1 "$data/postmaster.pid")" 2>/dev/null
  rm -f "$data/postmaster.pid" "$folder/accepting"
  echo stop >> "$LOG" ;;
esac`,
  );
  tool("pg_isready", `${shellOption("-h", "host")}\n[ -e "$host/accepting" ]`);
  tool("postgres", 'echo "postgres (PostgreSQL) 18.7"');
  const folder = join(root, "server");
  return {
    bin,
    folder,
    data: join(folder, "data"),
    events: () => events(log),
    starts: () => Array.filter(events(log), (line) => String.startsWith("start")(line)).length,
  };
}

const ensure = (machine: ReturnType<typeof fakeMachine>, extra: ServerOptions = {}) =>
  ensureServer({
    folder: machine.folder,
    bin: machine.bin,
    detached: false,
    liveRuns: () => Promise.resolve(0),
    ...extra,
  });

async function crash(machine: ReturnType<typeof fakeMachine>) {
  const pid = String.trim(readFileSync(join(machine.data, "postmaster.pid"), "utf8"));
  process.kill(Number(pid), "SIGKILL");
  rmSync(join(machine.folder, "accepting"));
  await Bun.spawn([
    "/bin/sh",
    "-c",
    'i=0; while ps -o stat= -p "$1" | grep -qv Z && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done',
    "sh",
    pid,
  ]).exited;
}

test("six runs at once start one server, past a stale postmaster.pid", async () => {
  const machine = fakeMachine();
  await ensure(machine);
  await crash(machine);
  const hosts = await Promise.all(globalThis.Array.from({ length: 6 }, () => ensure(machine)));
  expect(hosts).toEqual(globalThis.Array.from({ length: 6 }, () => machine.folder));
  expect(
    machine.starts(),
    "the first start and one more: no second postmaster on the same data",
  ).toBe(2);
});

test("a postmaster.pid that names no pid yet is a server's, never removed", async () => {
  const machine = fakeMachine();
  await ensure(machine);
  rmSync(join(machine.folder, "accepting"));
  writeFileSync(join(machine.data, "postmaster.pid"), "");
  expect(await rejectionOf(ensure(machine, { pidFileWaitMs: 0 }))).toContain("names no process");
  expect(existsSync(join(machine.data, "postmaster.pid"))).toBe(true);
  expect(machine.starts()).toBe(1);
});

test("a data folder without PG_VERSION stops the start, with the command that resets it", async () => {
  const machine = fakeMachine();
  mkdirSync(machine.data, { recursive: true });
  writeFileSync(join(machine.data, "something"), "");
  expect(await rejectionOf(ensure(machine))).toContain(`Reset it with: rm -rf '${machine.data}'`);
});

test("a server of other settings restarts once no run uses it, and not before", async () => {
  const machine = fakeMachine();
  await ensure(machine, { settings: { ...SETTINGS, max_connections: "100" } });
  expect(await rejectionOf(ensure(machine, { liveRuns: () => Promise.resolve(1) }))).toContain(
    "1 run(s) use it now",
  );
  expect(Array.filter(machine.events(), (line) => line === "stop")).toEqual([]);
  await ensure(machine);
  expect(Array.map(machine.events(), (line) => String.split(line, " ")[0])).toEqual([
    "initdb",
    "start",
    "stop",
    "initdb",
    "start",
  ]);
  expect(String.trim(readFileSync(join(machine.data, "starship-settings"), "utf8"))).toBe(
    settingsStamp(18),
  );
});

test("the server gets PATH and the C locale (initdb fails on a locale it doesn't know), and nothing else of the run's environment", async () => {
  const machine = fakeMachine();
  await ensure(machine);
  const names = Array.filter(
    Array.map(
      String.split(String.trim(readFileSync(join(machine.folder, "server-env"), "utf8")), "\n"),
      (line) => String.split(line, "=")[0] ?? "",
    ),
    (name) => !["PWD", "SHLVL", "_", "OLDPWD"].includes(name),
  );
  expect(Array.sort(names, localeOrder)).toEqual(["LANG", "LC_ALL", "PATH"]);
  const configuration = readFileSync(join(machine.data, "postgresql.conf"), "utf8");
  expect(configuration, "its port is its own, whatever PGPORT says").toContain("port = '5432'\n");
  expect(configuration).toContain(`unix_socket_directories = '${machine.folder}'\n`);
});

test("the start sweeps what killed runs' initdb left", async () => {
  const machine = fakeMachine();
  mkdirSync(join(machine.folder, "init-killed", "data"), { recursive: true });
  const elsewhere = mkdtempSync(join(tmpdir(), "starship-pg-elsewhere-"));
  dirs.push(elsewhere);
  symlinkSync(elsewhere, join(machine.folder, "init-link"));
  await ensure(machine);
  expect(existsSync(join(machine.folder, "init-killed"))).toBe(false);
  expect(existsSync(join(machine.folder, "init-link"))).toBe(false);
  expect(existsSync(elsewhere)).toBe(true);
});

const folderIn = async (env: Record<string, string | undefined>): Promise<string> => {
  const script = `import { serverFolder } from ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(join(import.meta.dir, "data-folder.ts")))}; process.stdout.write(serverFolder(17));`;
  const child = Bun.spawn([process.execPath, "-e", script], {
    env: { ...process.env, ...env },
    stdout: "pipe",
  });
  return new Response(child.stdout).text();
};

test("keeps one folder per major version, and takes STARSHIP_POSTGRES_DIR over it", async () => {
  expect(serverFolder(18)).toEndWith("postgres-18");
  expect(await folderIn({ XDG_CACHE_HOME: "/elsewhere" })).toBe(serverFolder(17));
  expect(await folderIn({ STARSHIP_POSTGRES_DIR: "/tmp/pg" })).toBe("/tmp/pg");
});

test("refuses a folder whose socket path no unix socket can have", async () => {
  const machine = fakeMachine();
  expect(
    await rejectionOf(ensure(machine, { folder: join(machine.folder, String.repeat(100)("x")) })),
  ).toContain("too long for a unix socket");
});

test("reads the server's version, which must be of the major asked for", () => {
  const bin = fakeMachine().bin;
  expect(serverVersion(bin)).toBe("postgres (PostgreSQL) 18.7");
  expect(() => serverVersion(bin, 17)).toThrow("not PostgreSQL 17");
  writeFileSync(join(bin, "postgres"), "#!/bin/sh\necho broken >&2; exit 1\n");
  expect(() => serverVersion(bin)).toThrow("--version failed: broken");
});

test("stamps a data folder with the settings and the major version it was made for", () => {
  const stamps = [
    settingsStamp(18),
    settingsStamp(17),
    settingsStamp(18, { ...SETTINGS, max_connections: "100" }),
  ];
  expect(new Set(stamps).size).toBe(3);
  expect(settingsStamp(18)).toBe(stamps[0] ?? "");
});
