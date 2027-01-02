import { Array, Option, Record, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { OracleCache } from "./caches.ts";
import { entriesOf, hasNews, oracleCaches } from "./caches.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function workspaceWith(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-oracle-caches-"));
  dirs.push(dir);
  for (const [path, text] of Record.toEntries(files)) {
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
  const env = { STARSHIP_CACHE_DIR: "cache" };
  const found = Option.getOrUndefined(
    Array.findFirst(
      oracleCaches({ key: "oracle", machine, workspace, env }),
      ({ name }) => name === "engine",
    ),
  );
  if (found === undefined) {
    throw new Error("no engine cache");
  }
  return found;
}

const ENGINES = "cache/oracle/engine";

describe("the engine's cache", () => {
  test("is looked up by machine and lockfile, falling back to the machine prefix", () => {
    const one = workspaceWith({ "bun.lock": "one" });
    const engine = engineCacheOf(one);
    const { prefix } = engine;
    expect(engine.restorePrefixes).toEqual([prefix, "oracle-engine-Linux-X64-"]);
    expect(engineCacheOf(workspaceWith({ "bun.lock": "one" })).prefix).toBe(prefix);
    expect(engineCacheOf(workspaceWith({ "bun.lock": "two" })).prefix).not.toBe(prefix);
    expect(engineCacheOf(one, "Linux-ARM64").prefix).not.toBe(prefix);
  });

  test("shares no key with the results of a job, whatever its key", () => {
    const workspace = workspaceWith({});
    const prefixes = Array.flatMap(["engine", "oracle-engine"], (key) =>
      Array.map(
        oracleCaches({ key, machine: "Linux-X64", workspace, env: {} }),
        ({ prefix }) => prefix,
      ),
    );
    const [engine = ""] = prefixes;
    const results = Array.filter(prefixes, (prefix) => prefix !== engine);
    expect(results).toHaveLength(2);
    expect(Array.filter(results, (prefix) => String.startsWith(prefix)(engine))).toEqual([]);
  });

  test("has news only when the job built an engine, and then holds only that one", () => {
    const workspace = workspaceWith({ [`${ENGINES}/a/main.js`]: "an engine" });
    const cache = engineCacheOf(workspace);
    const restored = entriesOf(cache);
    expect(hasNews(cache, restored)).toBe(false);
    write(workspace, `${ENGINES}/b/main.js`, "the next engine");
    expect(hasNews(cache, restored)).toBe(true);
    expect(entriesOf(cache)).toEqual(["b"]);
  });

  test("has no news without an engine", () => {
    const cache = engineCacheOf(workspaceWith({}));
    expect(entriesOf(cache)).toEqual([]);
    expect(hasNews(cache, [])).toBe(false);
  });
});
