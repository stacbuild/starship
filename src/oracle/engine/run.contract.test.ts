import { Array, Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { scratchDirs, writeFiles } from "../runner.testkit.ts";
import type { OracleSignal, SignalRelay } from "../signals.ts";
import type { EngineBuild } from "./build.ts";
import type { PackageCheck } from "./checks.ts";
import { buildIn, checksAsked, writeEngine } from "./engine.testkit.ts";
import type { EngineReply } from "./run.ts";
import { runOnEngine } from "./run.ts";
import { STALE_ENGINE } from "./stale-engine.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const BUILDING = "building the Bun engine, once for these dependencies";
const FAILED_CHECK = 1;
const REFUSED = 2;
const OUT_OF_MEMORY = 137;
const TERMINATED = 143;

const checksOf = (root: string, names: ReadonlyArray<string>): ReadonlyArray<PackageCheck> =>
  Array.map(names, (name) => ({
    root,
    directory: root,
    args: ["--package", root, `--${name}`],
    oracleFiles: [],
    isExhaustive: false,
    isSubset: false,
    allowsSqlite: false,
    laws: [],
    kept: [],
  }));

const replying = (check: number, code: number, text = ""): string =>
  Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      check,
      code,
      stdout: text,
      stderr: text,
    }),
  );

const runIn = (
  build: EngineBuild,
  names: ReadonlyArray<string>,
): Promise<ReadonlyArray<EngineReply>> =>
  Promise.all(runOnEngine({ build, checks: checksOf(build.root, names), env: process.env }));

const failed = (problem: string): EngineReply => ({ kind: "failed", problem });

describe("runOnEngine", () => {
  test("asks one engine for every check, and gives each its own answer in any order", async () => {
    const root = scratch.make();
    const replies = [
      replying(2, REFUSED, "refused\n"),
      "a line that is no answer",
      replying(0, 0, "passed\n"),
      replying(1, FAILED_CHECK, "failed\n"),
    ];
    const { build, told } = buildIn(root, { starts: [{ replies }] });
    expect(await runIn(build, ["first", "second", "third"])).toEqual([
      { kind: "ended", code: 0, stdout: "passed\n", stderr: "passed\n" },
      { kind: "ended", code: FAILED_CHECK, stdout: "failed\n", stderr: "failed\n" },
      { kind: "ended", code: REFUSED, stdout: "refused\n", stderr: "refused\n" },
    ]);
    expect(told).toEqual([BUILDING]);
    expect(checksAsked(root)).toEqual(checksOf(root, ["first", "second", "third"]));
  });

  test("keeps the answers of an engine that stops early, and fails the other checks with its exit code", async () => {
    const root = scratch.make();
    const starts = [{ replies: [replying(1, 0)], exitCode: OUT_OF_MEMORY }];
    const { build } = buildIn(root, { starts });
    const [first, second] = await runIn(build, ["first", "second"]);
    expect(first).toEqual(
      failed(
        "the Bun engine stopped with exit code 137 before it finished this check: the system ended it, most often for lack of memory: a lower --contexts uses less",
      ),
    );
    expect(second).toMatchObject({ kind: "ended", code: 0 });
  });

  test("ends every open check with the exit code of an engine that a signal stopped", async () => {
    const root = scratch.make();
    await writeEngine(root);
    const starts = [{ replies: [replying(0, 0)], exitCode: TERMINATED }];
    const { build, told } = buildIn(root, { starts });
    let received: OracleSignal | undefined;
    const signals: SignalRelay = {
      received: () => received,
      track: () => {
        received = "SIGTERM";
        return () => undefined;
      },
    };
    const [first, second] = await runIn({ ...build, signals }, ["first", "second"]);
    expect(first).toMatchObject({ kind: "ended", code: 0 });
    expect(second).toMatchObject({ kind: "ended", code: TERMINATED });
    expect(told).toEqual([]);
  });

  test("builds an engine that misses an installed module again, and asks it only for the checks still open", async () => {
    const root = scratch.make();
    await writeEngine(root);
    const missing = "ages/index.js is not compiled into this engine";
    const { build, told } = buildIn(root, {
      starts: [
        { replies: [replying(0, 0), replying(1, STALE_ENGINE, missing)] },
        { replies: [replying(0, REFUSED)] },
      ],
    });
    const [first, second] = await runIn(build, ["first", "second"]);
    expect(first).toMatchObject({ kind: "ended", code: 0 });
    expect(second).toMatchObject({ kind: "ended", code: REFUSED });
    expect(checksAsked(root)).toEqual(checksOf(root, ["second"]));
    expect(told).toEqual([`${missing}, so the engine is built again`, BUILDING]);
  });

  test("says why there is no engine, unless a signal stopped the build", async () => {
    const root = scratch.make();
    writeFiles(root, { "cache/oracle/engine": "a file, not a folder" });
    const { build, told } = buildIn(root);
    const replies = await runIn(build, ["first", "second"]);
    expect(replies).toHaveLength(2);
    for (const reply of replies) {
      expect(reply.kind === "failed" ? reply.problem : "").toStartWith(
        "the Bun engine did not build: ",
      );
    }
    expect(told).toEqual([]);

    const stopped = buildIn(scratch.make(), { received: "SIGTERM" });
    expect(await runIn(stopped.build, ["first"])).toMatchObject([
      { kind: "ended", code: TERMINATED },
    ]);
    expect(stopped.told).toEqual([]);
  });
});
