import { Array, Option, Record, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startCacheService } from "./cache-service.testkit.ts";

const BUNDLE = join(import.meta.dir, "bundle/index.mjs");
const ENGINES = "home/.cache/starship/oracle/engine";
const RESULTS = "home/.cache/starship/oracle/results";
const STATE = /^(?<name>.+)<<(?<end>.+)\n(?<value>[\s\S]*?)\n\k<end>$/gm;

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) {
    await cleanup();
  }
});

function cacheService() {
  const service = startCacheService();
  cleanups.push(service.stop);
  return service;
}

function stateIn(file: string): Readonly<Record<string, string>> {
  return Record.fromEntries(
    Array.map([...String.matchAll(STATE)(readFileSync(file, "utf8"))], ({ groups = {} }) => [
      `STATE_${groups["name"]}`,
      groups["value"] ?? "",
    ]),
  );
}

function temporaryDirectory(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "starship-oracle-cache-")));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function job(run: string, service: string, env: Readonly<Record<string, string>> = {}) {
  const dir = temporaryDirectory();
  const state = join(dir, "state");
  writeFileSync(state, "");
  const step = async (saved: Readonly<Record<string, string>>) => {
    const child = Bun.spawn(["node", BUNDLE], {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        HOME: join(dir, "home"),
        RUNNER_TEMP: dir,
        TMPDIR: dir,
        GITHUB_STATE: state,
        GITHUB_RUN_ID: run,
        GITHUB_RUN_ATTEMPT: "1",
        INPUT_KEY: "billing",
        RUNNER_OS: "Linux",
        RUNNER_ARCH: "X64",
        ACTIONS_CACHE_URL: service,
        ACTIONS_RUNTIME_TOKEN: "token",
        ...env,
        ...saved,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    return stdout;
  };
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  write("bun.lock", "a lockfile");
  return {
    write,
    has: (path: string) => existsSync(join(dir, path)),
    main: () => step({}),
    post: () => step(stateIn(state)),
  };
}

describe("the oracle-cache action", () => {
  test("gives the next job the engine and saves nothing when that job changes nothing", async () => {
    const service = cacheService();
    const first = job("1", service.url);
    expect(await first.main()).toMatch(/No cache found for: oracle-engine-Linux-X64-[0-9a-f]{16}-/);
    first.write(`${ENGINES}/a/oracle`, "an engine");
    expect(await first.post()).toMatch(/Cache saved with key: oracle-engine-.*-1-1/);

    const second = job("2", service.url);
    expect(await second.main()).toMatch(/Cache restored from key: oracle-engine-.*-1-1/);
    expect(second.has(`${ENGINES}/a/oracle`)).toBe(true);
    expect(
      String.match(/Nothing new to save/g)(await second.post()).pipe(Option.getOrNull),
    ).toHaveLength(2);
    expect(service.keys()).toHaveLength(1);

    const third = job("3", service.url);
    third.write("bun.lock", "a lockfile with unrelated web deps");
    expect(await third.main()).toMatch(/Cache restored from key: oracle-engine-.*-1-1/);
    expect(third.has(`${ENGINES}/a/oracle`)).toBe(true);
    expect(
      String.match(/Nothing new to save/g)(await third.post()).pipe(Option.getOrNull),
    ).toHaveLength(2);
    expect(service.keys()).toHaveLength(1);
  });

  test("replaces an outdated engine and keeps the results of every package", async () => {
    const service = cacheService();
    const first = job("1", service.url);
    await first.main();
    first.write(`${ENGINES}/a/oracle`, "an engine");
    first.write(`${RESULTS}/a/1.json.zst`, "a result");
    await first.post();

    const second = job("2", service.url);
    await second.main();
    second.write(`${ENGINES}/b/oracle`, "the next engine");
    second.write(`${RESULTS}/b/2.json.zst`, "another result");
    await second.post();
    expect(service.keys()).toHaveLength(4);

    const third = job("3", service.url);
    const log = await third.main();
    expect(log).toMatch(/Cache restored from key: oracle-engine-.*-2-1/);
    expect(log).toContain("Cache restored from key: oracle-results-billing-2-1");
    expect(
      Array.map(
        [
          `${ENGINES}/a/oracle`,
          `${ENGINES}/b/oracle`,
          `${RESULTS}/a/1.json.zst`,
          `${RESULTS}/b/2.json.zst`,
        ],
        third.has,
      ),
    ).toEqual([false, true, true, true]);
  });

  test("gives the next job the inputs of the last results, so that it can say what changed", async () => {
    const service = cacheService();
    const first = job("1", service.url);
    await first.main();
    first.write(`${RESULTS}/a.zst`, "a result");
    first.write(`${RESULTS}/.last/billing.json`, "the inputs of that result");
    await first.post();

    const second = job("2", service.url);
    await second.main();
    expect(second.has(`${RESULTS}/.last/billing.json`)).toBe(true);
  });

  test("leaves the work to a remote cache that the job has", async () => {
    const service = cacheService();
    const { main, post, write } = job("1", service.url, {
      TURBO_API: "https://cache.example.com",
      TURBO_TOKEN: "a token",
    });
    expect(await main()).toContain("TURBO_API and TURBO_TOKEN are set");
    write(`${ENGINES}/a/main.js`, "an engine");
    await post();
    expect(service.keys()).toEqual([]);
  });
});
