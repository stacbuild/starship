import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { startCacheService } from "./cache-service.testkit.ts";

const BUNDLE = join(import.meta.dir, "bundle/index.mjs");
const ENGINES = "node_modules/.starship-oracle/engine";
const EVIDENCE = "oracle-gaps-1/evidence.sqlite";
const RETRY_TIMEOUT_MS = 30_000;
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
  return Object.fromEntries(
    [...readFileSync(file, "utf8").matchAll(STATE)].map(({ groups = {} }) => [
      `STATE_${groups["name"]}`,
      groups["value"] ?? "",
    ]),
  );
}

function temporaryDirectory(): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-oracle-cache-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function machine(service?: string) {
  const temporary = temporaryDirectory();
  return (run: string) => {
    for (const name of readdirSync(temporary)) {
      rmSync(join(temporary, name), { recursive: true, force: true });
    }
    return job(run, temporary, service);
  };
}

function job(run: string, temporary: string, service?: string) {
  const dir = temporaryDirectory();
  const state = join(dir, "state");
  writeFileSync(state, "");
  const step = async (saved: Readonly<Record<string, string>>) => {
    const child = Bun.spawn(["node", BUNDLE], {
      cwd: dir,
      env: {
        PATH: process.env.PATH,
        RUNNER_TEMP: dir,
        TMPDIR: temporary,
        GITHUB_STATE: state,
        GITHUB_RUN_ID: run,
        GITHUB_RUN_ATTEMPT: "1",
        INPUT_KEY: "billing",
        RUNNER_OS: "Linux",
        RUNNER_ARCH: "X64",
        ACTIONS_CACHE_URL: service,
        ACTIONS_RUNTIME_TOKEN: "token",
        ...saved,
      },
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    return stdout;
  };
  const at = (path: string): string =>
    join(path.startsWith("oracle-gaps-") ? temporary : dir, path);
  const write = (path: string, text: string): void => {
    mkdirSync(dirname(at(path)), { recursive: true });
    writeFileSync(at(path), text);
  };
  write("bun.lock", "a lockfile");
  return {
    write,
    has: (path: string) => existsSync(at(path)),
    main: () => step({}),
    post: () => step(stateIn(state)),
  };
}

describe("the oracle-cache action", () => {
  test("gives the next job the engine and saves nothing when that job changes nothing", async () => {
    const service = cacheService();
    const start = machine(service.url);
    const first = start("1");
    expect(await first.main()).toMatch(/No cache found for: oracle-engine-Linux-X64-[0-9a-f]{16}-/);
    first.write(`${ENGINES}/a/oracle`, "an engine");
    expect(await first.post()).toMatch(/Cache saved with key: oracle-engine-.*-1-1/);

    const second = start("2");
    expect(await second.main()).toMatch(/Cache restored from key: oracle-engine-.*-1-1/);
    expect(second.has(`${ENGINES}/a/oracle`)).toBe(true);
    expect((await second.post()).match(/Nothing new to save/g)).toHaveLength(2);
    expect(service.keys()).toHaveLength(1);
  });

  test("replaces an outdated engine and keeps the evidence of every package", async () => {
    const service = cacheService();
    const start = machine(service.url);
    const first = start("1");
    await first.main();
    first.write(`${ENGINES}/a/oracle`, "an engine");
    first.write(EVIDENCE, "evidence");
    await first.post();

    const second = start("2");
    await second.main();
    second.write(`${ENGINES}/b/oracle`, "the next engine");
    second.write("oracle-gaps-2/evidence.sqlite", "more evidence");
    await second.post();
    expect(service.keys()).toHaveLength(4);

    const third = start("3");
    const log = await third.main();
    expect(log).toMatch(/Cache restored from key: oracle-engine-.*-2-1/);
    expect(log).toContain("Cache restored from key: starship-billing-Linux-X64-2-1");
    expect(
      [`${ENGINES}/a/oracle`, `${ENGINES}/b/oracle`, EVIDENCE, "oracle-gaps-2/evidence.sqlite"].map(
        third.has,
      ),
    ).toEqual([false, true, true, true]);
  });

  test(
    "does not fail the job without a cache service",
    async () => {
      const { main } = machine()("1");
      const log = await main();
      expect(log).toContain("::warning::Failed to restore");
      expect(log).toContain("No cache found for: starship-billing-Linux-X64-");
    },
    RETRY_TIMEOUT_MS,
  );
});
