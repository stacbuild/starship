import { Array, Option, Record, Result, Schema, String } from "effect";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Tree } from "./source.ts";

const REPO = join(import.meta.dir, "..");
const PACKAGE = "@stacbuild/starship";
const TIMEOUT_MS = 600_000;
const PASSED_ENV: ReadonlyArray<string> = ["HOME", "LANG", "PATH", "USER"];
const NOT_COPIED: ReadonlySet<string> = new Set(["EVAL.md", ".prettierignore", "bun.lock"]);

const Json = Schema.Record(Schema.String, Schema.Json);
const Dependencies = Schema.Record(Schema.String, Schema.String);

export type Run = {
  readonly command: string;
  readonly exitCode: number;
  readonly stdout: string;
  readonly output: string;
};

export type Workspace = {
  readonly root: string;
  readonly run: (args: ReadonlyArray<string>) => Promise<Run>;
};

export function readJson(text: string): Record<string, Schema.Json> {
  return Result.getOrThrow(Schema.decodeResult(Schema.fromJsonString(Json))(text));
}

export function toJson(value: unknown): string {
  return Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))(value),
  );
}

export function tail(run: Run): string {
  const lines = Array.filter(
    String.split(run.output, "\n"),
    (line) => String.trim(line) !== "" && !/^oracle-gaps: (?:note|progress)/.test(line),
  );
  return Array.join(Array.takeRight(lines, 12), "\n");
}

async function spawn(
  args: ReadonlyArray<string>,
  cwd: string,
  env: Readonly<Record<string, string>>,
): Promise<Run> {
  const child = Bun.spawn([...args], {
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: TIMEOUT_MS,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return {
    command: Array.join(args, " "),
    exitCode,
    stdout,
    output: `${stdout}${stderr}`,
  };
}

function childEnv(scratch: string): Readonly<Record<string, string>> {
  return {
    ...Record.fromEntries(
      Array.flatMap(PASSED_ENV, (name) => {
        const value = process.env[name];
        return value === undefined ? [] : [[name, value] as const];
      }),
    ),
    TMPDIR: scratch,
    NO_COLOR: "1",
    TURBO_CACHE: "local:rw,remote:-",
  };
}

function requirePass(run: Run): Run {
  if (run.exitCode !== 0) {
    throw new Error(`${run.command} exited ${run.exitCode}\n${tail(run)}`);
  }
  return run;
}

export function makeScratch({
  command,
  keep,
}: {
  readonly command: string;
  readonly keep: boolean;
}): string {
  const root = realpathSync(mkdtempSync(`/tmp/starship-eval-${command}-`));
  if (!keep) {
    process.once("exit", () => {
      rmSync(root, { recursive: true, force: true });
    });
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.once(signal, () => process.exit(130));
    }
  }
  return root;
}

export async function packStarship({
  scratch,
  distPath,
}: {
  readonly scratch: string;
  readonly distPath: string | undefined;
}): Promise<{ readonly dist: string; readonly tarball: string }> {
  const dist = resolve(distPath ?? join(REPO, "dist"));
  const env = childEnv(scratch);
  if (!existsSync(join(dist, "package.json"))) {
    if (distPath !== undefined) {
      throw new Error(`--starship-dist ${distPath} holds no package.json`);
    }
    process.stderr.write("building dist/\n");
    requirePass(await spawn([process.execPath, "run", "build"], REPO, env));
  }
  const packed = join(scratch, "pack");
  mkdirSync(packed, { recursive: true });
  requirePass(
    await spawn([process.execPath, "pm", "pack", "--quiet", "--destination", packed], dist, env),
  );
  const file = Option.getOrUndefined(
    Array.head([...new Bun.Glob("*.tgz").scanSync({ cwd: packed })]),
  );
  if (file === undefined) {
    throw new Error(`bun pm pack wrote no tarball for ${dist}`);
  }
  return { dist, tarball: join(packed, file) };
}

function wireStarship(root: string, tarball: string): void {
  const path = join(root, "package.json");
  const manifest = readJson(readFileSync(path, "utf8"));
  const declared = Option.getOrElse(
    Schema.decodeUnknownOption(Dependencies)(manifest["devDependencies"]),
    () => ({}),
  );
  writeFileSync(
    path,
    `${toJson({ ...manifest, devDependencies: { ...declared, [PACKAGE]: `file:${tarball}` } })}\n`,
  );
}

function copySkills(root: string): void {
  cpSync(join(root, "node_modules", PACKAGE, "skills"), join(root, ".agents/skills"), {
    recursive: true,
  });
  mkdirSync(join(root, ".claude"), { recursive: true });
  symlinkSync("../.agents/skills", join(root, ".claude/skills"), "dir");
}

export async function openWorkspace({
  tree,
  scratch,
  name,
  tarball,
}: {
  readonly tree: Tree;
  readonly scratch: string;
  readonly name: string;
  readonly tarball: string;
}): Promise<Workspace> {
  const root = join(scratch, name);
  const temporary = join(scratch, `${name}-tmp`);
  mkdirSync(temporary, { recursive: true });
  for (const file of Array.filter(tree.files, (path) => !NOT_COPIED.has(path))) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(tree.root, file), join(root, file));
  }
  wireStarship(root, tarball);
  const env = childEnv(temporary);
  const run = (args: ReadonlyArray<string>): Promise<Run> => spawn(args, root, env);
  const bin = (command: string): string => join(root, "node_modules/.bin", command);
  requirePass(await run([process.execPath, "install", "--ignore-scripts"]));
  copySkills(root);
  requirePass(await run(["git", "init", "--quiet"]));
  requirePass(await run(["git", "add", "--all"]));
  return {
    root,
    run: async (args) => {
      const [command = "", ...rest] = args;
      const result = await run([command === "bun" ? process.execPath : bin(command), ...rest]);
      return { ...result, command: Array.join(args, " ") };
    },
  };
}
