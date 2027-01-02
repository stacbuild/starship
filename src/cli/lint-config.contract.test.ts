import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { Array, Option, Order, Record, Result, Schema, String } from "effect";
import { Starship } from "../core/index.ts";
import { GENERATED_LINT_DIR, toOxlintConfig } from "../lint/index.ts";
import { generateLintConfig, runLint } from "./index.ts";
import { PACKAGE_ROOT } from "./package-root.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    const out = join(dir, "node_modules/.starship");
    if (existsSync(out)) {
      chmodSync(out, 0o755);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

function fixture(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-lint-config-"));
  dirs.push(dir);
  mkdirSync(join(dir, "node_modules/@stacbuild"), { recursive: true });
  symlinkSync(PACKAGE_ROOT, join(dir, "node_modules/@stacbuild/starship"), "dir");
  for (const [name, text] of Record.toEntries(files)) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  return dir;
}

function floatingRepo(packs: string): string {
  return fixture({
    "package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: "acme",
        private: true,
      }),
    ),
    "tsconfig.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        compilerOptions: { strict: true, target: "es2024", module: "preserve" },
      }),
    ),
    "starship.config.ts": Array.join(
      [
        'import { Starship } from "@stacbuild/starship";',
        `export default Starship.define({ workspaces: { packages: { acme: { kind: "tooling" } } }, packs: [${packs}] });`,
        "",
      ],
      "\n",
    ),
    "src/floating.ts":
      "declare function later(): Promise<number>;\nexport function run(): void {\n  later();\n}\n",
  });
}

const BAD_SOURCE = "export const bad = 1;\ndebugger;\n";
const BAD_TYPES = "interface Env { readonly KEY: any }\n";

function webRepo(packs: string, files: Readonly<Record<string, string>>): string {
  const tsconfig = Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      compilerOptions: { strict: true, target: "es2024", module: "preserve", allowJs: true },
    }),
  );
  return fixture({
    "package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: "acme",
        private: true,
        workspaces: ["apps/*"],
      }),
    ),
    "tsconfig.json": tsconfig,
    "starship.config.ts": Array.join(
      [
        'import { Starship } from "@stacbuild/starship";',
        `export default Starship.define({ workspaces: { packages: { "@acme/web": { kind: "ui" } } }, packs: [${packs}] });`,
        "",
      ],
      "\n",
    ),
    "apps/web/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/web" }),
    ),
    "apps/web/tsconfig.json": tsconfig,
    "apps/web/src/ok.ts": "export const ok = 1;\n",
    ...files,
  });
}

function lintedFiles(dir: string): ReadonlyArray<string> {
  const { stdout, stderr, exitCode } = Bun.spawnSync(
    [process.execPath, join(PACKAGE_ROOT, "src/cli/cli.ts"), "lint", "--list-files", "."],
    { cwd: dir, stdout: "pipe", stderr: "pipe" },
  );
  expect({ exitCode, errors: stderr.toString() }).toEqual({ exitCode: 0, errors: "" });
  const root = realpathSync(dir);
  return Array.sort(
    Array.map(
      Array.filter(String.split(stdout.toString(), "\n"), (line) => line.length > 0),
      (line) => relative(root, line),
    ),
    Order.String,
  );
}

const FRAMEWORK_BAN = { from: [{ kind: ["domain", "vendor", "platform", "shared"] }] };

const lintSunset = (id: string, path: string, rule: string): string =>
  Array.join(
    [
      `- id: ${id}`,
      `  paths: [${path}]`,
      "  reason: The consumers move into src/repo first.",
      "  trigger: { kind: state, check: Removed }",
      '  expires: "2099-01-01"',
      "  remove: Import drizzle-orm in src/repo.",
      "  owner: alice",
      "  waiveLint:",
      `    - { path: ${path}, rule: ${rule} }`,
      "",
    ],
    "\n",
  );

describe("generated Oxlint config from starship.config.ts", () => {
  test("applies overrides, wildcard ignores, sunset waivers, UI hooks, and externalImports from root and nested workspaces", async () => {
    const tsconfig = Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        compilerOptions: { strict: true, target: "es2024", module: "preserve", jsx: "react-jsx" },
      }),
    );
    const dir = fixture({
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "acme",
          private: true,
          workspaces: ["apps/*", "packages/*"],
        }),
      ),
      "tsconfig.json": tsconfig,
      "starship.config.ts": Array.join(
        [
          'import { Starship } from "@stacbuild/starship";',
          "export default Starship.define({",
          "  workspaces: {",
          "    packages: {",
          '      "@acme/api": { kind: "service" },',
          '      "@acme/web": { kind: "ui", ui: { serverPaths: ["src/server"], allowServer: [] } },',
          '      "@acme/model": { kind: "shared" },',
          "    },",
          "  },",
          "  packs: [",
          "    Starship.core(),",
          "    Starship.sunsets(),",
          '    Starship.oxlint({ ignorePatterns: ["**/routeTree.gen.ts", "apps/*/gen/**", "*.gen.ts", "apps/web/legacy"], overrides: [{ files: ["apps/api/src/index.ts"], rules: { "typescript/consistent-type-definitions": "off" } }] }),',
          '    Starship.externalImports([{ packages: ["react"], from: { kind: ["shared"] }, why: "shared stays framework-free" }]),',
          "  ],",
          "});",
          "",
        ],
        "\n",
      ),
      "sunsets.yaml": Array.join(
        [
          "- id: legacy-console",
          "  paths: [apps/web/src/legacy.ts]",
          "  reason: Temporary migration logging.",
          "  trigger: { kind: state, check: Removed }",
          '  expires: "2099-01-01"',
          "  remove: Drop legacy logging.",
          "  owner: alice",
          "  waiveLint:",
          "    - { path: apps/web/src/legacy.ts, rule: no-console }",
          "",
        ],
        "\n",
      ),
      "apps/api/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/api" }),
      ),
      "apps/api/tsconfig.json": tsconfig,
      "apps/api/src/index.ts": "export interface GlobalAugment { readonly ok: boolean; }\n",
      "apps/web/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/web" }),
      ),
      "apps/web/tsconfig.json": tsconfig,
      "apps/web/src/server/ok.ts": "export const ok = 1;\n",
      "apps/web/src/legacy.ts": "console.log('waived');\n",
      "apps/web/src/routeTree.gen.ts": "export const bad = 1;\ndebugger;\n",
      "apps/web/src/a.gen.ts": "export const bad = 1;\ndebugger;\n",
      "apps/web/gen/skip.ts": "export const bad = 1;\ndebugger;\n",
      "apps/web/legacy/deep/skip.ts": "export const bad = 1;\ndebugger;\n",
      "packages/model/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/model" }),
      ),
      "packages/model/tsconfig.json": tsconfig,
      "packages/model/src/index.ts": "export const value = 1;\n",
    });

    expect(await runLint(["."], dir)).toBe(0);
    expect(await runLint(["."], join(dir, "apps/api"))).toBe(0);
    expect(await runLint(["."], join(dir, "apps/web"))).toBe(0);
    expect(await runLint([], join(dir, "apps/web"))).toBe(0);
    expect(await runLint([".", "../../src/server/ok.ts"], join(dir, "apps/web/legacy/deep"))).toBe(
      0,
    );
    expect(await runLint(["."], join(dir, "packages/model"))).toBe(0);
    expect(await runLint(["--print-config", "src/index.ts"], join(dir, "apps/api"))).toBe(0);
    expect(
      await runLint(["--cache", "--cache-location", ".eslintcache"], join(dir, "apps/web")),
    ).toBe(0);
    expect(await runLint(["--cache-strategy", "content"], join(dir, "apps/web"))).toBe(0);

    writeFileSync(join(dir, "apps/api/src/bad.ts"), "export const s = 1;\ndebugger;\n");
    expect(
      await runLint(["--cache", "--cache-location", ".eslintcache"], join(dir, "apps/web")),
    ).toBe(0);
    rmSync(join(dir, "apps/api/src/bad.ts"));

    writeFileSync(join(dir, "apps/web/src/skip.ts"), "export const s = 1;\ndebugger;\n");
    expect(await runLint(["--ignore-pattern", "src/skip.ts"], join(dir, "apps/web"))).toBe(0);
    rmSync(join(dir, "apps/web/src/skip.ts"));

    writeFileSync(
      join(dir, "apps/web/src/bad-hook.ts"),
      "export function useBroken(flag: boolean) { if (flag) { useState(0); } }\ndeclare function useState(v: number): number;\n",
    );
    expect(await runLint(["."], join(dir, "apps/web"))).toBe(1);
    rmSync(join(dir, "apps/web/src/bad-hook.ts"));

    writeFileSync(join(dir, "packages/model/src/bad.ts"), 'import "react";\nexport const x = 1;\n');
    expect(await runLint(["."], join(dir, "packages/model"))).toBe(1);
    rmSync(join(dir, "packages/model/src/bad.ts"));

    writeFileSync(join(dir, "bunfig.toml"), '[lint.rules]\n"no-console" = "off"\n');
    expect(await runLint(["."], dir)).toBe(2);
  }, 15_000);

  test("ignores agent skills, their symlinks, routeTree.gen.ts, and worker-configuration.d.ts by default in the root and in workspaces", async () => {
    const dir = webRepo("Starship.core()", {
      ".agents/skills/vendor/bad.mjs": BAD_SOURCE,
      ".agents/skills/vendor/scripts/bad.ts": BAD_SOURCE,
      ".claude/skills/local/bad.js": BAD_SOURCE,
      ".codex/skills/foo/bad.ts": BAD_SOURCE,
      "apps/web/.codex/skills/foo/bad.ts": BAD_SOURCE,
      "apps/web/.agents/skills/vendor/bad.mjs": BAD_SOURCE,
      "routeTree.gen.ts": BAD_SOURCE,
      "worker-configuration.d.ts": BAD_TYPES,
      "apps/web/src/routeTree.gen.ts": BAD_SOURCE,
      "apps/web/worker-configuration.d.ts": BAD_TYPES,
    });
    symlinkSync("../../.agents/skills/vendor", join(dir, ".claude/skills/vendor"), "dir");
    mkdirSync(join(dir, "apps/web/.claude"));
    symlinkSync("../.agents/skills", join(dir, "apps/web/.claude/skills"), "dir");

    expect(await runLint(["."], dir)).toBe(0);
    expect(await runLint(["."], join(dir, "apps/web"))).toBe(0);
  });

  test("lints generated.ts, other declaration files, and files beside the skill directories until the host ignores them", () => {
    const files = {
      "src/generated.ts": BAD_SOURCE,
      "apps/web/src/generated.ts": BAD_SOURCE,
      "apps/web/src/env.d.ts": BAD_TYPES,
      ".agents/bad.mjs": BAD_SOURCE,
      ".claude/bad.mjs": BAD_SOURCE,
      ".codex/bad.mjs": BAD_SOURCE,
    };
    const always = ["apps/web/src/ok.ts", "starship.config.ts"];
    const linted = lintedFiles(webRepo("Starship.core()", files));
    expect(linted).toEqual(Array.sort([...always, ...Record.keys(files)], Order.String));
    const ignorePatterns = Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(Record.keys(files)),
    );
    const packs = `Starship.core(), Starship.oxlint({ ignorePatterns: ${ignorePatterns} })`;
    expect(lintedFiles(webRepo(packs, files))).toEqual(always);
  });

  test("Starship.lintBugs({ typeAware: false }) lints without type information, keeps the untyped bug rules, and passes the --doctor check", async () => {
    const untyped = floatingRepo("Starship.core(), Starship.lintBugs({ typeAware: false })");
    const config = Starship.define({
      workspaces: { packages: { acme: { kind: "tooling" } } },
      packs: [Starship.core(), Starship.lintBugs({ typeAware: false })],
    });
    expect(Result.getOrUndefined(generateLintConfig(untyped, config))?.typeAware).toBe(false);
    expect(await runLint(["."], untyped)).toBe(0);
    writeFileSync(join(untyped, "src/debug.ts"), "export const x = 1;\ndebugger;\n");
    expect(await runLint(["."], untyped)).toBe(1);

    const typed = floatingRepo("Starship.core()");
    const core = Starship.define({ workspaces: { packages: {} }, packs: [Starship.core()] });
    expect(Result.getOrUndefined(generateLintConfig(typed, core))?.typeAware).toBe(true);
    expect(await runLint(["."], typed)).toBe(1);
  });

  test("generateLintConfig fails cleanly when node_modules/.starship is read-only", () => {
    const dir = fixture({});
    const outDir = join(dir, "node_modules/.starship");
    mkdirSync(outDir, { recursive: true });
    chmodSync(outDir, 0o555);

    const config = Starship.define({
      workspaces: { packages: {} },
      packs: [Starship.core()],
    });
    const result = generateLintConfig(dir, config);
    expect(result.pipe(Result.isFailure)).toBe(true);
  });

  test("severity-only overrides in Starship.oxlint preserve pack rule options", () => {
    const dir = fixture({
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "acme",
          private: true,
          workspaces: ["packages/*"],
        }),
      ),
      "packages/model/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@acme/model" }),
      ),
    });
    const config = Starship.define({
      workspaces: { packages: { "@acme/model": { kind: "shared" } } },
      packs: [
        Starship.core(),
        Starship.ambientEnv({
          envModules: [{ source: "cloudflare:workers", imports: ["env"] }],
          allow: [],
        }),
        Starship.externalImports([
          { packages: ["react"], from: { kind: ["shared"] }, why: "shared stays pure" },
        ]),
        Starship.oxlint({
          rules: {
            "starship/external-imports": ["warn"],
            "starship/no-ambient-env": "warn",
            "typescript/consistent-type-definitions": ["warn"],
          },
          overrides: [
            {
              files: ["packages/model/**"],
              rules: {
                "starship/external-imports": "warn",
                "typescript/consistent-type-definitions": "warn",
              },
            },
          ],
        }),
      ],
    });
    const built = toOxlintConfig(config, { root: dir });
    expect(built.rules?.["starship/external-imports"]).toMatchObject([
      "warn",
      { bans: [{ packages: ["react"], why: "shared stays pure" }, FRAMEWORK_BAN] },
    ]);
    expect(built.rules?.["starship/no-ambient-env"]).toMatchObject([
      "warn",
      { envModules: [{ source: "cloudflare:workers", imports: ["env"] }] },
    ]);
    expect(built.rules?.["starship/consistent-type-definitions"]).toBe("warn");
    const userOverride = Option.getOrUndefined(
      Array.findFirst(built.overrides ?? [], (item) => item.files.includes("packages/model/**")),
    );
    expect(userOverride?.rules?.["starship/external-imports"]).toMatchObject([
      "warn",
      { bans: [{ packages: ["react"], why: "shared stays pure" }, FRAMEWORK_BAN] },
    ]);
    expect(userOverride?.rules?.["starship/consistent-type-definitions"]).toBe("warn");
  });

  test("fallback lint config without starship.config.ts ignores node_modules and cleans up ephemeral caches", async () => {
    const tsconfig = Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        compilerOptions: { strict: true, target: "es2024", module: "preserve" },
      }),
    );
    const withModules = mkdtempSync(join(tmpdir(), "starship-fallback-nm-"));
    dirs.push(withModules);
    mkdirSync(join(withModules, "node_modules/fake-dep"), { recursive: true });
    writeFileSync(
      join(withModules, "package.json"),
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "plain" }),
      ),
    );
    writeFileSync(join(withModules, "tsconfig.json"), tsconfig);
    writeFileSync(join(withModules, "ok.ts"), "export const ok = 1;\n");
    writeFileSync(
      join(withModules, "node_modules/fake-dep/bad.ts"),
      "export const bad = 1;\ndebugger;\n",
    );
    expect(await runLint(["."], withModules)).toBe(0);
    expect(existsSync(join(withModules, GENERATED_LINT_DIR))).toBe(true);

    const bare = mkdtempSync(join(tmpdir(), "starship-fallback-bare-"));
    dirs.push(bare);
    writeFileSync(join(bare, "tsconfig.json"), tsconfig);
    writeFileSync(join(bare, "ok.ts"), "export const ok = 1;\n");
    expect(await runLint(["."], bare)).toBe(0);
    expect(existsSync(join(bare, "node_modules"))).toBe(false);
  });

  test("generateLintConfig prunes old generated JSON and stale temp files", () => {
    const dir = fixture({});
    const cacheDir = join(dir, GENERATED_LINT_DIR);
    mkdirSync(cacheDir, { recursive: true });
    const oldJson = join(cacheDir, "oxlint-0000000000000000.json");
    const oldTmp = join(cacheDir, ".oxlint-1-deadbeef.tmp");
    const keepUser = join(cacheDir, "custom.json");
    writeFileSync(oldJson, "{}\n");
    writeFileSync(oldTmp, "{}\n");
    writeFileSync(keepUser, "{}\n");
    const past = new Date(Date.now() - 120_000);
    utimesSync(oldJson, past, past);
    utimesSync(oldTmp, past, past);

    const config = Starship.define({
      workspaces: { packages: {} },
      packs: [Starship.core()],
    });
    const generated = generateLintConfig(dir, config);
    expect(generated.pipe(Result.isSuccess)).toBe(true);
    const remaining = readdirSync(cacheDir);
    expect(remaining).not.toContain("oxlint-0000000000000000.json");
    expect(remaining).not.toContain(".oxlint-1-deadbeef.tmp");
    expect(remaining).toContain("custom.json");
  });

  test("a sunset waiver on starship/no-db-reexport keeps the re-exporting package in the database set of starship/io-imports", async () => {
    const neon = lintSunset("neon-reexport", "libs/neon/src/index.ts", "starship/no-db-reexport");
    const dir = fixture({
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "acme",
          private: true,
          workspaces: ["libs/*"],
        }),
      ),
      "tsconfig.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          compilerOptions: {
            strict: true,
            target: "es2024",
            module: "preserve",
            paths: { "@libs/neon": ["./libs/neon/src/index.ts"], "drizzle-orm": ["./orm.d.ts"] },
          },
        }),
      ),
      "starship.config.ts": Array.join(
        [
          'import { Starship } from "@stacbuild/starship";',
          "export default Starship.define({",
          "  workspaces: {",
          '    packages: { "@libs/neon": { kind: "platform" }, "@domain/orders": { kind: "domain" } },',
          "  },",
          "  packs: [Starship.core(), Starship.sunsets()],",
          "});",
          "",
        ],
        "\n",
      ),
      "sunsets.yaml": "[]\n",
      "orm.d.ts": "export declare const eq: (left: string, right: string) => boolean;\n",
      "libs/neon/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@libs/neon",
          exports: { ".": "./src/index.ts" },
          dependencies: { "drizzle-orm": "1.0.0" },
        }),
      ),
      "libs/neon/src/index.ts": 'export * from "drizzle-orm";\n',
      "libs/orders/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@domain/orders",
        }),
      ),
      "libs/orders/src/orders.ts":
        'import { eq } from "@libs/neon";\nexport const same = (id: string) => eq(id, id);\n',
    });
    expect(await runLint(["libs/neon"], dir)).toBe(1);
    expect(await runLint(["libs/orders"], dir)).toBe(1);

    writeFileSync(join(dir, "sunsets.yaml"), neon);
    expect(await runLint(["libs/neon"], dir)).toBe(0);
    expect(await runLint(["libs/orders"], dir)).toBe(1);

    writeFileSync(
      join(dir, "sunsets.yaml"),
      neon + lintSunset("orders-sql", "libs/orders/src/orders.ts", "starship/io-imports"),
    );
    expect(await runLint(["."], dir)).toBe(0);
  });

  test("sunset waiveLint for dead-code and Markdown rules does not crash starship lint, and retired starship/no-em-dash fails generateLintConfig clearly", async () => {
    const tsconfig = Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        compilerOptions: { strict: true, target: "es2024", module: "preserve" },
      }),
    );
    const dir = fixture({
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "acme",
          private: true,
        }),
      ),
      "tsconfig.json": tsconfig,
      "starship.config.ts": Array.join(
        [
          'import { Starship } from "@stacbuild/starship";',
          "export default Starship.define({",
          '  workspaces: { packages: { acme: { kind: "tooling" } } },',
          "  packs: [Starship.boundaries(), Starship.deadCode(), Starship.sunsets()],",
          "});",
          "",
        ],
        "\n",
      ),
      "sunsets.yaml": Array.join(
        [
          "- id: legacy-file",
          "  paths: [src/legacy.ts]",
          "  reason: Kept during migration.",
          "  trigger: { kind: state, check: Callers moved }",
          '  expires: "2099-01-01"',
          "  remove: Delete src/legacy.ts.",
          "  owner: alice",
          "  waiveLint:",
          "    - { path: src/legacy.ts, rule: starship/dead-file }",
          "    - { path: src/legacy.ts, rule: starship/unused-export }",
          "- id: legacy-oxlint",
          "  paths: [.oxlintrc.json]",
          "  reason: Kept during migration.",
          "  trigger: { kind: state, check: Lint moved }",
          '  expires: "2099-01-01"',
          "  remove: Delete .oxlintrc.json.",
          "  owner: alice",
          "  waiveLint:",
          "    - { path: .oxlintrc.json, rule: starship/stale-oxlint-config }",
          "- id: legacy-readme",
          "  paths: [src/README.md]",
          "  reason: Kept during migration.",
          "  trigger: { kind: state, check: Readme moved }",
          '  expires: "2099-01-01"',
          "  remove: Delete src/README.md.",
          "  owner: alice",
          "  waiveLint:",
          "    - { path: src/README.md, rule: starship/allowed-markdown }",
          "",
        ],
        "\n",
      ),
      ".oxlintrc.json": "{}\n",
      "src/README.md": "# Source\n",
      "src/legacy.ts": "export const legacy = 1;\n",
    });

    expect(await runLint(["."], dir)).toBe(0);

    const retiredConfig = Starship.define({
      workspaces: { packages: { acme: { kind: "tooling" } } },
      packs: [
        Starship.boundaries(),
        Starship.oxlint({ rules: { "starship/no-em-dash": "error" } }),
      ],
    });
    const retired = generateLintConfig(dir, retiredConfig);
    expect(retired.pipe(Result.isFailure)).toBe(true);
    expect(Result.isFailure(retired) ? retired.failure : "").toContain(
      "retired lint rule starship/no-em-dash",
    );
  });
});
