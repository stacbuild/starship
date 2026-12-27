import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Result } from "effect";
import { discoverWorkspaces } from "../dag/index.ts";
import { processSignals } from "../oracle/signals.ts";

export type Commit = {
  readonly sha: string;
  readonly short: string;
  readonly subject: string;
  readonly topLevel: string;
  readonly prefix: string;
};

export type Baseline = {
  readonly root: string;
  readonly notice: string | undefined;
  readonly dispose: () => void;
};

type Trees = { readonly from: string; readonly to: string };

const PACKAGES = "node_modules";

const LOCKFILES: ReadonlyArray<string> = ["bun.lock", "bun.lockb"];

const STOPS = [
  { signal: "SIGINT", exitCode: 130 },
  { signal: "SIGTERM", exitCode: 143 },
] as const;

const HOOK_VARIABLES: ReadonlySet<string> = new Set([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
]);

type GitRun = { readonly exitCode: number; readonly out: string; readonly error: string };

function git(cwd: string, ...args: ReadonlyArray<string>): GitRun {
  const run = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !HOOK_VARIABLES.has(name)),
      ),
      GIT_LFS_SKIP_SMUDGE: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: run.exitCode,
    out: run.stdout.toString("utf8").trimEnd(),
    error: run.stderr.toString("utf8").trim(),
  };
}

export function resolveCommit(root: string, revision: string): Result.Result<Commit, string> {
  const place = git(root, "rev-parse", "--show-toplevel", "--show-prefix");
  if (place.exitCode !== 0) {
    return Result.fail(`--since needs a git repository: ${place.error}`);
  }
  const [topLevel = root, prefix = ""] = place.out.split("\n");
  const shown = git(
    root,
    "log",
    "-1",
    "--no-show-signature",
    "--format=%H%n%h%n%s",
    "--end-of-options",
    `${revision}^{commit}`,
  );
  const [sha = "", short = "", subject = ""] = shown.out.split("\n");
  return shown.exitCode === 0 && sha !== ""
    ? Result.succeed({ sha, short, subject, topLevel: realpathSync(topLevel), prefix })
    : Result.fail(
        `--since names no commit in this repository: ${revision}. In a shallow clone, fetch it first.`,
      );
}

function isDirectory(path: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

function linkTarget(path: string, { from, to }: Trees): string {
  const real = realpathSync(path);
  const inside = relative(from, real);
  return inside.startsWith("..") || inside.split("/").includes(PACKAGES) ? real : join(to, inside);
}

function linkPackages(source: string, target: string, trees: Trees): void {
  mkdirSync(target, { recursive: true });
  for (const { name } of readdirSync(source, { withFileTypes: true })) {
    const path = join(source, name);
    if ((name.startsWith(".") && name !== ".bin") || !existsSync(path)) {
      continue;
    }
    if (name.startsWith("@")) {
      linkPackages(path, join(target, name), trees);
      continue;
    }
    const linked = linkTarget(path, trees);
    if (existsSync(linked)) {
      symlinkSync(linked, join(target, name));
    }
  }
}

function packageDirs(root: string, prefix: string): ReadonlySet<string> {
  return new Set([
    ".",
    ...discoverWorkspaces(root).workspaces.map(({ dir }) => join(prefix, dir)),
    join(prefix, "."),
  ]);
}

function linkInstalled(trees: Trees, dirs: ReadonlySet<string>): void {
  for (const dir of dirs) {
    const source = join(trees.from, dir, PACKAGES);
    const target = join(trees.to, dir, PACKAGES);
    if (isDirectory(source) && isDirectory(join(trees.to, dir))) {
      rmSync(target, { recursive: true, force: true });
      linkPackages(source, target, trees);
    }
  }
}

async function installPackages(root: string): Promise<string | undefined> {
  const child = Bun.spawn([process.execPath, "install", "--frozen-lockfile", "--ignore-scripts"], {
    cwd: root,
    env: { ...process.env, BUN_BE_BUN: "1" },
    stdin: "ignore",
    stdout: "ignore",
    stderr: "pipe",
  });
  const [error, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
  return exitCode === 0 ? undefined : (error.trim().split("\n").at(-1) ?? `exit ${exitCode}`);
}

async function addPackages(trees: Trees, commit: Commit): Promise<string | undefined> {
  const root = join(trees.to, commit.prefix);
  const dirs = packageDirs(root, commit.prefix);
  const changed =
    LOCKFILES.some((file) => existsSync(join(root, file))) &&
    git(
      join(trees.from, commit.prefix),
      "diff",
      "--quiet",
      commit.sha,
      "--",
      ...LOCKFILES,
      "patches",
    ).exitCode !== 0;
  const problem = changed ? await installPackages(root) : undefined;
  if (!changed || problem !== undefined) {
    linkInstalled(trees, dirs);
  }
  return problem === undefined
    ? undefined
    : `the packages of ${commit.short} do not install (${problem}), so its check used the packages installed now`;
}

export async function checkoutBaseline(commit: Commit): Promise<Result.Result<Baseline, string>> {
  const { topLevel, prefix } = commit;
  const parent = realpathSync(mkdtempSync(join(tmpdir(), "starship-since-")));
  const tree = join(parent, "tree");
  const listeners = STOPS.map(({ signal, exitCode }) => ({
    signal,
    listener: (): void => {
      dispose();
      process.exit(exitCode);
    },
  }));
  const dispose = (): void => {
    for (const { signal, listener } of listeners) {
      processSignals.off(signal, listener);
    }
    git(topLevel, "worktree", "remove", "--force", "--force", tree);
    rmSync(parent, { recursive: true, force: true });
  };
  for (const { signal, listener } of listeners) {
    processSignals.on(signal, listener);
  }
  try {
    const added = git(topLevel, "worktree", "add", "--detach", "--quiet", tree, commit.sha);
    if (added.exitCode !== 0) {
      dispose();
      return Result.fail(`git cannot check out ${commit.short}: ${added.error}`);
    }
    const notice = await addPackages({ from: topLevel, to: tree }, commit);
    return Result.succeed({ root: join(tree, prefix), notice, dispose });
  } catch (error) {
    dispose();
    return Result.fail(
      `cannot prepare ${commit.short}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
