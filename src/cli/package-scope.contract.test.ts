import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Array, Order, Record, Result, Schema, String } from "effect";
import { parseCheckArgs } from "./check-args.ts";
import type { Files } from "./check-repo.testkit.ts";
import { check, commit, git, OLD_DASH, removeRepos, repo, write } from "./check-repo.testkit.ts";
import { runCli } from "./index.ts";
import { PACKAGE_ROOT } from "./package-root.ts";

afterEach(removeRepos);

const json = (value: unknown): string =>
  Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(value));

const APP = "packages/app";
const KIT = "packages/kit";
const LOOSE = "export const loose = (value: any): number => value;\n";
const BROKEN_APP = 'export const total: number = "1";\nexport const wide = 1;\n';

type Run = { readonly exitCode: number; readonly stdout: string; readonly stderr: string };

async function lint(cwd: string, ...args: ReadonlyArray<string>): Promise<Run> {
  const child = Bun.spawn(
    [process.execPath, join(PACKAGE_ROOT, "src/cli/cli.ts"), "lint", ...args],
    { cwd, stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return { exitCode, stdout, stderr };
}

async function linted(cwd: string, ...args: ReadonlyArray<string>): Promise<ReadonlyArray<string>> {
  const { stdout } = await lint(cwd, "--list-files", ...args);
  return Array.sort(
    Array.flatMap(String.split(stdout, "\n"), (line) =>
      line === "" ? [] : [`packages/${String.split(line, "/packages/").at(-1)}`],
    ),
    Order.String,
  );
}

const SPLIT: Files = {
  [`${KIT}/src/index.ts`]: LOOSE,
  [`${APP}/src/index.ts`]: "export const wide = 1;\n",
};

describe("starship lint --package", () => {
  test("lints only the packages named by name, short name, or directory, from any directory", async () => {
    const root = repo(SPLIT);
    const app = [`${APP}/src/index.ts`];
    const both = [...app, `${KIT}/src/index.ts`];
    for (const name of ["@acme/app", "app", APP, `./${APP}/`]) {
      expect({ name, files: await linted(root, "--package", name) }).toEqual({ name, files: app });
    }
    expect(await linted(join(root, KIT, "src"), "--package=@acme/app")).toEqual(app);
    expect(await linted(root, "--package", `@acme/app,${KIT}`)).toEqual(both);
    expect(await linted(root, "--package", "@acme/app", "--package", KIT)).toEqual(both);

    expect((await lint(root, "--package", "@acme/app")).exitCode).toBe(0);
    const kit = await lint(root, "--package", KIT, "--summary");
    expect(kit.exitCode).toBe(1);
    expect(kit.stdout).toContain(`${KIT}/src/index.ts:1`);
  }, 60_000);

  test("passes a package without a file to lint, and exits 1 for an unknown package or a missing value", async () => {
    const root = repo({
      "packages/words/package.json": json({ name: "@acme/words" }),
      "starship.config.ts": `export default ${json({
        workspaces: {
          packages: Record.fromEntries(
            Array.map(["app", "kit", "words"], (name) => [`@acme/${name}`, { kind: "tooling" }]),
          ),
        },
        packs: [{ pack: "core" }],
      })};\n`,
    });
    expect(await lint(root, "--package", "@acme/words")).toMatchObject({ exitCode: 0, stderr: "" });
    expect(await lint(root, "--package", "@acme/app,@acme/gone")).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: "starship lint: no workspace matches --package @acme/gone\n",
    });
    expect(await lint(root, "--package")).toMatchObject({
      exitCode: 1,
      stderr: "starship lint: --package needs a package name\n",
    });
  }, 60_000);
});

describe("starship check --package", () => {
  const broken: Files = {
    [`${KIT}/src/index.ts`]: `export   const size = 1;\n${LOOSE}`,
    [`${KIT}/tsconfig.json`]: json({ compilerOptions: { types: [] }, include: ["src"] }),
    [`${KIT}/NOTES.md`]: OLD_DASH,
    [`${KIT}/src/bad.ts`]: 'export const bad: number = "1";\n',
    [`${APP}/src/index.ts`]: "export const wide = 1;\n",
  };
  const STEPS = "--only=tsconfig,prose,typecheck,format,lint";

  test("reports only the named package in tsconfig, prose, typecheck, format, and lint", async () => {
    const root = repo(broken);
    Bun.spawnSync([process.execPath, "fmt", "--no-script", APP], { cwd: root });
    for (const name of ["@acme/app", APP]) {
      const app = await check(root, STEPS, "--package", name);
      expect({ name, exitCode: app.exitCode }).toEqual({ name, exitCode: 0 });
      expect(app.stdout).toContain("✓ tsconfig: 1 file(s) meet the floor\n");
      expect(app.stdout).toContain("✓ typecheck: 1 project(s) pass bun check\n");
      expect(app.stdout).toContain(`$ starship lint ${APP}\n`);
      expect(app.stdout).not.toContain(KIT);
    }
    const kit = await check(root, STEPS, "--package", KIT);
    expect(kit.exitCode).toBe(1);
    for (const text of [
      `✗ tsconfig starship/tsconfig-floor: ${KIT}/tsconfig.json`,
      `✗ prose [${KIT}/NOTES.md:3]`,
      "✗ typecheck: 1 of 1 project(s) fail",
      `    ${KIT}/src/index.ts\n`,
    ]) {
      expect(kit.stdout).toContain(text);
    }
    expect(kit.stdout).not.toContain(`${APP}/`);
  }, 60_000);

  test("scopes --summary and --since too, and treats a package the base lacks as new", async () => {
    const root = repo({ ...broken, [`${APP}/package.json`]: json({ name: "@acme/old-app" }) });
    const summary = await check(root, STEPS, "--package", APP, "--summary");
    expect(summary.stdout).not.toContain(`${KIT}/`);

    const base = repo(broken);
    const since = await check(base, STEPS, "--package", "@acme/kit", "--since=HEAD");
    expect(since.exitCode).toBe(0);
    expect(since.stdout).toContain("- lint: 0 new, 2 inherited\n");

    git(base, "rm", "--quiet", "-r", APP);
    commit(base, {}, "without app");
    write(base, {
      [`${APP}/package.json`]: json({ name: "@acme/app" }),
      [`${APP}/tsconfig.json`]: json({
        extends: "@stacbuild/starship/tsconfig.json",
        compilerOptions: { types: [] },
        include: ["src"],
      }),
      [`${APP}/src/index.ts`]: BROKEN_APP,
    });
    const fresh = await check(
      base,
      "--only=typecheck,format,lint",
      "--package=@acme/app",
      "--since=HEAD",
    );
    expect(fresh.exitCode).toBe(1);
    expect(fresh.stdout).toContain("✗ typecheck: 1 new, 0 inherited\n");
    expect(fresh.stdout).not.toContain(`${KIT}/`);
  }, 60_000);

  test("reports the glossary, map row, and stray Markdown of the named package, and keeps dag for the repository", async () => {
    const root = repo({
      "starship.config.ts": `export default ${json({
        workspaces: {
          packages: { "@acme/kit": { kind: "tooling" }, "@acme/app": { kind: "domain" } },
        },
        packs: [{ pack: "boundaries" }, { pack: "context" }],
      })};\n`,
      "AGENTS.md": "# Repo\n\n[gone](gone.md)\n",
      "CONTEXT-MAP.md": "# Map\n",
      "GLOSSARY.md": "# Glossary\n",
      [`${KIT}/STRAY.md`]: "# Stray\n",
    });
    const app = await check(root, "--only=context,dag", "--package", "@acme/app");
    expect(app.exitCode).toBe(1);
    expect(app.stdout).toContain(`✗ context [${APP}/GLOSSARY.md] (starship/context)`);
    expect(app.stdout).toContain("✗ context [CONTEXT-MAP.md] (starship/context)");
    expect(app.stdout).toContain("dag");
    expect(app.stdout).not.toContain("STRAY.md");
    expect(app.stdout).not.toContain("gone.md");

    const kit = runCli(["check", "--only=context", "--package", KIT], root);
    expect(kit.stdout).toContain(`✗ context [${KIT}/STRAY.md]`);
    expect(kit.stdout).not.toContain(APP);
  });

  test("allows the GLOSSARY.md that a workspace outside the scope names in featuresFrom, and judges a nested package's own", async () => {
    const root = repo({
      "starship.config.ts": `export default ${json({
        workspaces: {
          packages: {
            "@acme/kit": { kind: "tooling" },
            "@acme/web": { kind: "tooling" },
            "@acme/app": { kind: "tooling", featuresFrom: "@acme/kit" },
          },
        },
        packs: [{ pack: "boundaries" }, { pack: "context" }],
      })};\n`,
      "package.json": json({ name: "acme", private: true, workspaces: ["packages/*", `${APP}/*`] }),
      "AGENTS.md": "# Repo\n",
      "CONTEXT-MAP.md": "# Map\n",
      "GLOSSARY.md": "# Glossary\n",
      [`${KIT}/GLOSSARY.md`]: "# Kit\n",
      [`${APP}/web/package.json`]: json({ name: "@acme/web", private: true }),
      [`${APP}/web/src/web.oracle.test.ts`]: "export {};\n",
      [`${APP}/web/GLOSSARY.md`]: "# Web\n",
      [`${APP}/GLOSSARY.md`]: "# App\n",
    });
    const kit = await check(root, "--only=context", "--package", "@acme/kit");
    expect(kit.stdout).not.toContain("starship/allowed-markdown");
    expect(kit.exitCode).toBe(0);
    const app = await check(root, "--only=context", "--package", "@acme/app");
    expect(app.exitCode).toBe(1);
    expect(app.stdout).toContain(`✗ context [${APP}/GLOSSARY.md] (starship/allowed-markdown)`);
    expect(app.stdout).not.toContain(`${APP}/web`);
    expect(app.stdout).not.toContain(KIT);
  });

  const A = "packages/a";
  const B = "packages/b";
  const manifest = (name: string, dependencies: Readonly<Record<string, string>> = {}): string =>
    json({ name: `@acme/${name}`, private: true, exports: "./src/index.ts", dependencies });
  const deadcode = (files: Files): string =>
    repo({
      "starship.config.ts": `export default ${json({
        workspaces: {
          packages: {
            "@acme/a": { kind: "shared" },
            "@acme/b": { kind: "domain" },
            "@acme/kit": { kind: "tooling" },
            "@acme/app": { kind: "tooling" },
          },
        },
        packs: [{ pack: "boundaries" }, { pack: "deadCode", packageExports: "internal" }],
      })};\n`,
      [`${KIT}/package.json`]: manifest("kit"),
      [`${KIT}/src/index.ts`]: "export {};\n",
      [`${APP}/package.json`]: manifest("app"),
      [`${APP}/src/index.ts`]: "export {};\n",
      [`${A}/package.json`]: manifest("a"),
      [`${A}/tsconfig.json`]: json({
        extends: "@stacbuild/starship/tsconfig.json",
        compilerOptions: { types: [] },
        include: ["src"],
      }),
      [`${B}/package.json`]: manifest("b", { "@acme/a": "workspace:*" }),
      ...files,
    });

  test("reports the deadcode findings of the named package alone, and counts the imports of the others", async () => {
    const root = deadcode({
      [`${A}/src/index.ts`]:
        'export type Used = "used";\nexport type Idle = "idle";\nexport const twice = (value: number): number => value * 2;\n',
      [`${B}/src/index.ts`]:
        'import { twice, type Used } from "@acme/a";\nimport { count } from "./count.ts";\n\nconst used: Used = "used";\nBun.stdout.write(used + twice(count));\n',
      [`${B}/src/count.ts`]: "export const count = 1;\nexport const spare = 2;\n",
      [`${B}/src/orphan.ts`]: "export const orphan = 1;\n",
    });
    const a = await check(root, "--only=deadcode", "--package", "@acme/a");
    expect(a.exitCode).toBe(1);
    expect(a.stdout).toContain(`✗ deadcode [${A}/src/index.ts] (starship/unused-export)`);
    expect(a.stdout).toContain("exports type Idle, which no reached module imports");
    expect(a.stdout).toContain(`✗ deadcode [${A}/src/index.ts] (starship/shared-single-consumer)`);
    expect(a.stdout).not.toContain("exports type Used");
    expect(a.stdout).not.toContain("exports twice, which no reached module imports");
    expect(a.stdout).not.toContain(`[${B}/`);

    const b = await check(root, "--only=deadcode", "--package", B);
    expect(b.exitCode).toBe(1);
    expect(b.stdout).toContain(`✗ deadcode [${B}/src/orphan.ts] (starship/dead-file)`);
    expect(b.stdout).toContain(`✗ deadcode [${B}/src/count.ts] (starship/unused-export)`);
    expect(b.stdout).not.toContain(`[${A}/`);

    const both = await check(root, "--only=deadcode", "--package", "@acme/a,@acme/b");
    expect(both.stdout).toBe((await check(root, "--only=deadcode")).stdout);
  });

  test("passes the deadcode step of a clean package with its own counts and notes while another package fails", async () => {
    const root = deadcode({
      [`${A}/src/index.ts`]: 'export type Used = "used";\n',
      [`${B}/src/index.ts`]:
        'import type { Used } from "@acme/a";\nimport { count } from "./count.ts";\n\nexport const load = (used: Used): Promise<unknown> => import(used + count);\n',
      [`${B}/src/count.ts`]: "export const count = 1;\nexport const spare = 2;\n",
    });
    const a = await check(root, "--only=deadcode", "--package", "@acme/a");
    expect(a.exitCode).toBe(0);
    expect(a.stdout).toContain("✓ deadcode: 1 file(s) reachable, 0 unused export(s)\n");
    expect(a.stdout).not.toContain(B);
    const b = await check(root, "--only=deadcode", "--package", "@acme/b");
    expect(b.exitCode).toBe(1);
    expect(b.stdout).toContain(`- deadcode: ${B}/src/index.ts holds a non-literal import()`);

    const fast = await check(root, "--fast", "--package", "@acme/a");
    expect(fast.stdout).toContain("✓ deadcode: 1 file(s) reachable, 0 unused export(s)\n");
    expect(fast.stdout).not.toContain(`${B}/`);
    expect((await check(root, "--fast")).stdout).toContain(`✗ deadcode [${B}/src/count.ts]`);
  }, 60_000);

  test("runs ownership and oracle on the named package alone", async () => {
    const root = repo({
      "starship.config.ts": `export default ${json({
        workspaces: {
          packages: { "@acme/kit": { kind: "tooling" }, "@acme/app": { kind: "tooling" } },
        },
        packs: [
          { pack: "boundaries" },
          { pack: "oracle", lock: false, strict: [{ packages: ["@acme/kit"] }] },
        ],
      })};\n`,
      [`${KIT}/src/index.ts`]: "export const twice = (value: number): number => value * 2;\n",
    });
    const kit = await check(root, "--only=ownership", "--package", "@acme/kit");
    expect(kit.exitCode).toBe(1);
    expect(kit.stdout).toContain(`$ starship oracle --ownership-only ${KIT}\n`);
    const app = await check(root, "--only=ownership,oracle", "--package", "@acme/app");
    expect(app.exitCode).toBe(0);
    expect(app.stdout).toContain(`$ starship oracle ${APP}\n`);
    expect(app.stdout).not.toContain("@acme/kit");
  }, 60_000);

  test("parses repeated and comma-separated names, and exits 1 for an unknown package or a missing value", async () => {
    expect(
      parseCheckArgs(["--package", "a, b", "--fast", "--package=c"]).pipe(Result.getOrThrow),
    ).toMatchObject({ fast: true, packages: ["a", "b", "c"] });
    for (const args of [["--package"], ["--package="], ["--package", "--fast"]]) {
      expect(parseCheckArgs(args)).toEqual(Result.fail("--package needs a package name"));
    }
    const root = repo();
    const unknown = "starship check: no workspace matches --package @acme/gone, nope\n";
    expect(await check(root, "--fast", "--package", "@acme/gone,@acme/kit,nope")).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: unknown,
    });
    expect(runCli(["check", "--package=@acme/gone,nope"], root)).toEqual({
      exitCode: 1,
      stdout: "",
      stderr: unknown,
    });
  });
});
