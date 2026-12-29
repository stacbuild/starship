import { Array, Function, Order, String } from "effect";
import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

export type Excluded = (relPath: string) => boolean;

export const GENERATED_SEGMENTS: ReadonlyArray<string> = [
  ".git",
  ".entire",
  "node_modules",
  ".turbo",
  ".output",
  ".wrangler",
  ".next",
  "dist",
  "coverage",
];

function normalizePath(path: string): string {
  return String.replaceAll("\\", "/")(path);
}

function gitFiles(root: string): ReadonlyArray<string> | undefined {
  if (!existsSync(join(root, ".git"))) {
    return undefined;
  }
  const git = Bun.spawnSync(
    ["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    {
      cwd: root,
      stdout: "pipe",
      stderr: "ignore",
    },
  );
  return git.exitCode === 0
    ? Array.filter(String.split(git.stdout.toString("utf8"), "\0"), (rel) => rel.length > 0)
    : undefined;
}

function walkFiles(root: string, excluded: Excluded): ReadonlyArray<string> {
  const out: Array<string> = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = normalizePath(relative(root, full));
      if (entry.isSymbolicLink() || excluded(rel)) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        out.push(rel);
      }
    }
  };
  if (existsSync(root)) {
    walk(root);
  }
  return out;
}

type ListFilesOptions = {
  readonly files: ReadonlyArray<string> | undefined;
  readonly excluded: Excluded;
};

export const listFiles: {
  (options: ListFilesOptions): (root: string) => ReadonlyArray<string>;
  (root: string, options: ListFilesOptions): ReadonlyArray<string>;
} = Function.dual(2, (root: string, { files, excluded }: ListFilesOptions): ReadonlyArray<string> =>
  Array.sort(
    Array.filter(
      Array.map(files ?? gitFiles(root) ?? walkFiles(root, excluded), normalizePath),
      (rel) => !excluded(rel),
    ),
    Order.String,
  ),
);
