import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { OracleCache } from "./caches.ts";
import { hasNews, oracleCaches, versionsOf } from "./caches.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function workspaceWith(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-oracle-caches-"));
  dirs.push(dir);
  for (const [path, text] of Object.entries(files)) {
    write(dir, path, text);
  }
  return dir;
}

function write(dir: string, path: string, text: string): string {
  const file = join(dir, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

function engineCacheOf(workspace: string, machine = "Linux-X64"): OracleCache {
  const found = oracleCaches({ key: "oracle", machine, workspace }).find(
    ({ name }) => name === "engine",
  );
  if (found === undefined) {
    throw new Error("no engine cache");
  }
  return found;
}

const ENGINE = "node_modules/.starship-oracle/engine/a/oracle";

describe("the engine's cache", () => {
  test("is looked up by machine and lockfile", () => {
    const one = workspaceWith({ "bun.lock": "one" });
    const { prefix } = engineCacheOf(one);
    expect(engineCacheOf(workspaceWith({ "bun.lock": "one" })).prefix).toBe(prefix);
    expect(engineCacheOf(workspaceWith({ "bun.lock": "two" })).prefix).not.toBe(prefix);
    expect(engineCacheOf(one, "Linux-ARM64").prefix).not.toBe(prefix);
  });

  test("shares no key with the evidence of a job, whatever its key", () => {
    const workspace = workspaceWith({});
    const prefixes = ["engine", "oracle-engine"].flatMap((key) =>
      oracleCaches({ key, machine: "Linux-X64", workspace }).map(({ prefix }) => prefix),
    );
    const [engine = ""] = prefixes;
    const evidence = prefixes.filter((prefix) => prefix !== engine);
    expect(evidence).toHaveLength(2);
    expect(evidence.filter((prefix) => engine.startsWith(prefix))).toEqual([]);
  });

  test("has news when an engine with the same name was built again", () => {
    const workspace = workspaceWith({ [ENGINE]: "an engine" });
    const cache = engineCacheOf(workspace);
    const restored = versionsOf(cache);
    expect(hasNews(cache, restored)).toBe(false);
    const later = new Date(Date.now() + 1000);
    utimesSync(join(workspace, ENGINE), later, later);
    expect(hasNews(cache, restored)).toBe(true);
    expect(versionsOf(cache)).toHaveLength(1);
  });

  test("has no news without an engine", () => {
    const cache = engineCacheOf(workspaceWith({}));
    expect(versionsOf(cache)).toEqual([]);
    expect(hasNews(cache, [])).toBe(false);
  });
});
