import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const SKIPPED_DIRS = new Set([".git", "node_modules"]);

function inSkippedDir(file: string): boolean {
  return file.split("/").some((segment) => SKIPPED_DIRS.has(segment));
}

function gitFiles(root: string): ReadonlyArray<string> | undefined {
  if (!existsSync(join(root, ".git"))) {
    return undefined;
  }
  const git = Bun.spawnSync(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: root, stdout: "pipe", stderr: "ignore" },
  );
  return git.exitCode === 0
    ? git.stdout
        .toString("utf8")
        .split("\0")
        .filter(
          (entry) => entry.length > 0 && !inSkippedDir(entry) && existsSync(join(root, entry)),
        )
        .map((entry) => entry.replaceAll("\\", "/"))
    : undefined;
}

function walkedFiles(root: string): ReadonlyArray<string> {
  const out: Array<string> = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory() && !SKIPPED_DIRS.has(entry.name)) {
        walk(full);
      } else if (entry.isFile()) {
        out.push(relative(root, full).replaceAll("\\", "/"));
      }
    }
  };
  walk(root);
  return out;
}

export function listRepoFiles(root: string): ReadonlyArray<string> {
  return (gitFiles(root) ?? walkedFiles(root)).toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function holds(dir: string, file: string): boolean {
  return dir === "." || file === dir || file.startsWith(`${dir}/`);
}

function depth(dir: string): number {
  return dir === "." ? 0 : dir.length + 1;
}

export function ownerDir(dirs: ReadonlyArray<string>, file: string): string | undefined {
  let best: string | undefined;
  for (const dir of dirs) {
    if (holds(dir, file) && (best === undefined || depth(dir) > depth(best))) {
      best = dir;
    }
  }
  return best;
}
