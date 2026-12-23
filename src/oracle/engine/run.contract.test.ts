import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { E2E_TIMEOUT_MS, scratchDirs, writeFiles } from "../runner.testkit.ts";
import type { EngineBuild } from "./build.ts";
import type { PackageCheck } from "./checks.ts";
import { readChecks } from "./checks.ts";
import { buildIn, writeAnsweringEngine } from "./engine.testkit.ts";
import { NOT_FOR_ENGINE, STALE_ENGINE } from "./hand-over.ts";
import type { EngineReply } from "./run.ts";
import { runOnEngine } from "./run.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const FAILED_CHECK = 1;
const REFUSED = 2;
const OUT_OF_MEMORY = 137;
const TERMINATED = 143;

const checksOf = (root: string, names: ReadonlyArray<string>): ReadonlyArray<PackageCheck> =>
  names.map((name) => ({
    root,
    directory: root,
    args: ["--package", root, `--${name}`],
    isExhaustive: false,
    confirmsRejections: true,
  }));

const replying = (check: number, code: number, text = ""): string =>
  JSON.stringify({ check, code, stdout: text, stderr: text });

const runIn = (
  build: EngineBuild,
  names: ReadonlyArray<string>,
): Promise<ReadonlyArray<EngineReply>> =>
  Promise.all(runOnEngine({ build, checks: checksOf(build.root, names), env: process.env }));

const leftToNode = (reason?: string): EngineReply => ({
  kind: "left to Node",
  note:
    reason === undefined
      ? undefined
      : `oracle-gaps: note not for this engine, so Node runs the check: ${reason}`,
});

describe("runOnEngine", () => {
  test("asks one engine for every check, and gives each its own answer in any order", async () => {
    const root = scratch.make();
    writeAnsweringEngine(root, [
      replying(2, NOT_FOR_ENGINE, "a fake clock"),
      "a line that is no answer",
      replying(0, 0, "passed\n"),
      replying(1, FAILED_CHECK, "failed\n"),
    ]);
    const { build, told } = buildIn(root);
    expect(await runIn(build, ["first", "second", "third"])).toEqual([
      { kind: "ended", code: 0, stdout: "passed\n", stderr: "passed\n" },
      { kind: "ended", code: FAILED_CHECK, stdout: "failed\n", stderr: "failed\n" },
      leftToNode("a fake clock"),
    ]);
    expect(told).toEqual([]);
    const asked = readChecks(readFileSync(join(root, "asked.json"), "utf8"));
    expect(asked).toEqual(checksOf(root, ["first", "second", "third"]));
  });

  test("keeps the answers of an engine that stops early, and leaves the other checks to Node", async () => {
    const root = scratch.make();
    writeAnsweringEngine(root, [replying(1, 0)], OUT_OF_MEMORY);
    const { build, told } = buildIn(root);
    const [first, second] = await runIn(build, ["first", "second"]);
    expect(first).toEqual(leftToNode());
    expect(second).toMatchObject({ kind: "ended", code: 0 });
    expect(told).toHaveLength(1);
    expect(told[0]).toStartWith("the Bun engine stopped with exit code 137, so Node runs the rest");
  });

  test("ends every open check with the exit code of an engine that a signal stopped", async () => {
    const root = scratch.make();
    writeAnsweringEngine(root, [replying(0, 0)], TERMINATED);
    const { build, told } = buildIn(root, "SIGTERM");
    const [first, second] = await runIn(build, ["first", "second"]);
    expect(first).toMatchObject({ kind: "ended", code: 0 });
    expect(second).toMatchObject({ kind: "ended", code: TERMINATED });
    expect(told).toEqual([]);
  });

  test(
    "builds an engine that misses an installed module again, and asks it only for the checks still open",
    async () => {
      const root = scratch.make();
      writeAnsweringEngine(root, [
        replying(0, 0),
        replying(1, STALE_ENGINE, "ages/index.js is not compiled into this engine"),
      ]);
      const { build, told } = buildIn(root);
      const [first, second] = await runIn(build, ["first", "no-such-option"]);
      expect(first).toMatchObject({ kind: "ended", code: 0 });
      expect(second).toMatchObject({ kind: "ended", code: REFUSED });
      expect(told).toEqual([
        "ages/index.js is not compiled into this engine, so the engine is built again",
        "building the Bun engine, once for this lockfile",
      ]);
    },
    E2E_TIMEOUT_MS,
  );

  test("says why there is no engine, unless a signal stopped the build", async () => {
    const root = scratch.make();
    writeFiles(root, { "node_modules/.starship-oracle/engine": "a file, not a folder" });
    const { build, told } = buildIn(root);
    expect(await runIn(build, ["first", "second"])).toEqual([leftToNode(), leftToNode()]);
    expect(told).toHaveLength(1);
    expect(told[0]).toStartWith("the Bun engine did not build, so Node runs this check: ");

    const stopped = buildIn(scratch.make(), "SIGTERM");
    expect(await runIn(stopped.build, ["first"])).toEqual([leftToNode()]);
    expect(stopped.told).toEqual([]);
  });
});
