import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Option, Result, Schema, String } from "effect";
import { parseSync } from "oxc-parser";
import {
  decodeOxlintOverrides,
  decodeOxlintRules,
  doctorProblems,
  escapeGlobPath,
  LINT_VALUE_FLAGS,
  relocateOverrideGlob,
  relocateOxlintConfig,
  rewriteArgsForRoot,
} from "./index.ts";
import type { WorkspaceGuard } from "./guards.ts";
import { anatomyDiagnosis, fileAnatomy } from "./rules/file-anatomy.ts";
import { isAstNode } from "./rules/branches.ts";
import { unloadableConfig } from "./runner.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDir(prefix = "starship-relocate-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

describe("oxlint relocation and runner hardening", () => {
  test("escapes glob metacharacters in root paths and relocates override globs including negations", () => {
    expect(escapeGlobPath("/tmp/[repo]/(a)/{b}")).toBe(
      globalThis.String.raw`/tmp/\[repo\]/\(a\)/\{b\}`,
    );
    const dir = tempDir("starship-[relocate]-");
    const expectedRoot = escapeGlobPath(String.replaceAll("\\", "/")(realpathSync(dir)));
    expect(relocateOverrideGlob("apps/api/src/index.ts", dir)).toBe(
      `${expectedRoot}/apps/api/src/index.ts`,
    );
    expect(relocateOverrideGlob("./src/legacy.ts", dir)).toBe(`${expectedRoot}/src/legacy.ts`);
    expect(relocateOverrideGlob("**/*.tsx", dir)).toBe(`${expectedRoot}/**/*.tsx`);
    expect(relocateOverrideGlob("!apps/api/src/keep.ts", dir)).toBe(
      `!${expectedRoot}/apps/api/src/keep.ts`,
    );
    const escaped = globalThis.String.raw`app/users/\[userId\]/\(tab\)/page.tsx`;
    expect(relocateOverrideGlob(escaped, dir)).toBe(`${expectedRoot}/${escaped}`);
    expect(relocateOverrideGlob(globalThis.String.raw`src\legacy\a.ts`, dir)).toBe(
      `${expectedRoot}/src/legacy/a.ts`,
    );
  });

  test("rewrites positional targets and path flags relative to repo root", () => {
    const dir = tempDir();
    const web = join(dir, "apps/web");
    const ci = join(dir, "tooling/ci");
    mkdirSync(web, { recursive: true });
    mkdirSync(ci, { recursive: true });

    expect(rewriteArgsForRoot([], dir, web)).toEqual(["apps/web"]);
    expect(rewriteArgsForRoot(["."], dir, web)).toEqual(["apps/web"]);
    expect(rewriteArgsForRoot([".", "../../starship.config.ts"], dir, ci)).toEqual([
      "tooling/ci",
      "starship.config.ts",
    ]);
    expect(rewriteArgsForRoot(["--print-config", "src/index.ts"], dir, web)).toEqual([
      "--print-config",
      "apps/web/src/index.ts",
    ]);
    expect(rewriteArgsForRoot(["--tsconfig=tsconfig.json", "src"], dir, web)).toEqual([
      "--tsconfig=apps/web/tsconfig.json",
      "apps/web/src",
    ]);
    expect(rewriteArgsForRoot(["--cache", "--cache-location", ".eslintcache"], dir, web)).toEqual([
      "--cache",
      "--cache-location",
      ".eslintcache",
      "apps/web",
    ]);
    expect(rewriteArgsForRoot(["--cache-strategy", "content"], dir, web)).toEqual([
      "--cache-strategy",
      "content",
      "apps/web",
    ]);
    expect(rewriteArgsForRoot(["--flag", "unstable_ts_config"], dir, web)).toEqual([
      "--flag",
      "unstable_ts_config",
      "apps/web",
    ]);
    expect(rewriteArgsForRoot(["--cwd", "src"], dir, web)).toEqual(["--cwd", "apps/web/src"]);
    expect(rewriteArgsForRoot(["--cwd", "src", "foo.ts"], dir, web)).toEqual([
      "--cwd",
      "apps/web/src",
      "foo.ts",
    ]);
    expect(rewriteArgsForRoot(["--staged"], dir, web)).toEqual(["--staged", "apps/web"]);
    expect(rewriteArgsForRoot(["--changed=main"], dir, web)).toEqual([
      "--changed=main",
      "apps/web",
    ]);
    expect(rewriteArgsForRoot(["--stdin", "--stdin-filename", "a.ts"], dir, web)).toEqual([
      "--stdin",
      "--stdin-filename",
      "apps/web/a.ts",
    ]);
    expect(
      rewriteArgsForRoot(
        [
          "--ignore-pattern",
          "src/routes/**",
          "--ignore-pattern=!./src/keep.ts",
          "--ignore-pattern",
          "*.gen.ts",
          "--plugin",
          "./local-plugin.js",
          "--plugin",
          "eslint-plugin-foo",
          "--parser=./local-parser.js",
          "--parser=@typescript-eslint/parser",
        ],
        dir,
        web,
      ),
    ).toEqual([
      "--ignore-pattern",
      "apps/web/src/routes/**",
      "--ignore-pattern=!apps/web/src/keep.ts",
      "--ignore-pattern",
      "*.gen.ts",
      "--plugin",
      "apps/web/local-plugin.js",
      "--plugin",
      "eslint-plugin-foo",
      "--parser=apps/web/local-parser.js",
      "--parser=@typescript-eslint/parser",
      "apps/web",
    ]);
  });

  test("LINT_VALUE_FLAGS covers every value-taking flag reported by bun lint --help --all", () => {
    const proc = Bun.spawnSync([process.execPath, "lint", "--no-script", "--help", "--all"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(proc.exitCode).toBe(0);
    const help = proc.stdout.toString("utf8");
    const missing: Array<string> = [];
    for (const line of String.split(help, "\n")) {
      const match = Option.getOrNull(
        String.match(/^\s+(?:(-[A-Za-z]),\s+)?(--[a-z0-9-]+)=<val>/)(line),
      );
      if (match === null) {
        continue;
      }
      const shortFlag = match[1];
      const longFlag = match[2];
      if (longFlag === "--changed") {
        continue;
      }
      if (shortFlag !== undefined && !LINT_VALUE_FLAGS.has(shortFlag)) {
        missing.push(shortFlag);
      }
      if (longFlag !== undefined && !LINT_VALUE_FLAGS.has(longFlag)) {
        missing.push(longFlag);
      }
    }
    expect(missing).toEqual([]);
  });

  test("relocateOxlintConfig moves ignorePatterns to flags without dropping wildcards and relocates overrides", () => {
    const dir = tempDir();
    const relocated = relocateOxlintConfig(
      {
        ignorePatterns: ["**/routeTree.gen.ts", "apps/*/gen/**", "*.gen.ts", "dist/"],
        overrides: [
          { files: ["apps/web/src/index.ts"], rules: { "no-console": "off" } },
          { files: ["apps/api/**"], excludeFiles: ["apps/api/**/*.test.ts"] },
        ],
      },
      dir,
    );
    expect(relocated.config.ignorePatterns).toEqual([]);
    expect(relocated.ignoreFlags).toEqual([
      "--ignore-pattern=**/routeTree.gen.ts",
      "--ignore-pattern=**/routeTree.gen.ts/**",
      "--ignore-pattern=apps/*/gen/**",
      "--ignore-pattern=*.gen.ts",
      "--ignore-pattern=dist",
      "--ignore-pattern=dist/**",
    ]);
    expect(relocated.config.overrides?.[0]?.files[0]).toEndWith("/apps/web/src/index.ts");
    expect(relocated.config.overrides?.[0]).not.toHaveProperty("excludeFiles");
    expect(relocated.config.overrides?.[1]?.excludeFiles).toEqual([
      relocateOverrideGlob("apps/api/**/*.test.ts", dir),
    ]);
  });

  test("decodeOxlintRules and decodeOxlintOverrides validate severities", () => {
    expect(
      decodeOxlintRules({
        "oracle/replayable-seed": ["error", { envPrefix: "APP" }],
        "no-console": "allow",
        "no-debugger": "deny",
      }).pipe(Result.isSuccess),
    ).toBe(true);
    expect(decodeOxlintRules({ "no-console": "loud" }).pipe(Result.isFailure)).toBe(true);

    const valid = decodeOxlintOverrides([
      {
        files: ["src/index.ts"],
        rules: {
          "no-console": "off",
          "typescript/consistent-type-definitions": ["error", "type"],
        },
      },
    ]);
    expect(valid.pipe(Result.isSuccess)).toBe(true);

    const invalid = decodeOxlintOverrides([
      {
        files: ["src/index.ts"],
        rules: { "no-console": "loud" },
      },
    ]);
    expect(invalid.pipe(Result.isFailure)).toBe(true);
  });

  test("doctorProblems flags bunfig.toml overrides and unloadableConfig matches Cannot use and Cannot read", () => {
    const problems = doctorProblems(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        config: {
          path: "/repo/node_modules/.starship/oxlint-abc.json",
          kind: "oxlint",
          ignored: null,
          bunfig: "bunfig.toml",
        },
        files: { not_linted: {} },
        rules: { not_run: [] },
      }).pipe(Result.getOrThrow),
    );
    expect(problems).toEqual([
      "bunfig bunfig.toml overrides the Starship lint config; remove its [lint] section",
    ]);

    expect(
      unloadableConfig(
        "error: Cannot use the configuration file /repo/node_modules/.starship/a.json:\n",
      ),
    ).toBe("/repo/node_modules/.starship/a.json");
    expect(
      unloadableConfig(
        "error: Cannot read the configuration file /repo/node_modules/.starship/a.json:\n",
      ),
    ).toBe("/repo/node_modules/.starship/a.json");
  });
});

const diagnosisOf = (source: string, kind?: WorkspaceGuard["kind"]): string | undefined => {
  const program: unknown = parseSync("big.ts", source).program;
  if (!isAstNode(program)) {
    throw new Error("oxc-parser returned no program");
  }
  const guard =
    kind === undefined ? undefined : { name: "@acme/a", dir: "apps/a", kind, tests: false };
  return anatomyDiagnosis(fileAnatomy(program, undefined), "apps/a/src/big.ts", guard);
};

describe("file anatomy by workspace kind", () => {
  const mixed =
    'export const load = () => fetch("https://acme.test");\nexport const total = (a) => load(a);\nexport const twice = (a) => a * 2;\n';

  test("only domain, vendor, and unowned files hear that I/O mixes with pure logic", () => {
    for (const kind of ["domain", "vendor", undefined] as const) {
      expect(diagnosisOf(mixed, kind)).toContain(
        "move the I/O into apps/a/src/http/big.ts and keep the pure functions where an oracle can own them",
      );
    }
    for (const kind of ["service", "ui", "shared", "platform", "tooling"] as const) {
      expect(diagnosisOf(mixed, kind)).toBeUndefined();
    }
  });

  test("every kind still hears about Context.Service classes and groups that never meet", () => {
    const services =
      'class Orders extends Context.Service()("Orders") {}\nclass Mailer extends Context.Service()("Mailer") {}\n';
    const groups = "const a = 1;\nexport const b = a;\nconst c = fetch;\nexport const d = c;\n";
    for (const kind of ["service", "ui", "domain"] as const) {
      expect(diagnosisOf(services, kind)).toStartWith("It declares 2 Context.Service classes");
    }
    expect(diagnosisOf(groups, "service")).toStartWith("It holds 2 groups that never reference");
  });
});
