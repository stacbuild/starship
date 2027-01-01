import { Array } from "effect";
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

const BROWSER_SERVER = `
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const armLater = (resolve, ms) => {
  const arm = () => setTimeout(resolve, ms);
  arm();
};
export class Frame {
  _startNetworkIdleTimer(ms) {
    return new Promise((resolve) => this._arm(resolve, ms));
  }
  _arm(resolve, ms) {
    setTimeout(resolve, ms);
  }
  waitForTimeout(ms) {
    return sleep(ms);
  }
}
export class DirectFrame {
  _startNetworkIdleTimer(ms) {
    const { promise, resolve } = Promise.withResolvers();
    setTimeout(resolve, ms);
    return promise;
  }
}
export class NestedFrame {
  _startNetworkIdleTimer(ms) {
    return new Promise((resolve) => armLater(resolve, ms));
  }
}
export class AsyncFrame {
  async _startNetworkIdleTimer(ms) {
    await undefined;
    await sleep(ms);
  }
}
export class IntervalFrame {
  _startNetworkIdleTimer(ms) {
    const { promise, resolve } = Promise.withResolvers();
    const timer = setInterval(() => {
      clearInterval(timer);
      resolve();
    }, ms);
    return promise;
  }
}
export class SleepFrame {
  _startNetworkIdleTimer(ms) {
    return Bun.sleep(ms);
  }
}
export class CallbackFrame {
  _startNetworkIdleTimer(callback) {
    return callback();
  }
}
`;

const SNEAKY = `
export function _startNetworkIdleTimer(ms) {
  const { promise, resolve } = Promise.withResolvers();
  setTimeout(resolve, ms);
  return promise;
}
`;

const PLAYWRIGHT = "node_modules/playwright-core/lib/coreBundle.js";
const PATCHRIGHT = "node_modules/patchright-core/lib/coreBundle.js";
const NESTED_PLAYWRIGHT =
  "node_modules/.bun/playwright-core@1.60.0/node_modules/playwright-core/lib/coreBundle.js";

function browserProject(lines: ReadonlyArray<string>, prefix = "starship-guard-"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(dir);
  const sample = join(dir, "browser.sample.js");
  const files: ReadonlyArray<readonly [string, string]> = [
    [join(dir, PLAYWRIGHT), BROWSER_SERVER],
    [join(dir, PATCHRIGHT), BROWSER_SERVER],
    [join(dir, NESTED_PLAYWRIGHT), BROWSER_SERVER],
    [join(dir, "src/sneaky.ts"), SNEAKY],
    [
      sample,
      Array.join(
        [
          'import { afterAll, beforeAll, test } from "bun:test";',
          `import * as playwright from "./${PLAYWRIGHT}";`,
          `import * as patchright from "./${PATCHRIGHT}";`,
          `import * as nested from "./${NESTED_PLAYWRIGHT}";`,
          'import { _startNetworkIdleTimer } from "./src/sneaky.ts";',
          ...lines,
          "",
        ],
        "\n",
      ),
    ],
  ];
  for (const [file, text] of files) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  return sample;
}

const NETWORK_IDLE_TESTS: ReadonlyArray<string> = [
  'test("playwright, direct", () => new playwright.DirectFrame()._startNetworkIdleTimer(150));',
  'test("playwright, through a method", () => new playwright.Frame()._startNetworkIdleTimer(150));',
  'test("playwright, through nested helpers", () => new playwright.NestedFrame()._startNetworkIdleTimer(150));',
  'test("playwright, after an await", () => new playwright.AsyncFrame()._startNetworkIdleTimer(150));',
  'test("playwright, in the .bun store", () => new nested.DirectFrame()._startNetworkIdleTimer(150));',
  'test("patchright, direct", () => new patchright.DirectFrame()._startNetworkIdleTimer(150));',
];
const NETWORK_IDLE_NAMES: ReadonlyArray<string> = [
  "patchright, direct",
  "playwright, after an await",
  "playwright, direct",
  "playwright, in the .bun store",
  "playwright, through a method",
  "playwright, through nested helpers",
];

test("ignores the network idle setTimeout that Playwright and Patchright arm on navigation", async () => {
  const run = await runSample(browserProject(NETWORK_IDLE_TESTS));
  expect(run.failed).toEqual([]);
  expect(run.passed).toEqual(NETWORK_IDLE_NAMES);
  expect(run.exitCode).toBe(0);
});

test("ignores the network idle setTimeout in a project whose path has spaces", async () => {
  const run = await runSample(browserProject(NETWORK_IDLE_TESTS, "starship guard (1) "));
  expect(run.failed).toEqual([]);
  expect(run.passed).toEqual(NETWORK_IDLE_NAMES);
});

test("ignores the network idle setTimeout in beforeAll and afterAll", async () => {
  const run = await runSample(
    browserProject([
      "beforeAll(() => new playwright.DirectFrame()._startNetworkIdleTimer(150));",
      "afterAll(() => new playwright.NestedFrame()._startNetworkIdleTimer(150));",
      'test("runs between hooks that navigate", () => undefined);',
    ]),
  );
  expect(run.failed).toEqual([]);
  expect(run.passed).toEqual(["runs between hooks that navigate"]);
  expect(run.exitCode).toBe(0);
});

test("charges every other wait that resembles the network idle timer", async () => {
  const run = await runSample(
    browserProject([
      'test("playwright waitForTimeout", () => new playwright.Frame().waitForTimeout(150));',
      'test("patchright waitForTimeout", () => new patchright.Frame().waitForTimeout(151));',
      'test("user _startNetworkIdleTimer", () => _startNetworkIdleTimer(152));',
      'test("setInterval in _startNetworkIdleTimer", () => new playwright.IntervalFrame()._startNetworkIdleTimer(153));',
      'test("Bun.sleep in _startNetworkIdleTimer", () => new playwright.SleepFrame()._startNetworkIdleTimer(154));',
      'test("user code called from _startNetworkIdleTimer", () => new playwright.CallbackFrame()._startNetworkIdleTimer(() => _startNetworkIdleTimer(155)));',
    ]),
  );
  expect(run.passed).toEqual([]);
  expect(run.failed).toEqual([
    "Bun.sleep in _startNetworkIdleTimer",
    "patchright waitForTimeout",
    "playwright waitForTimeout",
    "setInterval in _startNetworkIdleTimer",
    "user _startNetworkIdleTimer",
    "user code called from _startNetworkIdleTimer",
  ]);
  for (const ms of [150, 151, 152, 153, 154, 155]) {
    expect(run.output).toContain(`This test waited ${ms} ms for real time`);
  }
  expect(run.output).toMatch(/152 ms armed at \S*src\/sneaky\.ts:4\n/);
  expect(run.output).toMatch(/155 ms armed at \S*src\/sneaky\.ts:4\n/);
});
