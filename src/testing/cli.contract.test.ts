import { Array, Result, Schema, String } from "effect";
import type { Order } from "effect";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runWithin } from "./run-within.ts";
import {
  CLI,
  haveEnded,
  PROCESS_TIMEOUT_MS,
  runCli,
  samplePath,
  untilWritten,
} from "./samples.testkit.ts";

const dirs: Array<string> = [];

const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "starship-cli-"));
  dirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const localeOrder: Order.Order<string> = (a, b) => String.localeCompare(b)(a);

const sorted = (names: ReadonlyArray<string>) => Array.sort(names, localeOrder);

const writeTest = (dir: string, name: string, body = ""): void => {
  mkdirSync(join(dir, dirname(name)), { recursive: true });
  writeFileSync(
    join(dir, name),
    `import { test } from "bun:test";\ntest(${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(name))}, async () => {${body}});\n`,
  );
};

test("kills a run that passes its limit, and every process it started", async () => {
  const pids = join(folder(), "pids");
  const run = await runWithin(
    ["/bin/sh", "-c", 'sleep 300 & echo $! > "$1"; wait', "sh", pids],
    500,
    process.env,
  );
  expect(run).toEqual({ status: 137, overLimit: true });
  expect(await haveEnded(Number(readFileSync(pids, "utf8")))).toBe(true);
  expect(await runWithin(["true"], 10_000, process.env)).toEqual({ status: 0, overLimit: false });
});

test(
  "a run whose starship-test is killed ends, with every process its tests started, even a test that blocks",
  async () => {
    const dir = folder();
    const pids = join(dir, "pids");
    const cli = Bun.spawn([process.execPath, CLI, samplePath("lifeline.sample.ts")], {
      env: { ...process.env, STARSHIP_SAMPLE_PIDS: pids, TMPDIR: dir },
      stdout: "ignore",
      stderr: "ignore",
    });
    expect(await untilWritten(pids)).toBe(0);
    const [sleeper, bunTest] = Array.map(
      String.split(String.trim(readFileSync(pids, "utf8")), " "),
      Number,
    );
    cli.kill("SIGKILL");
    await cli.exited;
    expect(await haveEnded(sleeper ?? 0, bunTest ?? 0)).toBe(true);
  },
  PROCESS_TIMEOUT_MS,
);

test(
  "a run that a signal does not stop is killed after the escalation time",
  async () => {
    const pids = join(folder(), "pids");
    const script = `
    import { runWithin } from ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(join(import.meta.dir, "run-within.ts")))};
    await runWithin(["/bin/sh", "-c", 'trap "" TERM; sleep 300 & echo $! > "$1"; wait', "sh", ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(pids))}], 600_000, process.env, 300);
  `;
    const runner = Bun.spawn([process.execPath, "-e", script], {
      stdout: "ignore",
      stderr: "ignore",
    });
    expect(await untilWritten(pids)).toBe(0);
    runner.kill("SIGTERM");
    expect(await runner.exited).toBe(0);
    expect(await haveEnded(Number(readFileSync(pids, "utf8")))).toBe(true);
  },
  PROCESS_TIMEOUT_MS,
);

test(
  "preloads the real-time guard, so a timer in production code fails the test that waits for it",
  async () => {
    const dir = folder();
    writeFileSync(
      join(dir, "poll.ts"),
      "export const poll = () => new Promise((resolve) => setTimeout(resolve, 150));\n",
    );
    writeTest(dir, "poll.contract.test.ts", 'await (await import("./poll.ts")).poll();');
    const run = await runCli([], { cwd: dir });
    expect(run.exitCode).toBe(1);
    expect(run.failed).toEqual(["poll.contract.test.ts"]);
    expect(run.output).toContain("150 ms armed at poll.ts:1");
  },
  PROCESS_TIMEOUT_MS,
);

test(
  "fails a passing run whose file took longer than its budget, and one that passes the run limit",
  async () => {
    const dir = folder();
    writeTest(dir, "slow.contract.test.ts", 'await Bun.spawn(["sleep", "1.2"]).exited;');
    const slow = await runCli(["--file-budget=1"], { cwd: dir });
    expect(slow.passed).toEqual(["slow.contract.test.ts"]);
    expect(slow.exitCode).toBe(1);
    expect(slow.output).toContain("1 test file(s) over the 1 s budget");
    const hung = await runCli(["--run-limit=1"], { cwd: dir });
    expect(hung.exitCode).not.toBe(0);
    expect(hung.output).toContain("the run passed its 1 s limit and was killed");
  },
  PROCESS_TIMEOUT_MS,
);

test("exits 2 on a flag it cannot read, before it runs a test", async () => {
  const run = await runCli(["--postgres=latest"]);
  expect(run.exitCode).toBe(2);
  expect(run.output).toContain('--postgres takes a positive whole number, not "latest"');
  expect(run.output).toContain("Usage: starship-test");
});

test(
  "leaves oracle and e2e files, in any case, to their own runners, and runs contract files and every other test file",
  async () => {
    const dir = folder();
    const run = [
      "a.contract.test.ts",
      "nested/b.Contract.TEST.tsx",
      "c.test.ts",
      "d.oracle.spec.ts",
      "e.notoracle.test.ts",
      "nested/f.oracle.flow.test.ts",
      "g.e2e.spec.ts",
      "h.note2e.test.ts",
    ];
    const skipped = [
      "i.oracle.test.ts",
      "j.Oracle.TEST.tsx",
      "nested/k.ORACLE.test.mjs",
      "l.e2e.test.ts",
      "nested/m.E2E.Test.tsx",
      "n.e2e.test.mjs",
    ];
    for (const name of [...run, ...skipped]) {
      writeTest(dir, name);
    }
    const cli = await runCli([], { cwd: dir });
    expect(cli.exitCode).toBe(0);
    expect(sorted(cli.passed)).toEqual(sorted(run));
  },
  PROCESS_TIMEOUT_MS,
);

test(
  "passes when a package has only oracle files",
  async () => {
    const dir = folder();
    writeTest(dir, "only.oracle.test.ts");
    expect((await runCli([], { cwd: dir })).exitCode).toBe(0);
  },
  PROCESS_TIMEOUT_MS,
);

test(
  "runs test files in parallel workers (--parallel)",
  async () => {
    const run = await runCli([
      "--parallel=2",
      samplePath("parallel-one.sample.ts"),
      samplePath("parallel-two.sample.ts"),
    ]);
    expect(run.exitCode).toBe(0);
    expect(run.passed).toEqual(["one", "two"]);
  },
  PROCESS_TIMEOUT_MS,
);
