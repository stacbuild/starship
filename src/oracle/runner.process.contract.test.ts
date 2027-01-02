import { Array, Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { checksAsked } from "./engine/engine.testkit.ts";
import {
  ADULT,
  adultOracle,
  capture,
  fixturePackage,
  run,
  scratchDirs,
  writeFiles,
} from "./runner.testkit.ts";
import type { OracleSignal, OracleSignals } from "./runner.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const PASSING = Result.getOrThrow(
  Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
    baseline: [{ file: "src/adult.oracle.test.ts", passed: 3 }],
    results: [{ id: "adult.ts:M1", outcome: "killed" }],
  }),
);

function adultPackage(dir: string, name = "@fixture/adult"): string {
  return fixturePackage(dir, name, {
    "src/adult.ts": ADULT,
    "src/adult.oracle.test.ts": adultOracle(),
  });
}

type FakeSignals = {
  readonly signals: OracleSignals;
  readonly emit: (signal: OracleSignal) => void;
  readonly listening: () => number;
};

function fakeSignals(): FakeSignals {
  const listeners = new Map<OracleSignal, Set<() => void>>();
  return {
    signals: {
      on: (signal, listener) => {
        const set = listeners.get(signal) ?? new Set();
        set.add(listener);
        listeners.set(signal, set);
      },
      off: (signal, listener) => {
        listeners.get(signal)?.delete(listener);
      },
    },
    emit: (signal) => {
      for (const listener of listeners.get(signal) ?? []) {
        listener();
      }
    },
    listening: () => Array.reduce([...listeners.values()], 0, (total, set) => total + set.size),
  };
}

describe("starship oracle asks the engine", () => {
  test("passes --env-prefix and --test-timeout through, with the package's oracle files", async () => {
    const root = scratch.make();
    const pkg = adultPackage(join(root, "adult"));
    const result = await run(root, {
      cwd: pkg,
      io: capture().io,
      fake: { results: PASSING },
      envPrefix: "APP",
      testTimeout: 9000,
    });
    expect(result.exitCode).toBe(0);
    const [check] = checksAsked(pkg);
    const args = check?.args ?? [];
    expect(args[args.indexOf("--env-prefix") + 1]).toBe("APP");
    expect(args[args.indexOf("--test-timeout") + 1]).toBe("9000");
    expect(check?.oracleFiles).toEqual(["src/adult.oracle.test.ts"]);
  });
});

describe("starship oracle and stop signals", () => {
  test("stops the running engine on SIGINT, checks no further package, and removes its handlers", async () => {
    const root = scratch.make();
    const workspace = join(root, "repo");
    writeFiles(workspace, {
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "repo",
          private: true,
          workspaces: ["packages/*"],
        }),
      ),
    });
    adultPackage(join(workspace, "packages", "a"), "@fixture/a");
    adultPackage(join(workspace, "packages", "b"), "@fixture/b");
    const relay = fakeSignals();
    using started = Bun.serve({
      port: 0,
      fetch: () => {
        relay.emit("SIGINT");
        return Promise.withResolvers<Response>().promise;
      },
    });
    const result = await run(root, {
      cwd: workspace,
      io: capture().io,
      fake: { waitsFor: started.url.href },
      signals: relay.signals,
    });
    expect(result.exitCode).toBe(130);
    expect(Array.map(result.packages, (report) => [report.name, report.status])).toEqual([
      ["@fixture/a", "stopped"],
    ]);
    expect(relay.listening()).toBe(0);
  });

  test("a signal before any package starts stops the run with its exit code", async () => {
    const root = scratch.make();
    const pkg = adultPackage(join(root, "adult"));
    const relay = fakeSignals();
    const signals: OracleSignals = {
      on: (signal, listener) => {
        relay.signals.on(signal, listener);
        if (signal === "SIGTERM") {
          relay.emit("SIGTERM");
        }
      },
      off: relay.signals.off,
    };
    const result = await run(root, {
      cwd: pkg,
      io: capture().io,
      fake: { results: PASSING },
      signals,
    });
    expect(result.exitCode).toBe(143);
    expect(result.packages).toEqual([]);
  });
});
