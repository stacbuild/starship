import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Result } from "effect";
import { oracleCache } from "../oracle-cache.ts";
import { remoteEnv, startRemoteCache } from "../remote-cache.testkit.ts";
import { scratchDirs, writeFiles } from "../runner.testkit.ts";
import { builtAt, enginePath, oracleEngine } from "./build.ts";
import {
  BUILT,
  buildIn,
  cacheIn,
  enginesOf,
  writeEngine,
  writeOldEngine,
} from "./engine.testkit.ts";

const scratch = scratchDirs();
const DAY_MS = 86_400_000;
const ENDED_PROCESS = 2 ** 30;
const BUILDING = "building the Bun engine, once for this lockfile";

afterEach(() => {
  scratch.dispose();
});

const problemOf = (built: Result.Result<string, string>): string =>
  Result.isFailure(built) ? built.failure : "";

const keyOf = async (root: string): Promise<string> =>
  basename(dirname(await enginePath(root, cacheIn(root))));

const worktree = (files: Readonly<Record<string, string>> = {}): string => {
  const root = scratch.make();
  writeFiles(root, { "bun.lock": "one", ...files });
  return root;
};

const installed = (version: string) => ({
  "node_modules/fees/package.json": JSON.stringify({ name: "fees", version, main: "index.js" }),
  "node_modules/fees/index.js": "export const fee = 1;\n",
  "src/fees.oracle.test.ts": 'import { fee } from "fees";\nvoid fee;\n',
});

describe("the engine's key", () => {
  test("is the same in every worktree with the same lockfile, whatever else they hold", async () => {
    const first = await keyOf(worktree());

    expect(await keyOf(worktree())).toBe(first);
    expect(await keyOf(worktree({ "src/fees.ts": "export const fee = 1;\n" }))).toBe(first);
  });

  test("changes with the lockfile, a patch, and the installed packages that oracles import", async () => {
    const patched = (patch: string): string =>
      worktree({
        "package.json": JSON.stringify({ patchedDependencies: { "a@1.0.0": "patches/a.patch" } }),
        "patches/a.patch": patch,
      });
    const unlocked = [scratch.make(), scratch.make()];
    const keys = await Promise.all(
      [
        worktree(),
        worktree({ "bun.lock": "two" }),
        patched("one"),
        patched("two"),
        worktree(installed("1.0.0")),
        worktree(installed("1.0.1")),
        ...unlocked,
      ].map(keyOf),
    );

    expect(new Set(keys).size).toBe(8);
  });
});

describe("building the engine", () => {
  test("keeps an engine that is there, and starts no build after a signal", async () => {
    const root = scratch.make();
    const stopped = buildIn(root, { received: "SIGINT" });
    expect(problemOf(await oracleEngine(stopped.build))).toBe("the build was stopped");

    const engine = await writeEngine(root);
    const { build, told } = buildIn(root);
    expect(await oracleEngine(build)).toEqual(Result.succeed(engine));
    expect(readFileSync(engine, "utf8")).toBe("an engine");
    expect([...told, ...stopped.told]).toEqual([]);
  });

  test("builds once for two worktrees at once, past the lock of a run that ended, and removes unused engines", async () => {
    const root = worktree();
    const cache = cacheIn(root);
    const engines = enginesOf(root);
    for (const days of [1, 2, 3, 4, 5, 6, 7, 8, 15]) {
      writeOldEngine(join(engines, `day-${days}`, "oracle.aot"), days * DAY_MS);
    }
    const engine = writeOldEngine(await enginePath(root, cache), DAY_MS);
    writeFileSync(`${engine}.lock`, String(ENDED_PROCESS));
    const staleSince = builtAt(engine);

    const one = buildIn(root, { cache });
    const other = buildIn(worktree(), { cache });
    const built = await Promise.all([
      oracleEngine(one.build, staleSince),
      oracleEngine(other.build, staleSince),
    ]);

    expect(built).toEqual([Result.succeed(engine), Result.succeed(engine)]);
    expect(await oracleEngine(other.build, staleSince)).toEqual(Result.succeed(engine));
    expect([...one.told, ...other.told]).toEqual([BUILDING]);
    expect(readdirSync(dirname(engine))).toEqual(["oracle.aot"]);
    expect(readdirSync(engines).toSorted()).toEqual(
      [basename(dirname(engine)), ...[1, 2, 3, 4, 5, 6, 7].map((days) => `day-${days}`)].toSorted(),
    );
    expect(readFileSync(engine, "utf8")).toBe(BUILT);
  });

  test("takes the engine that CI built from the remote cache", async () => {
    const remote = startRemoteCache();
    const machine = (env: Readonly<Record<string, string>>) => {
      const root = worktree();
      const cache = oracleCache({
        root,
        env: { STARSHIP_CACHE_DIR: "cache", ...remoteEnv(remote.url), ...env },
        tell: () => undefined,
      });
      return { cache, ...buildIn(root, { cache }) };
    };
    try {
      const ci = machine({ CI: "true" });
      await oracleEngine(ci.build);
      await ci.cache.finish();
      const next = machine({});
      const engine = Result.getOrThrow(await oracleEngine(next.build));

      expect(readFileSync(engine, "utf8")).toBe(BUILT);
      expect([ci.told, next.told]).toEqual([[BUILDING], []]);
    } finally {
      await remote.stop();
    }
  });

  test("gives the reason when it cannot build", async () => {
    const root = scratch.make();
    writeFiles(root, { "cache/oracle/engine": "a file, not a folder" });
    const problem = problemOf(await oracleEngine(buildIn(root).build));
    expect(problem).toContain("cache/oracle/engine");
    expect(existsSync(await enginePath(root, cacheIn(root)))).toBe(false);
  });
});
