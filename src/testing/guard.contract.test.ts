import { Array } from "effect";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runSample } from "./samples.testkit.ts";

const dirs: Array<string> = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("fails each test that waits for real time, and only those", async () => {
  const run = await runSample("waits.sample.ts");
  expect(run.failed).toEqual([
    "loops on node:timers/promises' setInterval",
    "polls on setInterval",
    "polls on setInterval(fn, 0)",
    "sleeps on Effect's live clock",
    "sleeps on setTimeout",
    "sleeps with Bun.sleep",
    "sleeps with util.promisify(setTimeout)",
    "waits for AbortSignal.timeout, whose timer is unref'd",
    "waits on scheduler.wait",
  ]);
  expect(run.passed).toEqual([
    "clears a timeout that never fires",
    "leaves a timer that fires during the next test",
    "lets a short timer fire",
    "lets an unref'd timer fire",
    "runs while another test's timer fires",
    "sleeps an hour on the TestClock",
    "sleeps briefly with util.promisify(setTimeout)",
    "waits for a child process",
  ]);
  expect(run.output).toContain("This test waited 160 ms for real time; the limit is 100 ms.");
  expect(run.output).toContain("160 ms armed at src/testing/samples/waits.sample.ts:18");
});

test("refuses concurrent tests, which it cannot tell apart, and fails every test after two overlap", async () => {
  const run = await runSample("concurrent.sample.ts");
  expect(run.failed).toEqual(["four", "three", "two"]);
  expect(run.output).toContain(
    "Concurrent tests (test.concurrent, --concurrent) are not supported",
  );
});

test("charges a beforeAll's sleep to the hooks, failing the next test", async () => {
  const run = await runSample("before-all.sample.ts");
  expect(run.failed).toEqual(["runs after a beforeAll that slept"]);
  expect(run.output).toContain("Hooks outside a test");
  expect(run.output).toContain("waited 150 ms for real time");
});

test("charges an afterAll's sleep to the hooks, failing the run", async () => {
  const run = await runSample("after-all.sample.ts");
  expect(run.passed).toEqual(["runs before an afterAll that sleeps"]);
  expect(run.failed).toHaveLength(1);
  expect(run.output).toContain("Hooks outside a test");
  expect(run.output).toContain("waited 150 ms for real time");
});

test("rejects a timer without a function at once, as Bun does, and not in a later test", async () => {
  const dir = mkdtempSync(join(tmpdir(), "starship-guard-"));
  dirs.push(dir);
  const sample = join(dir, "invalid-callback.sample.js");
  writeFileSync(
    sample,
    Array.join(
      [
        'import { expect, test } from "bun:test";',
        'test("refuses setTimeout without a function", () => {',
        '  expect(() => setTimeout("not a function", 1)).toThrow("setTimeout expects a function");',
        "});",
        'test("refuses setInterval without a function", () => {',
        '  expect(() => setInterval(42, 1)).toThrow("setInterval expects a function");',
        "});",
        'test("runs after them untouched", async () => {',
        "  await Bun.sleep(5);",
        "  expect(true).toBe(true);",
        "});",
        "",
      ],
      "\n",
    ),
  );
  const run = await runSample(sample);
  expect(run.failed).toEqual([]);
  expect(run.passed).toEqual([
    "refuses setInterval without a function",
    "refuses setTimeout without a function",
    "runs after them untouched",
  ]);
});
