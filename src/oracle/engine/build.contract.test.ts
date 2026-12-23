import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Result } from "effect";
import { E2E_TIMEOUT_MS, scratchDirs, writeFiles } from "../runner.testkit.ts";
import { enginePath, oracleEngine } from "./build.ts";
import { buildIn, enginesOf, writeEngine, writeOldEngine } from "./engine.testkit.ts";

const scratch = scratchDirs();
const DAY_MS = 86_400_000;
const ENDED_PROCESS = 2 ** 30;

afterEach(() => {
  scratch.dispose();
});

const problemOf = (built: Result.Result<string, string>): string =>
  Result.isFailure(built) ? built.failure : "";

describe("the engine's key", () => {
  test("changes with a lockfile and with a patch, and with no other file", () => {
    const root = scratch.make();
    const first = enginePath(root);
    writeFiles(root, { "src/fees.ts": "export const fee = 1;\n" });
    expect(enginePath(root)).toBe(first);

    writeFiles(root, { "bun.lock": "one" });
    const locked = enginePath(root);
    writeFiles(root, { "bun.lock": "two" });
    const relocked = enginePath(root);

    writeFiles(root, {
      "package.json": JSON.stringify({ patchedDependencies: { "a@1.0.0": "patches/a.patch" } }),
      "patches/a.patch": "one",
    });
    const patched = enginePath(root);
    writeFiles(root, { "patches/a.patch": "two" });
    const repatched = enginePath(root);

    expect(new Set([first, locked, relocked, patched, repatched]).size).toBe(5);
  });
});

describe("building the engine", () => {
  test("keeps an engine that is there, and starts no build after a signal", async () => {
    const root = scratch.make();
    const stopped = buildIn(root, "SIGINT");
    expect(problemOf(await oracleEngine(stopped.build))).toBe("the build was stopped");

    const engine = writeEngine(root);
    const { build, told } = buildIn(root);
    expect(await oracleEngine(build)).toEqual(Result.succeed(engine));
    expect(readFileSync(engine, "utf8")).toBe("an engine");
    expect([...told, ...stopped.told]).toEqual([]);
  });

  test(
    "builds once for two runs at once, past the lock of a run that ended, and keeps the newest three",
    async () => {
      const root = scratch.make();
      const engines = enginesOf(root);
      for (const days of [1, 2, 3, 4]) {
        writeOldEngine(join(engines, `day-${days}`, "oracle"), days * DAY_MS);
      }
      writeEngine(root);
      const engine = writeOldEngine(enginePath(root), DAY_MS);
      writeFileSync(`${engine}.lock`, String(ENDED_PROCESS));

      const one = buildIn(root);
      const other = buildIn(root);
      const built = await Promise.all([
        oracleEngine(one.build, true),
        oracleEngine(other.build, true),
      ]);

      expect(built).toEqual([Result.succeed(engine), Result.succeed(engine)]);
      expect([...one.told, ...other.told]).toEqual([
        "building the Bun engine, once for this lockfile",
      ]);
      expect(readdirSync(dirname(engine))).toEqual(["oracle"]);
      expect(readdirSync(engines).toSorted()).toEqual(
        [engine.split("/").at(-2) ?? "", "day-1", "day-2"].toSorted(),
      );
      expect(Bun.spawnSync([engine], { stdin: Buffer.from("[]") }).exitCode).toBe(0);
    },
    E2E_TIMEOUT_MS,
  );

  test("gives the reason when it cannot build", async () => {
    const root = scratch.make();
    writeFiles(root, { "node_modules/.starship-oracle/engine": "a file, not a folder" });
    const problem = problemOf(await oracleEngine(buildIn(root).build));
    expect(problem).toContain("node_modules/.starship-oracle/engine");
    expect(existsSync(enginePath(root))).toBe(false);
  });
});
