import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Option, Result, Schema } from "effect";
import { installedPackages } from "../installed-packages.ts";
import type { OracleCache } from "../oracle-cache.ts";
import { removeUnused } from "../oracle-cache.ts";
import type { SignalRelay } from "../signals.ts";
import { ENGINE_FILES } from "./engine-files.ts";
import { findInstalledModules } from "./installed-imports.ts";

export type EngineBuild = {
  readonly root: string;
  readonly cache: OracleCache;
  readonly bun: string;
  readonly signals: SignalRelay;
  readonly tell: (line: string) => void;
};

const ENGINES = "engine";

const LOCKFILES: ReadonlyArray<string> = [
  "bun.lock",
  "bun.lockb",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
];
const TEST_FILE = /\.test(?:kit)?\.ts$/;
const KEPT_ENGINES = 8;
const WAIT_MS = 100;
const UNSIGNED_LOCK_MS = 10_000;

const Patches = Schema.Struct({
  patchedDependencies: Schema.Record(Schema.String, Schema.String),
});

const decodePatches = Schema.decodeUnknownOption(Schema.fromJsonString(Patches));

const readIfPresent = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

const patchFiles = (root: string): ReadonlyArray<string> =>
  Option.match(decodePatches(readIfPresent(join(root, "package.json"))), {
    onNone: () => [],
    onSome: ({ patchedDependencies }) => Object.values(patchedDependencies),
  });

const filesIn = (directory: string, recursive: boolean): ReadonlyArray<string> =>
  readdirSync(directory, { recursive, withFileTypes: true }).flatMap((entry) =>
    entry.isFile() && !TEST_FILE.test(entry.name) ? [join(entry.parentPath, entry.name)] : [],
  );

const ownFiles = (): ReadonlyArray<string> => {
  const engine = dirname(ENGINE_FILES.main);
  return [...filesIn(dirname(engine), false), ...filesIn(engine, true)].toSorted();
};

const lockfilesIn = (root: string): ReadonlyArray<string> => {
  const locked = LOCKFILES.flatMap((name) => {
    const path = join(root, name);
    return existsSync(path) ? [readIfPresent(path)] : [];
  });
  return locked.length > 0 ? locked : [realpathSync(root)];
};

export const sourcesKey = (root: string): string => {
  const hash = createHash("sha256");
  hash.update(`${Bun.version} ${Bun.revision}\0`);
  for (const text of [
    ...[ENGINE_FILES.manifest, ...ownFiles()].map(readIfPresent),
    ...lockfilesIn(root),
    ...patchFiles(root).map((name) => readIfPresent(join(root, name))),
  ]) {
    hash.update(`${text}\0`);
  }
  return hash.digest("hex");
};

const engineKey = async (root: string): Promise<string> => {
  const installed = await findInstalledModules(root);
  return createHash("sha256")
    .update(
      JSON.stringify([
        ENGINES,
        process.platform,
        process.arch,
        sourcesKey(root),
        [...installed.keys()],
        installedPackages(installed.values()),
      ]),
    )
    .digest("hex");
};

const engineAt = ({ folder }: OracleCache, key: string): string =>
  join(folder, ENGINES, key, "oracle.aot");

export const enginePath = async (root: string, cache: OracleCache): Promise<string> =>
  engineAt(cache, await engineKey(realpathSync(root)));

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const takeLock = (lock: string): boolean => {
  try {
    writeFileSync(lock, String(process.pid), { flag: "wx" });
    return true;
  } catch {
    return false;
  }
};

const isAbandoned = (lock: string): boolean => {
  const held = statSync(lock, { throwIfNoEntry: false });
  const pid = Number(readIfPresent(lock));
  return (
    held !== undefined && (pid > 0 ? !isAlive(pid) : Date.now() - held.mtimeMs > UNSIGNED_LOCK_MS)
  );
};

export const builtAt = (engine: string): number =>
  statSync(engine, { throwIfNoEntry: false })?.mtimeMs ?? 0;

const place = (engine: string, bytes: Uint8Array): void => {
  const writing = `${engine}.${process.pid}`;
  writeFileSync(writing, bytes);
  renameSync(writing, engine);
};

const download = async ({ cache }: EngineBuild, key: string): Promise<boolean> => {
  const packed = await cache.download(key);
  if (packed === undefined) {
    return false;
  }
  place(engineAt(cache, key), await Bun.zstdDecompress(packed));
  return true;
};

const compile = async (build: EngineBuild, engine: string): Promise<void> => {
  const { root, bun, signals, tell } = build;
  tell("building the Bun engine, once for this lockfile");
  const child = Bun.spawn([bun, ENGINE_FILES.compile, root, engine], {
    cwd: root,
    env: { ...process.env, BUN_BE_BUN: "1" },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  const untrack = signals.track(child);
  const problem = (await new Response(child.stderr).text()).trim();
  const exitCode = await child.exited;
  untrack();
  if (exitCode !== 0 || !existsSync(engine)) {
    throw new Error(problem === "" ? `the build ended with exit code ${exitCode}` : problem);
  }
};

const obtain = async (build: EngineBuild, key: string, isStale: boolean): Promise<void> => {
  const { cache } = build;
  const engine = engineAt(cache, key);
  if (isStale || !(await download(build, key))) {
    await compile(build, engine);
    cache.upload(key, await Bun.zstdCompress(readFileSync(engine)));
  }
  removeUnused({ directory: join(cache.folder, ENGINES), most: KEPT_ENGINES });
};

const buildOnce = async (build: EngineBuild, staleSince: number): Promise<string> => {
  const key = await engineKey(realpathSync(build.root));
  const engine = engineAt(build.cache, key);
  const lock = `${engine}.lock`;
  const isReady = (): boolean => builtAt(engine) > staleSince;
  mkdirSync(dirname(engine), { recursive: true });
  while (!isReady()) {
    if (build.signals.received() !== undefined) {
      throw new Error("the build was stopped");
    }
    if (isAbandoned(lock)) {
      rmSync(lock, { force: true });
    }
    if (takeLock(lock)) {
      try {
        if (!isReady()) {
          await obtain(build, key, staleSince > 0);
        }
      } finally {
        rmSync(lock, { force: true });
      }
    } else {
      await Bun.sleep(WAIT_MS);
    }
  }
  const usedAt = new Date();
  utimesSync(dirname(engine), usedAt, usedAt);
  return engine;
};

export const oracleEngine = async (
  build: EngineBuild,
  staleSince = 0,
): Promise<Result.Result<string, string>> => {
  try {
    return Result.succeed(await buildOnce(build, staleSince));
  } catch (error) {
    return Result.fail(error instanceof Error ? error.message : String(error));
  }
};
