import { Array, Function, Order, String } from "effect";
import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

const SKIPPED_DIRS = new Set([".git", "node_modules"]);

function inSkippedDir(file: string): boolean {
  return Array.some(String.split(file, "/"), (segment) => SKIPPED_DIRS.has(segment));
}

function gitFiles(
  root: string,
  dirs: ReadonlyArray<string> = [],
): ReadonlyArray<string> | undefined {
  if (!existsSync(join(root, ".git"))) {
    return undefined;
  }
  const git = Bun.spawnSync(
    [
      "git",
      ...(dirs.length === 0 ? [] : ["--literal-pathspecs"]),
      "ls-files",
      "-z",
      "--cached",
      "--others",
      "--exclude-standard",
      "--",
      ...dirs,
    ],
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

const dirSets = new WeakMap<ReadonlyArray<string>, ReadonlySet<string>>();

function dirSetOf(dirs: ReadonlyArray<string>): ReadonlySet<string> {
  const known = dirSets.get(dirs) ?? new Set(dirs);
  dirSets.set(dirs, known);
  return known;
}

export const ownerDir: {
  (file: string): (dirs: ReadonlyArray<string>) => string | undefined;
  (dirs: ReadonlyArray<string>, file: string): string | undefined;
} = Function.dual(2, (dirs: ReadonlyArray<string>, file: string): string | undefined => {
  const known = dirSetOf(dirs);
  for (let end = file.length; end >= 0; end--) {
    if (end === file.length || file[end] === "/") {
      const dir = String.slice(0, end)(file);
      if (known.has(dir)) {
        return dir;
      }
    }
  }
  return known.has(".") ? "." : undefined;
});

export const listDirFiles: {
  (dirs: ReadonlyArray<string>): (root: string) => ReadonlyArray<string>;
  (root: string, dirs: ReadonlyArray<string>): ReadonlyArray<string>;
} = Function.dual(2, (root: string, dirs: ReadonlyArray<string>): ReadonlyArray<string> => {
  if (dirs.length === 0) {
    return [];
  }
  const scoped = dirs.includes(".") ? undefined : gitFiles(root, dirs);
  return scoped === undefined
    ? Array.filter(listRepoFiles(root), (file) => ownerDir(dirs, file) !== undefined)
    : Array.sort(scoped, Order.String);
});
