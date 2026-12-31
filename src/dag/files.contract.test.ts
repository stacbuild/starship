import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Array } from "effect";
import { holds, listDirFiles, listRepoFiles, ownerDir } from "./index.ts";

const roots: Array<string> = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function write(root: string, files: ReadonlyArray<string>, text = ""): void {
  for (const file of files) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

function git(cwd: string, ...args: ReadonlyArray<string>): void {
  expect(
    Bun.spawnSync(["git", ...args], { cwd, stdout: "ignore", stderr: "ignore" }).exitCode,
  ).toBe(0);
}

function scratch(files: ReadonlyArray<string>): string {
  const root = mkdtempSync(join(tmpdir(), "starship-files-"));
  roots.push(root);
  write(root, files);
  return root;
}

const reach = (dir: string): number => (dir === "." ? 0 : dir.length + 1);

const scannedOwner = (dirs: ReadonlyArray<string>, file: string): string | undefined =>
  Array.reduce(dirs, undefined, (best: string | undefined, dir) =>
    holds(dir, file) && (best === undefined || reach(dir) > reach(best)) ? dir : best,
  );

const within = (root: string, dirs: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.filter(listRepoFiles(root), (file) => Array.some(dirs, (dir) => holds(dir, file)));

describe("ownerDir", () => {
  test("names the deepest directory that holds a file, and never a sibling that shares its prefix", () => {
    const dirs = [".", "packages/app", "packages/app-2", "packages/app/tools", "packages"];
    expect(
      Array.map(
        [
          "packages/app/src/index.ts",
          "packages/app-2/src/index.ts",
          "packages/app-3/src/index.ts",
          "packages/app/tools/run.ts",
          "packages/app/tools",
          "packages/app/tools.ts",
          "packages/app",
          "scripts/build.ts",
          "README.md",
        ],
        (file) => ownerDir(dirs, file),
      ),
    ).toEqual([
      "packages/app",
      "packages/app-2",
      "packages",
      "packages/app/tools",
      "packages/app/tools",
      "packages/app",
      "packages/app",
      ".",
      ".",
    ]);
    expect(ownerDir(["packages/app"], "packages/app-2/src/index.ts")).toBeUndefined();
    expect(ownerDir(["packages/app"], "README.md")).toBeUndefined();
    expect(ownerDir([], "README.md")).toBeUndefined();
  });

  test("agrees with a scan of every directory, for any order of the directories and for paths that are not canonical", () => {
    const dirs = [".", "", "a", "a/", "a/b", "a/b/c", "ab", "./a", "/a"];
    const files = [
      "",
      ".",
      "/",
      "a",
      "a/",
      "a//b",
      "a/b",
      "a/b/",
      "a/b/c/d.ts",
      "a/bc/d.ts",
      "ab/c",
      "abc",
      "./a/b",
      "/a/b",
      "//a",
    ];
    const lists = Array.flatMap(dirs, (_, index) => [
      dirs.slice(index),
      Array.reverse(dirs.slice(index)),
      dirs.slice(0, index),
      dirs.slice(index, index + 1),
    ]);
    for (const list of lists) {
      for (const file of files) {
        expect({ list, file, owner: ownerDir(list, file) }).toEqual({
          list,
          file,
          owner: scannedOwner(list, file),
        });
      }
    }
  });
});

describe("listDirFiles", () => {
  test("lists what listRepoFiles lists under the directories of a git repository", () => {
    const root = scratch([
      "README.md",
      "packages/app/src/index.ts",
      "packages/app/tools/run.ts",
      "packages/app-2/src/index.ts",
      "packages/[slug]/src/page.ts",
      "packages/s/src/decoy.ts",
      "packages/generated/src/out.ts",
      "packages/cloned/pkg/src/inner.ts",
      "elsewhere/pkg/src/linked.ts",
    ]);
    symlinkSync("../elsewhere", join(root, "packages/link"), "dir");
    write(root, [".gitignore"], "packages/generated\n");
    git(join(root, "packages/cloned"), "init", "-q");
    git(root, "init", "-q");
    git(root, "add", "packages/app/src", "packages/link");
    write(root, ["packages/app/src/untracked.ts"]);

    expect(listDirFiles(root, ["packages/app"])).toEqual([
      "packages/app/src/index.ts",
      "packages/app/src/untracked.ts",
      "packages/app/tools/run.ts",
    ]);
    expect(listDirFiles(root, ["packages/[slug]"])).toEqual(["packages/[slug]/src/page.ts"]);
    for (const dirs of [
      [],
      ["."],
      [".", "packages/app"],
      ["packages/app/tools", "packages/app"],
      ["packages/app-2", "packages/[slug]"],
      ["packages/generated"],
      ["packages/link"],
      ["packages/link/pkg"],
      ["packages/cloned"],
      ["packages/cloned/pkg"],
      ["packages/absent"],
    ]) {
      expect({ dirs, files: listDirFiles(root, dirs) }).toEqual({
        dirs,
        files: within(root, dirs),
      });
    }
  });

  test("lists what listRepoFiles lists under the directories of a folder without git, and of one whose git listing fails", () => {
    const root = scratch(["README.md", "packages/app/src/index.ts", "packages/app-2/index.ts"]);
    const app = ["packages/app/src/index.ts"];
    expect(listDirFiles(root, ["packages/app"])).toEqual(app);
    write(root, [".git"], "gitdir: nowhere\n");
    expect(listDirFiles(root, ["packages/app"])).toEqual(app);
  });
});
