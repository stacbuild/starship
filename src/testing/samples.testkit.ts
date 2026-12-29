import { Array, Function, Option, Order, String } from "effect";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { findPostgres } from "./postgres/binaries.ts";

export const CLI = join(import.meta.dir, "cli.ts");

export const PROCESS_TIMEOUT_MS = 20_000;

type SampleRun = {
  readonly exitCode: number;
  readonly output: string;
  readonly passed: ReadonlyArray<string>;
  readonly failed: ReadonlyArray<string>;
};

type Environment = Readonly<Record<string, string | undefined>>;

const unescape = (text: string): string =>
  String.replaceAll(
    "&amp;",
    "&",
  )(
    String.replaceAll(
      "&gt;",
      ">",
    )(
      String.replaceAll(
        "&lt;",
        "<",
      )(
        String.replaceAll(
          "&#39;",
          "'",
        )(String.replaceAll("&apos;", "'")(String.replaceAll("&quot;", '"')(text))),
      ),
    ),
  );

export const samplePath = (name: string): string =>
  isAbsolute(name) ? name : join(import.meta.dir, "samples", name);

function resultsOf(report: string): Pick<SampleRun, "passed" | "failed"> {
  const passed: Array<string> = [];
  const failed: Array<string> = [];
  const xml = existsSync(report) ? readFileSync(report, "utf8") : "";
  for (const match of String.matchAll(
    /<testcase name="([^"]*)"[^>]*?(\/>|>([\s\S]*?)<\/testcase>)/g,
  )(xml)) {
    const isFailure = String.includes("<failure")(match[3] ?? "");
    (isFailure ? failed : passed).push(unescape(match[1] ?? ""));
  }
  return { passed: Array.sort(passed, Order.String), failed: Array.sort(failed, Order.String) };
}

async function runReported(
  command: ReadonlyArray<string>,
  cwd: string,
  env: Environment,
): Promise<SampleRun> {
  const dir = mkdtempSync(join(tmpdir(), "starship-sample-"));
  const report = join(dir, "junit.xml");
  try {
    const child = Bun.spawn(
      [process.execPath, ...command, "--reporter=junit", `--reporter-outfile=${report}`],
      { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1", ...env } },
    );
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { exitCode, output: stdout + stderr, ...resultsOf(report) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const runSample = (name: string): Promise<SampleRun> =>
  runReported(
    ["test", `--preload=${join(import.meta.dir, "guard.ts")}`, samplePath(name)],
    process.cwd(),
    {},
  );

export const runCli: {
  (options?: {
    readonly cwd?: string;
    readonly env?: Environment;
  }): (args: ReadonlyArray<string>) => Promise<SampleRun>;
  (
    args: ReadonlyArray<string>,
    options?: { readonly cwd?: string; readonly env?: Environment },
  ): Promise<SampleRun>;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  (
    args: ReadonlyArray<string>,
    options: { readonly cwd?: string; readonly env?: Environment } = {},
  ): Promise<SampleRun> =>
    runReported([CLI, ...args], options.cwd ?? process.cwd(), options.env ?? {}),
);

export const shell = (script: string, ...args: ReadonlyArray<string>): Promise<number> =>
  Bun.spawn(["/bin/sh", "-c", script, "sh", ...args]).exited;

export const untilWritten = (file: string): Promise<number> =>
  shell(
    'i=0; while [ ! -s "$1" ] && [ $i -lt 200 ]; do sleep 0.05; i=$((i + 1)); done; [ -s "$1" ]',
    file,
  );

const ANY_ALIVE = 'for p in "$@"; do ps -o stat= -p "$p" | grep -qv Z && exit 0; done; exit 1';

export async function haveEnded(...pids: ReadonlyArray<number>): Promise<boolean> {
  const args = Array.map(pids, globalThis.String);
  await shell(
    `i=0; while (${ANY_ALIVE}) && [ $i -lt 50 ]; do sleep 0.1; i=$((i + 1)); done`,
    ...args,
  );
  return (await shell(ANY_ALIVE, ...args)) === 1;
}

const MAJORS: ReadonlyArray<number> = [18, 17, 16, 15, 14];

const hasPostgres = (major: number): boolean => {
  try {
    findPostgres(major);
    return true;
  } catch {
    return false;
  }
};

export const installedMajor = (): number | undefined =>
  Option.getOrUndefined(Array.findFirst(MAJORS, hasPostgres));
