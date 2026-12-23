import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Option, Result, Schema } from "effect";
import { ENGINE_FILES } from "./engine-files.ts";

export type EngineKind = "bun" | "node";

type Signals = {
  readonly received: () => NodeJS.Signals | undefined;
  readonly track: (child: Bun.Subprocess) => () => void;
};

export type EngineBuild = {
  readonly root: string;
  readonly aot: boolean;
  readonly signals: Signals;
  readonly tell: (line: string) => void;
};

const ENGINE_DIRECTORY = "node_modules/.starship-oracle/engine";

const LOCKFILES: ReadonlyArray<string> = [
  "bun.lock",
  "bun.lockb",
  "npm-shrinkwrap.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
];
const KEY_LENGTH = 16;
const KEPT_ENGINES = 3;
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

const ownFiles = (): ReadonlyArray<string> => {
  const directory = dirname(ENGINE_FILES.main);
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .map((name) => join(directory, name))
    .filter((path) => statSync(path).isFile())
    .toSorted();
};

const engineKey = (root: string): string => {
  const hash = createHash("sha256");
  hash.update(`${Bun.version} ${Bun.revision} ${process.platform} ${process.arch}\0`);
  const installed = [...LOCKFILES, ...patchFiles(root)].map((name) => join(root, name));
  for (const path of [ENGINE_FILES.manifest, ...ownFiles(), ...installed]) {
    hash.update(`${readIfPresent(path)}\0`);
  }
  return hash.digest("hex").slice(0, KEY_LENGTH);
};

export const enginePath = (root: string): string =>
  join(root, ENGINE_DIRECTORY, engineKey(root), "oracle");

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

const removeOldEngines = (root: string): void => {
  const directory = join(root, ENGINE_DIRECTORY);
  const newestFirst = readdirSync(directory)
    .map((name) => join(directory, name))
    .toSorted((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  for (const old of newestFirst.slice(KEPT_ENGINES)) {
    rmSync(old, { recursive: true, force: true });
  }
};

const compile = async (build: EngineBuild, engine: string): Promise<void> => {
  const { root, aot, signals, tell } = build;
  tell("building the Bun engine, once for this lockfile");
  const child = Bun.spawn(
    [process.execPath, ENGINE_FILES.compile, root, engine, ...(aot ? ["--aot"] : [])],
    {
      cwd: root,
      env: { ...process.env, BUN_BE_BUN: "1" },
      stdin: "ignore",
      stdout: "ignore",
      stderr: "pipe",
    },
  );
  const untrack = signals.track(child);
  const problem = (await new Response(child.stderr).text()).trim();
  const exitCode = await child.exited;
  untrack();
  if (exitCode !== 0 || !existsSync(engine)) {
    throw new Error(problem === "" ? `the build ended with exit code ${exitCode}` : problem);
  }
  removeOldEngines(root);
};

const buildOnce = async (build: EngineBuild, isStale: boolean): Promise<string> => {
  const engine = enginePath(build.root);
  const lock = `${engine}.lock`;
  const staleSince = isStale && existsSync(engine) ? statSync(engine).mtimeMs : 0;
  const isReady = (): boolean => existsSync(engine) && statSync(engine).mtimeMs > staleSince;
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
          await compile(build, engine);
        }
      } finally {
        rmSync(lock, { force: true });
      }
    } else {
      await Bun.sleep(WAIT_MS);
    }
  }
  return engine;
};

export const oracleEngine = async (
  build: EngineBuild,
  isStale = false,
): Promise<Result.Result<string, string>> => {
  try {
    return Result.succeed(await buildOnce(build, isStale));
  } catch (error) {
    return Result.fail(error instanceof Error ? error.message : String(error));
  }
};
