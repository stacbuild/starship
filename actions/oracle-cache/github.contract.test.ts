import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BUNDLE = join(import.meta.dir, "bundle/index.mjs");
const KEY = "starship-billing-Linux-X64-7-2";
const RETRY_TIMEOUT_MS = 30_000;

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function runner() {
  const dir = mkdtempSync(join(tmpdir(), "starship-oracle-cache-"));
  dirs.push(dir);
  const state = join(dir, "state");
  writeFileSync(state, "");
  const run = async (env: Readonly<Record<string, string>>) => {
    const child = Bun.spawn(["node", BUNDLE], {
      cwd: dir,
      env: { PATH: process.env.PATH, RUNNER_TEMP: dir, TMPDIR: dir, GITHUB_STATE: state, ...env },
      stdout: "pipe",
      stderr: "pipe",
    });
    const stdout = await new Response(child.stdout).text();
    return { exitCode: await child.exited, stdout };
  };
  return { dir, state, run };
}

describe("the oracle-cache action without a cache service", () => {
  test(
    "records the key and path for the post step and does not fail the job",
    async () => {
      const { dir, state, run } = runner();
      const { exitCode, stdout } = await run({
        INPUT_KEY: "billing",
        RUNNER_OS: "Linux",
        RUNNER_ARCH: "X64",
        GITHUB_RUN_ID: "7",
        GITHUB_RUN_ATTEMPT: "2",
      });
      expect(exitCode).toBe(0);
      expect(stdout).toContain("No cache found for: starship-billing-Linux-X64-");
      expect(readFileSync(state, "utf8")).toContain(`\n${KEY}\n`);
      expect(readFileSync(state, "utf8")).toContain(`\n${join(dir, "oracle-gaps-*")}\n`);
    },
    RETRY_TIMEOUT_MS,
  );

  test(
    "saves in the post step and does not fail the job",
    async () => {
      const { dir, run } = runner();
      mkdirSync(join(dir, "oracle-gaps-1"));
      writeFileSync(join(dir, "oracle-gaps-1", "evidence.sqlite"), "evidence");
      const { exitCode, stdout } = await run({
        STATE_key: KEY,
        STATE_path: join(dir, "oracle-gaps-*"),
      });
      expect(exitCode).toBe(0);
      expect(stdout).toContain("::warning::Failed to save");
      expect(stdout).not.toContain("No cache found");
    },
    RETRY_TIMEOUT_MS,
  );
});
