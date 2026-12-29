import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Array, Result, Schema, String } from "effect";
import { checkoutBaseline, resolveCommit } from "./baseline.ts";
import { parseCheckArgs } from "./check-args.ts";
import {
  check,
  commit,
  FILES,
  git,
  law,
  OLD_DASH,
  removeRepos,
  repo,
  write,
} from "./check-repo.testkit.ts";
import { runCli } from "./index.ts";
import { PACKAGE_ROOT } from "./package-root.ts";

afterEach(removeRepos);

const labeled = (stdout: string, label: "new" | "inherited"): ReadonlyArray<string> =>
  Array.filter(String.split(stdout, "\n"), (line) => String.startsWith(`  [${label}]`)(line));

const lockfile = (dependencies: string): string =>
  `{\n  "lockfileVersion": 1,\n  "configVersion": 1,\n  "workspaces": { "": { "name": "acme"${dependencies} } },\n  "packages": {}\n}\n`;

describe("starship check --since", () => {
  test("labels lint, type, format, and dead-code findings of the commit as inherited and those on top as new", async () => {
    const root = repo({
      "packages/kit/src/index.ts":
        'export { shipped } from "shipped";\nexport { grow } from "./grow.ts";\nexport const size = 1;\n',
      "packages/kit/src/grow.ts":
        'export const grow = (value: any): number => value;\nexport const spare: number = "1";\n',
      "packages/kit/src/ugly.ts": "export   const ugly = 1\n",
    });
    write(root, {
      "packages/kit/src/grow.ts":
        'export const grow = (value: any): number => value;\n\nexport const spare: number = "1";\n',
      "packages/app/src/index.ts":
        'import { size } from "@acme/kit";\n\nexport const wide: string = size;\nexport const loose = (value: any): number => value;\n',
    });
    write(root, {
      "node_modules/shipped/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "shipped",
          main: "./index.ts",
        }),
      ),
      "node_modules/shipped/index.ts": 'export const shipped: number = "1";\n',
    });
    const before = git(root, "status", "--porcelain");

    const { exitCode, stdout } = await check(root, "--fast", "--since", "HEAD");
    const fresh = Array.join(labeled(stdout, "new"), "\n");
    const inherited = Array.join(labeled(stdout, "inherited"), "\n");

    expect(exitCode).toBe(1);
    expect(stdout).toContain("foundation\n✓ setup: valid\n");
    expect(fresh).toContain("packages/app/src/index.ts(3,14): error TS2322");
    expect(fresh).toMatch(/\[new\] packages\/app\/src\/index\.ts:4 \(.*no-explicit-any\)/);
    expect(fresh).not.toContain("packages/kit");
    expect(inherited).toContain("packages/kit/src/grow.ts(3,14): error TS2322");
    expect(inherited).toMatch(/packages\/kit\/src\/grow\.ts:1 \(.*no-explicit-any\)/);
    expect(inherited).toContain("node_modules/shipped/index.ts(1,14): error TS2322");
    expect(inherited).toContain("packages/kit/src/ugly.ts (starship/unformatted)");
    expect(inherited).toContain("packages/kit/src/ugly.ts (starship/dead-file)");
    expect(inherited).not.toContain("packages/app/src");
    expect(stdout).toContain("✗ typecheck: 1 new, 2 inherited\n");
    expect(stdout).toMatch(/\n✗ check: \d+ new, \d+ inherited since [0-9a-f]+ \(exit 1\)\n$/);

    expect(git(root, "status", "--porcelain")).toBe(before);
    expect(String.split(git(root, "worktree", "list"), "\n")).toHaveLength(1);
  }, 60_000);

  test("exits 0 when every finding is inherited, though a plain check fails", async () => {
    const root = repo({ "NOTES.md": OLD_DASH });
    write(root, { "NOTES.md": `Intro.\n\n${OLD_DASH}` });

    const since = await check(root, "--only=prose", "--since=HEAD");
    expect(since.exitCode).toBe(0);
    expect(since.stdout).toContain("- prose: 0 new, 1 inherited\n  [inherited] NOTES.md:5 ");
    expect(since.stdout).toMatch(/✓ check: 0 new, 1 inherited since .* still fails/);
    expect((await check(root, "--only=prose")).exitCode).toBe(1);

    write(root, { "NOTES.md": "# Notes\n" });
    const clean = await check(root, "--only=prose", "--since=HEAD");
    expect(clean).toMatchObject({ exitCode: 0, stderr: "" });
    expect(clean.stdout).toEndWith("\n✓ check: passed\n");
  });

  test("compares with an older commit, including what later commits added", async () => {
    const root = repo({ "NOTES.md": OLD_DASH });
    const base = git(root, "rev-parse", "HEAD");
    commit(root, { "SLICE.md": "# Slice\n\nNew \u2014 dash.\n" }, "slice");

    const { exitCode, stdout } = await check(root, "--only=prose", "--since", base);
    expect(exitCode).toBe(1);
    expect(labeled(stdout, "new")).toEqual([expect.stringContaining("SLICE.md:3")]);
    expect(labeled(stdout, "inherited")).toEqual([expect.stringContaining("NOTES.md:3")]);
    expect(stdout).toContain("  explain: starship explain starship/");
  });

  test("labels laws that differ from the lock, and keeps the lock directive", async () => {
    const root = repo({ "packages/kit/src/old.oracle.test.ts": law("old-law") });
    write(root, { "packages/kit/src/next.oracle.test.ts": law("next-law") });

    const { exitCode, stdout } = await check(root, "--only=lock", "--since=HEAD");
    expect(exitCode).toBe(1);
    expect(labeled(stdout, "new")).toEqual([
      "  [new] added law next-law (@acme/kit) differs from oracles.lock",
    ]);
    expect(labeled(stdout, "inherited")).toEqual([
      "  [inherited] added law old-law (@acme/kit) differs from oracles.lock",
    ]);
    expect(stdout).toContain("Do not edit `oracles.lock`");
  });

  test("counts every finding as new when the setup of the commit fails", async () => {
    const root = repo({ "starship.config.ts": "export default 1;\n", "NOTES.md": OLD_DASH });
    write(root, FILES);
    const { exitCode, stdout } = await check(root, "--only=prose", "--since=HEAD");
    expect(exitCode).toBe(1);
    expect(stdout).toMatch(/! the setup of [0-9a-f]+ fails, so every finding counts as new/);
    expect(labeled(stdout, "new")).toHaveLength(1);
  });

  test("exits 2 for an unknown commit, outside git, and without a commit argument exits 1", async () => {
    const root = repo();
    const unknown = await check(root, "--only=prose", "--since=nowhere");
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr).toContain("--since names no commit in this repository: nowhere");
    expect(unknown.stdout).toBe("");

    rmSync(join(root, ".git"), { recursive: true });
    const outside = await check(root, "--only=prose", "--since=HEAD");
    expect(outside.exitCode).toBe(2);
    expect(outside.stderr).toContain("--since needs a git repository");

    expect((await check(root, "--since")).exitCode).toBe(1);
    expect(parseCheckArgs(["--since", "--fast"])).toEqual(Result.fail("--since requires a commit"));
    expect(runCli(["check", "--since=HEAD"], root)).toMatchObject({ exitCode: 1 });
  });
});

describe("the baseline checkout", () => {
  test("links installed packages to the working tree's copies and workspace packages to its own", async () => {
    const root = repo();
    const hook = join(root, ".git/hooks/post-checkout");
    writeFileSync(hook, `#!/bin/sh\ntouch ${join(root, "hook-ran")}\n`, { mode: 0o755 });
    const base = Result.getOrThrow(
      await checkoutBaseline(resolveCommit(root, "HEAD").pipe(Result.getOrThrow)),
    );
    try {
      expect(realpathSync(join(base.root, "node_modules/@acme/kit"))).toBe(
        join(base.root, "packages/kit"),
      );
      expect(realpathSync(join(base.root, "node_modules/@stacbuild/starship"))).toBe(
        realpathSync(PACKAGE_ROOT),
      );
      expect(git(base.root, "status", "--porcelain")).toBe("");
      expect(base.notice).toBeUndefined();
    } finally {
      base.dispose();
    }
    expect(existsSync(base.root)).toBe(false);
    expect(existsSync(join(root, "hook-ran"))).toBe(false);
    expect(existsSync(join(root, ".git/worktrees"))).toBe(false);
    expect(git(root, "status", "--porcelain")).toBe("");
  });

  test("installs the packages of the commit when the lockfile changed, and says when it cannot", async () => {
    const root = repo({ "bun.lock": lockfile(', "dependencies": { "gone": "1.0.0" }') });
    write(root, { "bun.lock": lockfile("") });
    const base = Result.getOrThrow(
      await checkoutBaseline(resolveCommit(root, "HEAD").pipe(Result.getOrThrow)),
    );
    try {
      expect(base.notice).toMatch(/the packages of [0-9a-f]+ do not install \(/);
      expect(existsSync(join(base.root, "node_modules/@stacbuild/starship/package.json"))).toBe(
        true,
      );
    } finally {
      base.dispose();
    }
  });

  test("goes away when a signal stops the run", async () => {
    const root = repo();
    const module = Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(
        join(import.meta.dir, "baseline.ts"),
      ),
    );
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `import { Result } from "effect";
import { checkoutBaseline, resolveCommit } from ${module};
const commit = Result.getOrThrow(resolveCommit(${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(root))}, "HEAD"));
const base = Result.getOrThrow(await checkoutBaseline(commit));
process.stdout.write(base.root);
await new Promise(() => { setInterval(() => {}, 1000); });`,
      ],
      { cwd: PACKAGE_ROOT, stdout: "pipe", stderr: "inherit" },
    );
    const { value } = await child.stdout.getReader().read();
    const tree = new TextDecoder().decode(value);
    expect(existsSync(join(tree, "package.json"))).toBe(true);
    child.kill("SIGTERM");
    expect(await child.exited).toBe(143);
    expect(existsSync(tree)).toBe(false);
    expect(existsSync(join(root, ".git/worktrees"))).toBe(false);
  });

  test("checks a repository root below the top level of git", async () => {
    const root = repo();
    commit(root, { "nested/starship.config.ts": "export default {};\n" }, "nested");
    const commitOf = Result.getOrThrow(resolveCommit(join(root, "nested"), "HEAD"));
    const base = Result.getOrThrow(await checkoutBaseline(commitOf));
    try {
      expect(existsSync(join(base.root, "starship.config.ts"))).toBe(true);
      expect(base.root).toEndWith("/tree/nested/");
    } finally {
      base.dispose();
    }
  });
});
