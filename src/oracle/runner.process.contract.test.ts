import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  ADULT,
  adultOracle,
  capture,
  fakeNode,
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

const PASSING = JSON.stringify({
  baseline: [{ file: "src/adult.oracle.test.ts", passed: 3 }],
  results: [{ id: "adult.ts:M1", outcome: "killed" }],
});

function adultPackage(dir: string, name = "@fixture/adult"): string {
  return fixturePackage(dir, name, {
    "src/adult.ts": ADULT,
    "src/adult.oracle.test.ts": adultOracle(),
  });
}

function fakeEnv(root: string, extra: Readonly<Record<string, string>> = {}) {
  writeFileSync(join(root, "results.json"), PASSING);
  return {
    ORACLE_FAKE_ARGS: join(root, "args.txt"),
    ORACLE_FAKE_RESULTS: join(root, "results.json"),
    ...extra,
  };
}

function recordedArgs(root: string): ReadonlyArray<string> {
  return readFileSync(join(root, "args.txt"), "utf8").trimEnd().split("\n");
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
    listening: () => [...listeners.values()].reduce((total, set) => total + set.size, 0),
  };
}

describe("starship oracle forwards options to oracle-gaps", () => {
  test("passes --env-prefix and --test-timeout through", async () => {
    const root = scratch.make();
    const pkg = adultPackage(join(root, "adult"));
    const result = await run(root, {
      cwd: pkg,
      io: capture().io,
      node: fakeNode(root),
      env: fakeEnv(root),
      envPrefix: "APP",
      testTimeout: 9000,
    });
    expect(result.exitCode).toBe(0);
    const args = recordedArgs(root);
    expect(args[args.indexOf("--env-prefix") + 1]).toBe("APP");
    expect(args[args.indexOf("--test-timeout") + 1]).toBe("9000");
  });

  test("--stop-daemon asks oracle-gaps to stop the package's daemon, and runs no check", async () => {
    const root = scratch.make();
    const pkg = adultPackage(join(root, "adult"));
    const output = capture();
    const result = await run(root, {
      cwd: pkg,
      io: output.io,
      node: fakeNode(root),
      env: fakeEnv(root),
      stopDaemon: true,
    });
    expect(result.exitCode).toBe(0);
    expect(result.packages[0]?.status).toBe("daemon-stopped");
    expect(recordedArgs(root).slice(1)).toEqual(["--stop-daemon", "--package", pkg]);
    expect(output.stdout()).toContain("✓ starship oracle @fixture/adult: daemon stopped");
  });
});

describe("starship oracle and stop signals", () => {
  test("forwards SIGINT to the running oracle-gaps, waits for it, checks no further package, and removes its handlers", async () => {
    const root = scratch.make();
    const workspace = join(root, "repo");
    writeFiles(workspace, {
      "package.json": JSON.stringify({ name: "repo", private: true, workspaces: ["packages/*"] }),
    });
    adultPackage(join(workspace, "packages", "a"), "@fixture/a");
    adultPackage(join(workspace, "packages", "b"), "@fixture/b");
    const relay = fakeSignals();
    const output = capture((text) => {
      if (text === "ready\n") {
        relay.emit("SIGINT");
      }
    });
    const result = await run(root, {
      cwd: workspace,
      io: output.io,
      node: fakeNode(root),
      env: fakeEnv(root, { ORACLE_FAKE_WAIT: "1" }),
      signals: relay.signals,
    });
    expect(result.exitCode).toBe(130);
    expect(result.packages.map((report) => [report.name, report.status])).toEqual([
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
      node: fakeNode(root),
      env: fakeEnv(root),
      signals,
    });
    expect(result.exitCode).toBe(143);
    expect(result.packages).toEqual([]);
  });
});
