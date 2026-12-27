import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Result } from "effect";
import type { StarshipConfigInput } from "../core/index.ts";
import { checkoutBaseline, resolveCommit } from "./baseline.ts";
import { parseCheckArgs } from "./check-args.ts";
import { runCheckCommand, runCli } from "./index.ts";
import { PACKAGE_ROOT } from "./package-root.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const CONFIG: StarshipConfigInput = {
  workspaces: {
    packages: { "@acme/kit": { kind: "tooling" }, "@acme/app": { kind: "tooling" } },
  },
  packs: [
    { pack: "core" },
    { pack: "oracle", lock: {}, strict: [{ packages: ["@acme/kit"], exclude: ["src"] }] },
  ],
};

type Files = Readonly<Record<string, string>>;

const TSCONFIG = JSON.stringify({
  extends: "@stacbuild/starship/tsconfig.json",
  compilerOptions: { types: [] },
  include: ["src"],
});

const FILES = {
  ".gitignore": "node_modules/\n",
  "package.json": JSON.stringify({ name: "acme", private: true, workspaces: ["packages/*"] }),
  "starship.config.ts": `export default ${JSON.stringify(CONFIG, null, 2)};\n`,
  "packages/kit/package.json": JSON.stringify({ name: "@acme/kit", exports: "./src/index.ts" }),
  "packages/kit/tsconfig.json": TSCONFIG,
  "packages/kit/src/index.ts": "export const size = 1;\n",
  "packages/app/package.json": JSON.stringify({
    name: "@acme/app",
    exports: "./src/index.ts",
    dependencies: { "@acme/kit": "workspace:*" },
  }),
  "packages/app/tsconfig.json": TSCONFIG,
  "packages/app/src/index.ts":
    'import { size } from "@acme/kit";\n\nexport const wide: number = size;\n',
} satisfies Files;

function write(root: string, files: Files): void {
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
}

function git(root: string, ...args: ReadonlyArray<string>): string {
  const run = Bun.spawnSync(
    ["git", "-c", "user.name=Acme", "-c", "user.email=dev@acme.test", ...args],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );
  expect(run.stderr.toString()).not.toContain("fatal");
  return run.stdout.toString().trim();
}

function commit(root: string, files: Files, message: string): string {
  write(root, files);
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--no-gpg-sign", "--message", message);
  return git(root, "rev-parse", "HEAD");
}

function repo(files: Files = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "starship-since-test-")));
  dirs.push(root);
  mkdirSync(join(root, "node_modules/@stacbuild"), { recursive: true });
  mkdirSync(join(root, "node_modules/@acme"), { recursive: true });
  symlinkSync(PACKAGE_ROOT, join(root, "node_modules/@stacbuild/starship"), "dir");
  symlinkSync("../../packages/kit", join(root, "node_modules/@acme/kit"), "dir");
  git(root, "init", "--quiet", "--initial-branch=main");
  commit(root, { ...FILES, ...files }, "foundation");
  return root;
}

type Run = { readonly exitCode: number; readonly stdout: string; readonly stderr: string };

async function check(root: string, ...args: ReadonlyArray<string>): Promise<Run> {
  const out: Array<string> = [];
  const err: Array<string> = [];
  const exitCode = await runCheckCommand(args, root, {
    io: {
      stdout: (text) => {
        out.push(text);
      },
      stderr: (text) => {
        err.push(text);
      },
    },
    today: "2026-06-01",
    checkSkills: false,
  });
  return { exitCode, stdout: out.join(""), stderr: err.join("") };
}

const labeled = (stdout: string, label: "new" | "inherited"): ReadonlyArray<string> =>
  stdout.split("\n").filter((line) => line.startsWith(`  [${label}]`));

const OLD_DASH = "# Notes\n\nOld \u2014 dash.\n";

const law = (id: string): string =>
  `import { oracleProperty } from "@stacbuild/starship/oracle";\noracleProperty({ id: "${id}", law: { statement: "Holds." } });\n`;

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
      "node_modules/shipped/package.json": JSON.stringify({ name: "shipped", main: "./index.ts" }),
      "node_modules/shipped/index.ts": 'export const shipped: number = "1";\n',
    });
    const before = git(root, "status", "--porcelain");

    const { exitCode, stdout } = await check(root, "--fast", "--since", "HEAD");
    const fresh = labeled(stdout, "new").join("\n");
    const inherited = labeled(stdout, "inherited").join("\n");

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
    expect(git(root, "worktree", "list").split("\n")).toHaveLength(1);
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
      await checkoutBaseline(Result.getOrThrow(resolveCommit(root, "HEAD"))),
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
      await checkoutBaseline(Result.getOrThrow(resolveCommit(root, "HEAD"))),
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
    const module = JSON.stringify(join(import.meta.dir, "baseline.ts"));
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `import { Result } from "effect";
import { checkoutBaseline, resolveCommit } from ${module};
const commit = Result.getOrThrow(resolveCommit(${JSON.stringify(root)}, "HEAD"));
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
