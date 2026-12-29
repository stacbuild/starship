import { Array, Function, Order, String } from "effect";
import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const SKIPPED_DIRS = new Set([".git", "node_modules"]);

function inSkippedDir(file: string): boolean {
  return Array.some(String.split(file, "/"), (segment) => SKIPPED_DIRS.has(segment));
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
    ? Array.map(
        Array.filter(
          String.split(git.stdout.toString("utf8"), "\0"),
          (entry) => entry.length > 0 && !inSkippedDir(entry) && existsSync(join(root, entry)),
        ),
        (entry) => String.replaceAll("\\", "/")(entry),
      )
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
        out.push(String.replaceAll("\\", "/")(relative(root, full)));
      }
    }
  };
  walk(root);
  return out;
}

export function listRepoFiles(root: string): ReadonlyArray<string> {
  return Array.sort(gitFiles(root) ?? walkedFiles(root), Order.String);
}

export const holds: {
  (file: string): (dir: string) => boolean;
  (dir: string, file: string): boolean;
} = Function.dual(
  2,
  (dir: string, file: string): boolean =>
    dir === "." || file === dir || String.startsWith(`${dir}/`)(file),
);

function depth(dir: string): number {
  return dir === "." ? 0 : dir.length + 1;
}

export const ownerDir: {
  (file: string): (dirs: ReadonlyArray<string>) => string | undefined;
  (dirs: ReadonlyArray<string>, file: string): string | undefined;
} = Function.dual(2, (dirs: ReadonlyArray<string>, file: string): string | undefined => {
  let best: string | undefined;
  for (const dir of dirs) {
    if (holds(dir, file) && (best === undefined || depth(dir) > depth(best))) {
      best = dir;
    }
  }
  return best;
});
