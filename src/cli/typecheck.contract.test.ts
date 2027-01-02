import { Array, Option, Record, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Pack } from "../core/index.ts";
import { Starship } from "../core/index.ts";
import type { OracleIo } from "../oracle/runner.ts";
import { runFormatCheck } from "./format.ts";
import { checkTypes, runTypecheck } from "./index.ts";
import { PACKAGE_ROOT } from "./package-root.ts";

const TSGO_ROOT = dirname(fileURLToPath(import.meta.resolve("@effect/tsgo/package.json")));

const CLI = join(PACKAGE_ROOT, "src/cli/cli.ts");

const EFFECT_ROOT = dirname(fileURLToPath(import.meta.resolve("effect/package.json")));

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const json = (value: unknown): string =>
  Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(value));

const tsconfig = (preset: "tsconfig.json" | "effect/tsconfig.json"): string =>
  json({ extends: `@stacbuild/starship/${preset}`, include: ["src"] });

const WRONG_TYPE = 'export const count: number = "one";\n';

const FLOATING = Array.join(
  [
    'import { Effect } from "effect";',
    "",
    "export const run = (): void => {",
    "  Effect.succeed(1);",
    "};",
    "",
  ],
  "\n",
);

const configOf = (packs: ReadonlyArray<Pack>) =>
  Starship.define({
    workspaces: { packages: {}, globs: { "packages/*": { kind: "tooling" } } },
    packs: [Starship.boundaries(), ...packs],
  });

type RepoOptions = {
  readonly files: Readonly<Record<string, string>>;
  readonly links?: Readonly<Record<string, string>>;
};

function makeRepo({ files, links = {} }: RepoOptions): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-typecheck-"));
  dirs.push(dir);
  const manifest = json({
    name: "root",
    private: true,
    workspaces: ["packages/*"],
    scripts: { check: "exit 0", fmt: "exit 0" },
  });
  for (const [rel, text] of Record.toEntries({ "package.json": manifest, ...files })) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  for (const [name, target] of Record.toEntries({
    "@stacbuild/starship": PACKAGE_ROOT,
    ...links,
  })) {
    const link = join(dir, "node_modules", name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(target, link, "dir");
  }
  return dir;
}

type CapturedIo = { readonly io: OracleIo; readonly text: () => string };

function captureIo(): CapturedIo {
  const chunks: Array<string> = [];
  const push = (text: string): void => {
    chunks.push(text);
  };
  return { io: { stdout: push, stderr: push }, text: () => Array.join(chunks, "") };
}

describe("starship typecheck", () => {
  test("without Starship.effect() runs bun check on each workspace and on the tsconfigs a solution references", async () => {
    const dir = makeRepo({
      files: {
        "packages/clean/package.json": json({ name: "@x/clean" }),
        "packages/clean/tsconfig.json": tsconfig("tsconfig.json"),
        "packages/clean/src/index.ts": "export const one = 1;\n",
        "packages/web/package.json": json({ name: "@x/web" }),
        "packages/web/tsconfig.json": json({
          files: [],
          references: [{ path: "./tsconfig.app.json" }],
        }),
        "packages/web/tsconfig.app.json": tsconfig("tsconfig.json"),
        "packages/web/tsconfig.unused.json": tsconfig("tsconfig.json"),
        "packages/web/src/index.ts": WRONG_TYPE,
      },
    });
    const run = await checkTypes(dir, configOf([]));
    expect(run).toMatchObject({
      status: "checked",
      checker: "bun check",
      projects: [
        { project: "packages/clean/tsconfig.json", exitCode: 0, diagnostics: [] },
        {
          project: "packages/web/tsconfig.app.json",
          diagnostics: [{ file: "packages/web/src/index.ts", line: 1 }],
        },
      ],
    });
  });

  test("with Starship.effect() reports type errors and Effect diagnostics in one pass, and exits 1", async () => {
    const dir = makeRepo({
      files: {
        "starship.config.ts": `export default ${json(configOf([Starship.effect()]))};\n`,
        "packages/plain/package.json": json({ name: "@x/plain" }),
        "packages/plain/tsconfig.json": tsconfig("tsconfig.json"),
        "packages/plain/src/index.ts": WRONG_TYPE,
        "packages/effect/package.json": json({ name: "@x/effect" }),
        "packages/effect/tsconfig.json": tsconfig("effect/tsconfig.json"),
        "packages/effect/src/index.ts": FLOATING,
      },
      links: { "@effect/tsgo": TSGO_ROOT, effect: EFFECT_ROOT },
    });
    const { io, text } = captureIo();
    expect(await runTypecheck([], dir, io)).toBe(1);
    expect(text()).toContain("packages/plain/src/index.ts(1,14): error TS2322:");
    expect(text()).toContain("packages/effect/src/index.ts(4,3): error TS377001:");
    expect(text()).toContain(
      "✗ typecheck: 2 of 2 project(s) fail effect-tsgo tsrs: packages/effect/tsconfig.json, packages/plain/tsconfig.json\n",
    );
  });

  test("with Starship.effect() and no @effect/tsgo, refuses with exit 2 and the install command", async () => {
    const dir = makeRepo({
      files: {
        "starship.config.ts": `export default ${json(configOf([Starship.effect()]))};\n`,
        "packages/app/package.json": json({ name: "@x/app" }),
        "packages/app/tsconfig.json": tsconfig("effect/tsconfig.json"),
        "packages/app/src/index.ts": "export const one = 1;\n",
      },
    });
    const { io, text } = captureIo();
    expect(await runTypecheck([], dir, io)).toBe(2);
    expect(text()).toContain("bun add --dev --exact @effect/tsgo");
  });

  test("prints an error in a shared file once, with its detail lines, however many projects import it", async () => {
    const app = {
      "package.json": json({ name: "@x/app" }),
      "tsconfig.json": tsconfig("tsconfig.json"),
      "src/index.ts": 'export { order } from "@x/model";\n',
    };
    const dir = makeRepo({
      files: {
        "starship.config.ts": `export default ${json(configOf([Starship.effect()]))};\n`,
        "packages/model/package.json": json({ name: "@x/model", exports: "./src/index.ts" }),
        "packages/model/tsconfig.json": tsconfig("tsconfig.json"),
        "packages/model/src/index.ts":
          'export const order: { total: { cents: number } } = Object.assign({}, { total: { cents: "1" } });\n',
        ...Record.fromEntries(
          Array.map(Record.toEntries(app), ([file, text]) => [`packages/app/${file}`, text]),
        ),
      },
      links: { "@x/model": "../../packages/model", "@effect/tsgo": TSGO_ROOT },
    });
    const alias = `${dir}-alias`;
    symlinkSync(dir, alias, "dir");
    dirs.push(alias);
    const cli = Bun.spawn([process.execPath, CLI, "typecheck"], {
      cwd: alias,
      env: { ...process.env, PWD: alias },
      stdout: "pipe",
      stderr: "inherit",
    });
    const text = await new Response(cli.stdout).text();
    expect(await cli.exited).toBe(1);
    expect(text).toStartWith("packages/model/src/index.ts(1,");
    expect(String.match(/error TS2322:/g)(text).pipe(Option.getOrNull)).toHaveLength(1);
    expect(text).toMatch(/error TS2322:.*\n\s+\S.*\n/);
    expect(text).toContain("✗ typecheck: 2 of 2 project(s) fail effect-tsgo tsrs:");
  });

  test("skips a broken node_modules/ tsconfig in a single-package git repository that does not ignore it", async () => {
    const config = Starship.define({
      workspaces: { packages: { "@x/app": { kind: "tooling" } } },
      packs: [Starship.boundaries()],
    });
    const dir = makeRepo({
      files: {
        ".gitignore": "dist\n",
        "starship.config.ts": `export default ${json(config)};\n`,
        "package.json": json({ name: "@x/app" }),
        "tsconfig.json": tsconfig("tsconfig.json"),
        "src/index.ts": "export const one = 1;\n",
        "node_modules/some-pkg/tsconfig.json": json({ extends: "../missing.json" }),
      },
    });
    expect(Bun.spawnSync(["git", "init", "--quiet"], { cwd: dir }).exitCode).toBe(0);
    const { io, text } = captureIo();
    const exitCode = await runTypecheck([], dir, io);
    expect({ exitCode, text: text() }).toEqual({
      exitCode: 0,
      text: "✓ typecheck: 1 project(s) pass bun check\n",
    });
  });

  test("passes without a tsconfig.json, and rejects an argument", async () => {
    const dir = makeRepo({
      files: {
        "starship.config.ts": `export default ${json(configOf([Starship.effect()]))};\n`,
        "packages/docs/package.json": json({ name: "@x/docs" }),
      },
    });
    const { io, text } = captureIo();
    expect(await runTypecheck([], dir, io)).toBe(0);
    expect(await runTypecheck(["packages/docs"], dir, io)).toBe(1);
    expect(text()).toContain("Unknown argument: packages/docs");
  });
});

describe("the format step", () => {
  test("lists unformatted files past a root fmt script, exits 2 on a file it cannot parse, and passes once clean", async () => {
    const dir = makeRepo({
      files: {
        "bunfig.toml": '[fmt]\nignorePatterns = ["**/*.json", "**/*.toml"]\n',
        "packages/app/src/index.ts": "export const one   = 1\n",
      },
    });
    const dirty = captureIo();
    expect(await runFormatCheck(dir, dirty.io)).toBe(1);
    expect(dirty.text()).toBe(
      "✗ format: 1 file(s) need formatting; run `bun fmt --no-script`\n    packages/app/src/index.ts\n",
    );

    writeFileSync(join(dir, "packages/app/src/index.ts"), "export const = 1;\n");
    const broken = captureIo();
    expect(await runFormatCheck(dir, broken.io)).toBe(2);
    expect(broken.text()).toContain("packages/app/src/index.ts:1:");

    writeFileSync(join(dir, "packages/app/src/index.ts"), "export const one = 1;\n");
    const clean = captureIo();
    expect(await runFormatCheck(dir, clean.io)).toBe(0);
    expect(clean.text()).toBe("✓ format: every file is formatted\n");
  });
});
