import { Array, Function, Record, Result, Schema, String } from "effect";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { StarshipConfigInput } from "../core/index.ts";
import { runCheckCommand } from "./index.ts";
import { PACKAGE_ROOT } from "./package-root.ts";

const dirs: Array<string> = [];

export function removeRepos(): void {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

const CONFIG: StarshipConfigInput = {
  workspaces: {
    packages: { "@acme/kit": { kind: "tooling" }, "@acme/app": { kind: "tooling" } },
  },
  packs: [
    { pack: "core" },
    { pack: "oracle", lock: {}, strict: [{ packages: ["@acme/kit"], exclude: ["src"] }] },
  ],
};

export type Files = Readonly<Record<string, string>>;

const TSCONFIG = Result.getOrThrow(
  Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
    extends: "@stacbuild/starship/tsconfig.json",
    compilerOptions: { types: [] },
    include: ["src"],
  }),
);

export const FILES = {
  ".gitignore": "node_modules/\n",
  "package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      name: "acme",
      private: true,
      workspaces: ["packages/*"],
    }),
  ),
  "starship.config.ts": `export default ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))(CONFIG))};\n`,
  "packages/kit/package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      name: "@acme/kit",
      exports: "./src/index.ts",
    }),
  ),
  "packages/kit/tsconfig.json": TSCONFIG,
  "packages/kit/src/index.ts": "export const size = 1;\n",
  "packages/app/package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      name: "@acme/app",
      exports: "./src/index.ts",
      dependencies: { "@acme/kit": "workspace:*" },
    }),
  ),
  "packages/app/tsconfig.json": TSCONFIG,
  "packages/app/src/index.ts":
    'import { size } from "@acme/kit";\n\nexport const wide: number = size;\n',
} satisfies Files;

export const write: {
  (files: Files): (root: string) => void;
  (root: string, files: Files): void;
} = Function.dual(2, (root: string, files: Files): void => {
  for (const [file, text] of Record.toEntries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
});

export function git(root: string, ...args: ReadonlyArray<string>): string {
  const run = Bun.spawnSync(
    ["git", "-c", "user.name=Acme", "-c", "user.email=dev@acme.test", ...args],
    { cwd: root, stdout: "pipe", stderr: "pipe" },
  );
  if (run.exitCode !== 0) {
    throw new Error(`git ${Array.join(args, " ")}: ${run.stderr.toString()}`);
  }
  return String.trim(run.stdout.toString());
}

export const commit: {
  (files: Files, message: string): (root: string) => string;
  (root: string, files: Files, message: string): string;
} = Function.dual(3, (root: string, files: Files, message: string): string => {
  write(root, files);
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--no-gpg-sign", "--message", message);
  return git(root, "rev-parse", "HEAD");
});

export function repo(files: Files = {}): string {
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

export async function check(root: string, ...args: ReadonlyArray<string>): Promise<Run> {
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
  return { exitCode, stdout: Array.join(out, ""), stderr: Array.join(err, "") };
}

export const OLD_DASH = "# Notes\n\nOld \u2014 dash.\n";

export const law = (id: string): string =>
  `import { oracleProperty } from "@stacbuild/starship/oracle";\noracleProperty({ id: "${id}", law: { statement: "Holds." } });\n`;
