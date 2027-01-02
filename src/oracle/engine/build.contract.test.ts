import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Array, Order, Result, Schema } from "effect";
import { oracleCache } from "../oracle-cache.ts";
import { remoteEnv, startRemoteCache } from "../remote-cache.testkit.ts";
import { scratchDirs, writeFiles } from "../runner.testkit.ts";
import { builtAt, enginePath, oracleEngine } from "./build.ts";
import { packEngine, unpackEngine } from "./engine-archive.ts";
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
const BUILDING = "building the Bun engine, once for these dependencies";

afterEach(() => {
  scratch.dispose();
});

const problemOf = (built: Result.Result<string, string>): string =>
  Result.isFailure(built) ? built.failure : "";

const keyOf = async (root: string): Promise<string> =>
  basename(dirname(await enginePath(root, cacheIn(root))));

const bunLock = (packages: Readonly<Record<string, ReadonlyArray<unknown>>>): string =>
  Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      lockfileVersion: 2,
      packages,
    }),
  );

const worktree = (files: Readonly<Record<string, string>> = {}): string => {
  const root = scratch.make();
  writeFiles(root, {
    "bun.lock": bunLock({
      tailwindcss: ["tailwindcss@4.0.0", "", {}, "sha512-tailwind-1"],
    }),
    ...files,
  });
  return root;
};

const installed = (feesVersion: string, taxVersion = "1.0.0") => ({
  "node_modules/fees/package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      name: "fees",
      version: feesVersion,
      main: "index.js",
      dependencies: { tax: taxVersion },
    }),
  ),
  "node_modules/fees/index.js": 'import { rate } from "tax";\nexport const fee = 1 + rate;\n',
  "node_modules/tax/package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      name: "tax",
      version: taxVersion,
      main: "index.js",
    }),
  ),
  "node_modules/tax/index.js": "export const rate = 0.1;\n",
  "src/fees.oracle.test.ts": 'import { fee } from "fees";\nvoid fee;\n',
});

describe("the engine's key", () => {
  test("is the same across worktrees, unrelated lockfile edits, unrelated patches, and unlocked repos", async () => {
    const first = await keyOf(worktree());

    expect(await keyOf(worktree())).toBe(first);
    expect(await keyOf(scratch.make())).toBe(first);
    expect(await keyOf(worktree({ "src/fees.ts": "export const fee = 1;\n" }))).toBe(first);
    expect(
      await keyOf(
        worktree({
          "bun.lock": bunLock({
            tailwindcss: ["tailwindcss@4.1.0", "", {}, "sha512-tailwind-2"],
            react: ["react@19.0.0", "", {}, "sha512-react-1"],
          }),
          "package.json": Result.getOrThrow(
            Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
              patchedDependencies: { "react@19.0.0": "patches/react.patch" },
            }),
          ),
          "patches/react.patch": "unrelated patch",
        }),
      ),
    ).toBe(first);
  });

  test("changes with direct, transitive, lockfile-integrity, and patched dependencies of oracles or the engine", async () => {
    const withFees = (extra: Readonly<Record<string, string>> = {}): string =>
      worktree({ ...installed("1.0.0", "1.0.0"), ...extra });
    const patched = (target: string, patch: string): string =>
      withFees({
        "package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            patchedDependencies: { [target]: "patches/dep.patch" },
          }),
        ),
        "patches/dep.patch": patch,
      });
    const keys = await Promise.all(
      Array.map(
        [
          worktree(),
          withFees(),
          worktree(installed("1.0.1", "1.0.0")),
          worktree(installed("1.0.0", "1.0.1")),
          patched("fees@1.0.0", "one"),
          patched("fees@1.0.0", "two"),
          patched("tax@1.0.0", "one"),
          patched("effect", "engine dep patch"),
          withFees({
            "bun.lock": bunLock({
              tax: ["tax@1.0.0", "", {}, "sha512-tax-a"],
            }),
          }),
          withFees({
            "bun.lock": bunLock({
              tax: ["tax@1.0.0", "", {}, "sha512-tax-b"],
            }),
          }),
        ],
        keyOf,
      ),
    );

    expect(new Set(keys).size).toBe(10);
  });
});

describe("building the engine", () => {
  test("keeps an engine that is there, and starts no build after a signal", async () => {
    const root = scratch.make();
    const stopped = buildIn(root, { received: "SIGINT" });
    expect((await oracleEngine(stopped.build)).pipe(problemOf)).toBe("the build was stopped");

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
      writeOldEngine(join(engines, `day-${days}`, "main.js"), days * DAY_MS);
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
    expect(readdirSync(dirname(engine))).toEqual(["main.js"]);
    expect(Array.sort(readdirSync(engines), Order.String)).toEqual(
      Array.sort(
        [basename(dirname(engine)), ...Array.map([1, 2, 3, 4, 5, 6, 7], (days) => `day-${days}`)],
        Order.String,
      ),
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

  test("packs and unpacks a multi-file engine directory and rejects corrupt archives", () => {
    const source = scratch.make();
    const target = scratch.make();
    writeFiles(source, {
      "main.js": "export const main = 1;\n",
      "worker.js": "export const worker = 2;\n",
      "chunk-abc.js": "export const chunk = 3;\n",
      "main.js.lock": "999",
    });
    const packed = packEngine(source);
    expect(unpackEngine(packed, target, "main.js")).toBe(true);
    expect(Array.sort(readdirSync(target), Order.String)).toEqual([
      "chunk-abc.js",
      "main.js",
      "worker.js",
    ]);
    expect(readFileSync(join(target, "chunk-abc.js"), "utf8")).toBe("export const chunk = 3;\n");

    const bad = scratch.make();
    expect(unpackEngine(new Uint8Array([1, 2, 3]), bad, "main.js")).toBe(false);
    expect(unpackEngine(packed.subarray(0, packed.byteLength - 2), bad, "main.js")).toBe(false);
    expect(existsSync(join(bad, "main.js"))).toBe(false);
  });
});
