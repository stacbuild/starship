import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Array, Function, Option, Order, Result, Schema, String } from "effect";
import type { DependencyContext } from "../installed-packages.ts";
import {
  dependencyContext,
  extendDependencyContext,
  packageIdentity,
  resolvePackageDirectory,
  resolvedPackageClosure,
} from "../installed-packages.ts";
import type { OracleCache } from "../oracle-cache.ts";
import { removeUnused } from "../oracle-cache.ts";
import type { SignalRelay } from "../signals.ts";
import { packEngine, unpackEngine } from "./engine-archive.ts";
import { ENGINE_FILES, tanstackDirectory } from "./engine-files.ts";
import { findInstalledModules } from "./installed-imports.ts";

export type EngineBuild = {
  readonly root: string;
  readonly cache: OracleCache;
  readonly bun: string;
  readonly signals: SignalRelay;
  readonly tell: (line: string) => void;
  readonly context?: DependencyContext;
};

type StarshipKeyOptions = {
  readonly context?: DependencyContext;
  readonly platformIndependent?: boolean;
  readonly extraDirs?: ReadonlyArray<string>;
};

const ENGINES = "engine";
const ENGINE_ENTRY = "main.js";
const TEST_FILE = /\.test(?:kit)?\.ts$/;
const KEPT_ENGINES = 8;
const WAIT_MS = 100;
const UNSIGNED_LOCK_MS = 10_000;
const ENGINE_DEPENDENCIES: ReadonlyArray<string> = ["effect", "fast-check", "oxc-parser"];

export const FRAMEWORK_OWNER =
  /(?:@stacbuild\/starship\/oracle|@tanstack\/oracles\/dist\/esm)\/index\.js$/;

const readIfPresent = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

const filesIn = (directory: string, recursive: boolean): ReadonlyArray<string> =>
  Array.flatMap(readdirSync(directory, { recursive, withFileTypes: true }), (entry) =>
    entry.isFile() && !TEST_FILE.test(entry.name) ? [join(entry.parentPath, entry.name)] : [],
  );

const ownFiles = (): ReadonlyArray<string> => {
  const engine = dirname(ENGINE_FILES.main);
  return Array.sort([...filesIn(dirname(engine), false), ...filesIn(engine, true)], Order.String);
};

export const starshipPackageRoot = (): string => realpathSync(dirname(ENGINE_FILES.manifest));

const engineDependencySeeds = (
  starshipRoot: string,
  extraDirs: ReadonlyArray<string>,
): ReadonlyArray<string> => {
  const seeds = new Set<string>();
  const searchDirs = [starshipRoot, ...extraDirs];
  for (const dep of ENGINE_DEPENDENCIES) {
    for (const dir of searchDirs) {
      const resolved = resolvePackageDirectory(dep, dir);
      if (resolved !== undefined) {
        seeds.add(resolved);
      }
    }
  }
  const tanstack = realpathSync(tanstackDirectory());
  if (existsSync(join(tanstack, "package.json"))) {
    seeds.add(tanstack);
  }
  return [...seeds];
};

export const starshipKey: {
  (options?: StarshipKeyOptions): (root: string) => string;
  (root: string, options?: StarshipKeyOptions): string;
} = Function.dual(
  (args) => typeof args[0] === "string",
  (root: string, options: StarshipKeyOptions = {}): string => {
    const canonicalRoot = realpathSync(root);
    const starshipRoot = starshipPackageRoot();
    const baseContext = options.context ?? dependencyContext([canonicalRoot]);
    const context = extendDependencyContext(baseContext, starshipRoot);
    const seeds = engineDependencySeeds(starshipRoot, options.extraDirs ?? []);
    const dependencies = resolvedPackageClosure(seeds, {
      context,
      platformIndependent: options.platformIndependent === true,
      skipDirectories: new Set([starshipRoot]),
    });
    const selfIdentity = packageIdentity(starshipRoot, context, "@stacbuild/starship");

    const hash = createHash("sha256");
    hash.update(`${Bun.version} ${Bun.revision}\0`);
    for (const text of [
      ...Array.map([ENGINE_FILES.manifest, ...ownFiles()], readIfPresent),
      selfIdentity,
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(dependencies),
      ),
    ]) {
      hash.update(`${text}\0`);
    }
    return hash.digest("hex");
  },
);

const engineKey = async (root: string, context?: DependencyContext): Promise<string> => {
  const canonicalRoot = realpathSync(root);
  const installed = await findInstalledModules(canonicalRoot);
  const owner = Option.getOrUndefined(
    Array.findFirst([...installed], ([key]) => FRAMEWORK_OWNER.test(key)),
  )?.[1];
  const extraDirs = owner === undefined ? [] : [dirname(owner)];
  const resolvedContext = context ?? dependencyContext([canonicalRoot]);
  const starshipRoot = starshipPackageRoot();
  const dependencies = resolvedPackageClosure(installed.values(), {
    context: resolvedContext,
    platformIndependent: false,
    skipDirectories: new Set([starshipRoot]),
  });
  return createHash("sha256")
    .update(
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))([
          ENGINES,
          process.platform,
          process.arch,
          starshipKey(canonicalRoot, {
            context: resolvedContext,
            platformIndependent: false,
            extraDirs,
          }),
          [...installed.keys()],
          dependencies,
        ]),
      ),
    )
    .digest("hex");
};

const engineAt = ({ folder }: OracleCache, key: string): string =>
  join(folder, ENGINES, key, ENGINE_ENTRY);

export const enginePath: {
  (cache: OracleCache, context?: DependencyContext): (root: string) => Promise<string>;
  (root: string, cache: OracleCache, context?: DependencyContext): Promise<string>;
} = Function.dual(
  (args) => typeof args[0] === "string",
  async (root: string, cache: OracleCache, context?: DependencyContext): Promise<string> =>
    engineAt(cache, await engineKey(realpathSync(root), context)),
);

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
    writeFileSync(lock, globalThis.String(process.pid), { flag: "wx" });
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

const download = async ({ cache }: EngineBuild, key: string): Promise<boolean> => {
  const packed = await cache.download(key);
  if (packed === undefined) {
    return false;
  }
  const bytes = await Bun.zstdDecompress(packed);
  return unpackEngine(bytes, dirname(engineAt(cache, key)), ENGINE_ENTRY);
};

const compile = async (build: EngineBuild, engine: string): Promise<void> => {
  const { root, bun, signals, tell } = build;
  tell("building the Bun engine, once for these dependencies");
  const child = Bun.spawn([bun, ENGINE_FILES.compile, root, engine], {
    cwd: root,
    env: { ...process.env, BUN_BE_BUN: "1" },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  const untrack = signals.track(child);
  const problem = String.trim(await new Response(child.stderr).text());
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
    cache.upload(key, await Bun.zstdCompress(packEngine(dirname(engine))));
  }
  removeUnused({ directory: join(cache.folder, ENGINES), most: KEPT_ENGINES });
};

const buildOnce = async (build: EngineBuild, staleSince: number): Promise<string> => {
  const key = await engineKey(realpathSync(build.root), build.context);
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

export const oracleEngine: {
  (staleSince?: number): (build: EngineBuild) => Promise<Result.Result<string, string>>;
  (build: EngineBuild, staleSince?: number): Promise<Result.Result<string, string>>;
} = Function.dual(
  (args) => typeof args[0] === "object" && args[0] !== null,
  async (build: EngineBuild, staleSince: number = 0): Promise<Result.Result<string, string>> => {
    try {
      return Result.succeed(await buildOnce(build, staleSince));
    } catch (error) {
      return Result.fail(error instanceof Error ? error.message : globalThis.String(error));
    }
  },
);
