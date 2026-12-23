import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { E2E_TIMEOUT_MS, scratchDirs, writeFiles } from "../runner.testkit.ts";
import { buildIn, writeEngine } from "./engine.testkit.ts";
import { NOT_FOR_ENGINE, STALE_ENGINE } from "./hand-over.ts";
import { runOnEngine } from "./run.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const FAILED_CHECK = 1;

const endingWith = (codes: ReadonlyArray<number | undefined>) => {
  const engines: Array<string> = [];
  return {
    engines,
    run: (engine: string) => {
      engines.push(readFileSync(engine, "utf8").slice(0, "an engine".length));
      return Promise.resolve({ code: codes[engines.length - 1] });
    },
  };
};

describe("runOnEngine", () => {
  test("keeps the engine's answer, and gives none for a check that is not for the engine or an engine that did not start", async () => {
    const root = scratch.make();
    writeEngine(root);
    const { build, told } = buildIn(root);
    expect(await runOnEngine(build, endingWith([0]).run)).toEqual({ code: 0 });
    expect(await runOnEngine(build, endingWith([FAILED_CHECK]).run)).toEqual({
      code: FAILED_CHECK,
    });
    expect(await runOnEngine(build, endingWith([NOT_FOR_ENGINE]).run)).toBeUndefined();
    expect(await runOnEngine(build, endingWith([undefined]).run)).toBeUndefined();
    expect(told).toEqual([]);
  });

  test(
    "builds an engine that misses an installed module again, once",
    async () => {
      const root = scratch.make();
      writeEngine(root);
      const { build, told } = buildIn(root);
      const rebuilt = endingWith([STALE_ENGINE, 0]);
      expect(await runOnEngine(build, rebuilt.run)).toEqual({ code: 0 });
      expect(rebuilt.engines).toHaveLength(2);
      expect(rebuilt.engines[0]).toBe("an engine");
      expect(rebuilt.engines[1]).not.toBe("an engine");
      expect(told).toEqual(["building the Bun engine, once for this lockfile"]);
    },
    E2E_TIMEOUT_MS,
  );

  test("says why there is no engine, unless a signal stopped the build", async () => {
    const root = scratch.make();
    writeFiles(root, { "node_modules/.starship-oracle/engine": "a file, not a folder" });
    const { build, told } = buildIn(root);
    const never = endingWith([]);
    expect(await runOnEngine(build, never.run)).toBeUndefined();
    expect(told).toHaveLength(1);
    expect(told[0]).toStartWith("the Bun engine did not build, so Node runs this check: ");

    const stopped = buildIn(scratch.make(), "SIGTERM");
    expect(await runOnEngine(stopped.build, never.run)).toBeUndefined();
    expect(stopped.told).toEqual([]);
    expect(never.engines).toEqual([]);
  });
});
