import { Array, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const FORGE = `
export const cache = ({ key, paths, restoreKeys }) => ({
  do: async (ctx) => {
    console.log("restore " + restoreKeys.join(",") + " to " + paths);
    ctx.afterJob(() => console.log("save " + key), { name: "Save cache " + key });
  },
});
`;

const JOB = `
import { mkdirSync, writeFileSync } from "node:fs";
import { oracleCache } from "./source.ts";
const hooks = [];
const ctx = { workspace: import.meta.dir, afterJob: (run, options) => hooks.push([run, options?.name]) };
await oracleCache({ key: "billing" }).do(ctx);
for (const name of process.argv.slice(2)) {
  mkdirSync(".cache/starship/oracle/engine/" + name, { recursive: true });
  writeFileSync(".cache/starship/oracle/engine/" + name + "/main.js", "an engine");
}
for (let hook = hooks.pop(); hook !== undefined; hook = hooks.pop()) {
  await hook[0](ctx);
}
`;

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function jobThatBuilds(...engines: ReadonlyArray<string>): Promise<ReadonlyArray<string>> {
  const dir = mkdtempSync(join(tmpdir(), "starship-source-cache-"));
  dirs.push(dir);
  for (const name of ["source.ts", "caches.ts"]) {
    copyFileSync(join(import.meta.dir, name), join(dir, name));
  }
  const forge = join(dir, "node_modules/@tanstack-source/ci/index.js");
  mkdirSync(dirname(forge), { recursive: true });
  writeFileSync(forge, FORGE);
  writeFileSync(join(dir, "job.ts"), JOB);
  const child = Bun.spawn([process.execPath, "job.ts", ...engines], {
    cwd: dir,
    env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir },
    stdout: "pipe",
    stderr: "inherit",
  });
  const text = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  return Array.map(
    Array.map(String.split(String.trim(text), "\n"), (line) =>
      String.replace(/[0-9a-f-]{36}$/, "ID")(String.replaceAll(/-[0-9a-f]{16}-/g, "-HASH-")(line)),
    ),
    (line) => String.replaceAll(`${process.platform}-${process.arch}`, "MACHINE")(line),
  );
}

const RESTORES = [
  "restore oracle-engine-MACHINE-HASH-,oracle-engine-MACHINE- to ~/.cache/starship/oracle/engine",
  "restore oracle-results-billing- to ~/.cache/starship/oracle/results",
];

describe("the oracleCache step of TanStack Source", () => {
  test("saves the engine that the job built", async () => {
    expect(await jobThatBuilds("a")).toEqual([...RESTORES, "save oracle-engine-MACHINE-HASH-ID"]);
  });

  test("saves nothing when the job wrote nothing", async () => {
    expect(await jobThatBuilds()).toEqual(RESTORES);
  });
});
