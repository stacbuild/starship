import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { OracleCache } from "../oracle-cache.ts";
import { oracleCache } from "../oracle-cache.ts";
import type { OracleSignal } from "../signals.ts";
import type { EngineBuild } from "./build.ts";
import { enginePath } from "./build.ts";
import type { PackageCheck } from "./checks.ts";
import { readChecks } from "./checks.ts";

export const BUILT = "a built engine";

export type FakeStart = {
  readonly replies?: ReadonlyArray<string>;
  readonly results?: string;
  readonly waitsFor?: string;
  readonly exitCode?: number;
};

const CACHE = "cache";
const ASKED = "asked.json";

const FAKE_BUN = [
  `#!${process.execPath}`,
  "const [mode, first, second] = process.argv.slice(2);",
  'if (mode !== "--aot-program-file") {',
  `  await Bun.write(second, ${JSON.stringify(BUILT)});`,
  "  process.exit();",
  "}",
  "const starts = Bun.file(`${import.meta.path}.json`);",
  "const [start, ...later] = await starts.json();",
  "await Bun.write(starts, JSON.stringify(later));",
  "const asked = await Bun.stdin.text();",
  `await Bun.write("${ASKED}", asked);`,
  "if (start.waitsFor !== undefined) {",
  "  await fetch(start.waitsFor);",
  "}",
  "for (const [check, { args }] of JSON.parse(asked).entries()) {",
  "  if (start.results !== undefined) {",
  '    await Bun.write(`${args[args.indexOf("--out") + 1]}/results.json`, start.results);',
  "  }",
  "  if (start.replies === undefined) {",
  '    console.log(JSON.stringify({ check, code: 0, stdout: "", stderr: "" }));',
  "  }",
  "}",
  "for (const reply of start.replies ?? []) {",
  "  console.log(reply);",
  "}",
  "process.exitCode = start.exitCode ?? 0;",
  "",
].join("\n");

export const fakeBun = (dir: string, ...starts: ReadonlyArray<FakeStart>): string => {
  const path = join(dir, "fake-bun");
  writeFileSync(path, FAKE_BUN, { mode: 0o755 });
  writeFileSync(`${path}.json`, JSON.stringify(starts));
  return path;
};

export const checksAsked = (engineRoot: string): ReadonlyArray<PackageCheck> => {
  const asked = join(engineRoot, ASKED);
  return existsSync(asked) ? readChecks(readFileSync(asked, "utf8")) : [];
};

export const cacheIn = (root: string): OracleCache =>
  oracleCache({
    root,
    env: { STARSHIP_CACHE_DIR: join(root, CACHE) },
    tell: () => undefined,
  });

type Told = { readonly build: EngineBuild; readonly told: ReadonlyArray<string> };

export const buildIn = (
  root: string,
  {
    received,
    starts = [],
    cache = cacheIn(root),
  }: {
    received?: OracleSignal;
    starts?: ReadonlyArray<FakeStart>;
    cache?: OracleCache;
  } = {},
): Told => {
  const told: Array<string> = [];
  return {
    told,
    build: {
      root,
      cache,
      bun: fakeBun(root, ...starts),
      signals: { received: () => received, track: () => () => undefined },
      tell: (line) => {
        told.push(line);
      },
    },
  };
};

export const writeOldEngine = (path: string, age: number): string => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "an engine");
  const then = new Date(Date.now() - age);
  utimesSync(path, then, then);
  utimesSync(dirname(path), then, then);
  return path;
};

export const writeEngine = async (root: string): Promise<string> =>
  writeOldEngine(await enginePath(root, cacheIn(root)), 0);

export const enginesOf = (root: string): string => join(cacheIn(root).folder, "engine");
