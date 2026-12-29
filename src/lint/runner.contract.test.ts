import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Array, Option, Order, Record, Result, Schema, String } from "effect";
import { writeLintConfigCache } from "./cache.ts";
import { createStarshipOxlintConfig } from "./config.ts";
import { ignorePatternsOf } from "./ignored-files.ts";
import { relocateOxlintConfig } from "./relocate.ts";
import {
  bunVersionProblem,
  doctorArgsOf,
  doctorProblems,
  hasExplicitConfig,
  LINT_FLAGS,
  lintTargetsOf,
  listFilesArgsOf,
  passSummary,
  printsPassSummary,
  runnableTestFiles,
  runStarshipLint,
  unlintedTestProblems,
  unloadableConfig,
} from "./runner.ts";

const PACKAGE_ROOT = join(import.meta.dir, "../..");
const DEFAULT_CONFIG = fileURLToPath(
  import.meta.resolve("@stacbuild/starship/lint/default-config"),
);
const dirs: Array<string> = [];

function project(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-lint-runner-"));
  dirs.push(dir);
  for (const [name, text] of Record.toEntries(files)) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  return dir;
}

const LintDiagnostic = Schema.Struct({
  code: Schema.optionalKey(Schema.String),
  filename: Schema.optionalKey(Schema.String),
});

const LintReport = Schema.fromJsonString(
  Schema.Struct({
    diagnostics: Schema.Array(LintDiagnostic),
  }),
);

function parseDiagnostics(jsonText: string): ReadonlyArray<typeof LintDiagnostic.Type> {
  const decoded = Schema.decodeOption(LintReport)(jsonText);
  return Option.isSome(decoded) ? decoded.value.diagnostics : [];
}

const DoctorConfig = Schema.Struct({
  path: Schema.NullOr(Schema.String),
  kind: Schema.String,
  nested: Schema.Array(Schema.String),
  ignored: Schema.NullOr(Schema.String),
});

const decodeDoctor = Schema.decodeUnknownResult(
  Schema.fromJsonString(Schema.Struct({ config: DoctorConfig })),
);

async function doctorConfig(args: ReadonlyArray<string>): Promise<typeof DoctorConfig.Type> {
  const child = Bun.spawn(
    [process.execPath, "lint", "--no-script", "--doctor", "--format=json", ...args],
    { cwd: PACKAGE_ROOT, stdout: "pipe", stderr: "pipe" },
  );
  const [report, errors, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect({ exitCode, errors }).toEqual({ exitCode: 0, errors: "" });
  return decodeDoctor(report).pipe(Result.getOrThrow).config;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function probesWith(configBytes: number): Promise<string> {
  const dir = project({ "oxlint.json": String.repeat(configBytes)(" ") });
  const bun = join(dir, "bun");
  const log = join(dir, "probes.log");
  writeFileSync(
    bun,
    Array.join(
      [
        "#!/bin/sh",
        'case "$*" in',
        `*--doctor*) echo "doctor starts" >> "${log}"`,
        "  tries=0",
        `  while [ $tries -lt 300 ] && ! grep -q list "${log}"; do tries=$((tries + 1)); done`,
        `  echo "doctor ends" >> "${log}";;`,
        `*--list-files*) echo "list starts" >> "${log}";;`,
        "esac",
        "",
      ],
      "\n",
    ),
  );
  chmodSync(bun, 0o755);
  await runStarshipLint(["."], dir, bun, {
    root: dir,
    configPath: join(dir, "oxlint.json"),
    ignoreFlags: [],
  });
  return readFileSync(log, "utf8");
}

describe("starship-lint runner", () => {
  test("fails a test file that arms a real timer, and passes it without", async () => {
    const config = `export { default } from ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(DEFAULT_CONFIG))};\n`;
    const tsconfig = Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        compilerOptions: { lib: ["es2024", "dom"], strict: true },
      }),
    );
    const waits = project({
      "oxlint.config.ts": config,
      "tsconfig.json": tsconfig,
      "a.test.ts": "export const timer = setTimeout(() => undefined, 10);\n",
    });
    const clean = project({
      "oxlint.config.ts": config,
      "tsconfig.json": tsconfig,
      "a.test.ts": "export const later = queueMicrotask(() => undefined);\n",
    });
    expect(await runStarshipLint(["."], waits)).toBe(1);
    expect(await runStarshipLint(["."], clean)).toBe(0);
  });

  test("refuses every way a test file can arm a real timer across all Bun test casings, and only in tests", async () => {
    const dir = project({
      "oxlint.config.ts": `export { default } from ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(DEFAULT_CONFIG))};\n`,
      "tsconfig.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          compilerOptions: {
            lib: ["es2024", "dom"],
            strict: true,
            allowJs: true,
            jsx: "react-jsx",
          },
        }),
      ),
      "a.test.ts": "setTimeout(() => undefined, 1);\n",
      "b.spec.ts": "export const signal = AbortSignal.timeout(10);\n",
      "c.test.tsx": "globalThis.setTimeout(() => undefined, 1);\n",
      "d.test.js": "globalThis.setInterval(() => undefined, 1);\n",
      "e.spec.jsx": 'import { setTimeout } from "node:timers";\nexport { setTimeout };\n',
      "f.test.ts": 'import { setTimeout } from "timers/promises";\nexport { setTimeout };\n',
      "g.test.ts": 'import { setInterval } from "timers";\nexport { setInterval };\n',
      "h.test.ts": "await Bun.sleep(1);\n",
      "i_test.ts": "setTimeout(() => undefined, 1);\n",
      "j.test.mts": "setTimeout(() => undefined, 1);\n",
      "k_spec.cjs": "setTimeout(() => undefined, 1);\n",
      "l.spec.cts": "setTimeout(() => undefined, 1);\n",
      "m.test.mjs": "setTimeout(() => undefined, 1);\n",
      "n.Test.ts": "setTimeout(() => undefined, 1);\n",
      "o.SPEC.ts": "setTimeout(() => undefined, 1);\n",
      "p_TEST.js": "setTimeout(() => undefined, 1);\n",
      "work.ts": "export const signal = AbortSignal.timeout(10);\n",
    });
    const lint = Bun.spawn(
      [process.execPath, "lint", ...LINT_FLAGS, "--format=json", "--all", "."],
      {
        cwd: dir,
        stdout: "pipe",
        stderr: "ignore",
      },
    );
    const [report] = await Promise.all([new Response(lint.stdout).text(), lint.exited]);
    const timerFiles = new Set(
      Array.map(
        Array.filter(
          parseDiagnostics(report),
          (diag) => diag.code === "starship(no-real-timers-in-tests)",
        ),
        (diag) => diag.filename ?? "",
      ),
    );
    const expectedTestFiles = [
      "a.test.ts",
      "b.spec.ts",
      "c.test.tsx",
      "d.test.js",
      "e.spec.jsx",
      "f.test.ts",
      "g.test.ts",
      "h.test.ts",
      "i_test.ts",
      "j.test.mts",
      "k_spec.cjs",
      "l.spec.cts",
      "m.test.mjs",
      "n.Test.ts",
      "o.SPEC.ts",
      "p_TEST.js",
    ];
    for (const file of expectedTestFiles) {
      expect(timerFiles.has(file), `expected timer violation in ${file}`).toBe(true);
    }
    expect(timerFiles.has("work.ts")).toBe(false);
  });

  test("keeps the default config out of nested lookup, and loads it as an Oxlint config with -c", async () => {
    expect(await doctorConfig([])).toMatchObject({ path: null, nested: [] });
    expect(await doctorConfig(["-c", DEFAULT_CONFIG, "src/lint"])).toMatchObject({
      kind: "oxlint",
      nested: [],
      ignored: null,
    });
  });

  test("fails when the config asks for a rule bun lint skips", async () => {
    const dir = project({
      "oxlint.config.ts": 'export default { rules: { "linebreak-style": ["error", "unix"] } };\n',
      "a.ts": "export const a = 1;\n",
    });
    expect(await runStarshipLint(["."], dir)).toBe(2);
  });

  test("asks the doctor about the config given with -c, not the default one", async () => {
    const dir = project({
      "oxlint.config.ts": "export default { rules: {} };\n",
      "oxlint.config.mts": 'export default { rules: { "linebreak-style": ["error", "unix"] } };\n',
      "a.ts": "export const a = 1;\n",
    });
    expect(await runStarshipLint(["."], dir)).toBe(0);
    expect(await runStarshipLint(["-c", "oxlint.config.mts", "."], dir)).toBe(2);
    expect(await runStarshipLint(["-c=oxlint.config.mts", "."], dir)).toBe(2);
  });

  test("fails when bun test would run a test file that bun lint skips", async () => {
    const config = `export { default } from ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(DEFAULT_CONFIG))};\n`;
    const tsconfig = Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        compilerOptions: { lib: ["es2024", "dom"], strict: true },
      }),
    );
    const skipped = project({
      "oxlint.config.ts": config,
      "tsconfig.json": tsconfig,
      "src/upper.test.TS": "export const timer = setTimeout(() => undefined, 10);\n",
      "src/mixed.Spec.Mts": "export const timer = setTimeout(() => undefined, 10);\n",
    });
    const linted = project({
      "oxlint.config.ts": config,
      "tsconfig.json": tsconfig,
      "src/lower.Test.ts": "export const later = queueMicrotask(() => undefined);\n",
      ".hidden/ignored.test.TS": "export const timer = setTimeout(() => undefined, 10);\n",
    });
    expect(await runStarshipLint(["."], skipped)).toBe(2);
    expect(await runStarshipLint(["."], linted)).toBe(0);
  });

  test("skips the test files that the generated config ignores, and only those", async () => {
    const dir = project({
      "tsconfig.json": '{ "compilerOptions": { "strict": true } }\n',
      "src/a.ts": "export const a = 1;\n",
      "fixtures/one/b.test.ts": "debugger;\n",
    });
    const lintWith = async (ignorePatterns: ReadonlyArray<string>): Promise<number> => {
      const generated = writeLintConfigCache(dir, createStarshipOxlintConfig({ ignorePatterns }), {
        allowTempFallback: true,
      });
      try {
        return await runStarshipLint(["."], dir, process.execPath, generated);
      } finally {
        generated.cleanup?.();
      }
    };
    expect(await lintWith([])).toBe(1);
    expect(await lintWith(["fixtures/**"])).toBe(0);
    writeFileSync(join(dir, "src/c.test.TS"), "export const c = 1;\n");
    expect(await lintWith(["fixtures/**"])).toBe(2);
  });

  test("fails when the doctor fails, however much it prints", async () => {
    const dir = project({});
    const bun = join(dir, "bun");
    writeFileSync(
      bun,
      '#!/bin/sh\ncase "$*" in *--doctor*) yes "a diagnostic" | head -n 100000 >&2; echo "the end" >&2; exit 3;; esac\n',
    );
    chmodSync(bun, 0o755);
    expect(await runStarshipLint(["."], dir, bun)).toBe(2);
  });

  test("runs --doctor and --list-files at once, and in turn when the generated config is over 256 KiB", async () => {
    const [light, heavy] = await Promise.all([probesWith(1024), probesWith(256 * 1024 + 1)]);
    expect(String.endsWith("doctor ends\n")(light)).toBe(true);
    expect(heavy).toBe("doctor starts\ndoctor ends\nlist starts\n");
  });
});

describe("pass summary", () => {
  test("counts the linted files on one line", () => {
    expect(passSummary("/repo/a.ts\n/repo/b.ts\n")).toBe(
      "✓ starship lint: 2 file(s) linted, no errors\n",
    );
  });

  test("prints beside text reports and never beside a machine report or printed information", () => {
    for (const args of [
      [],
      ["src"],
      ["--quiet", "--fix"],
      ["--format=pretty"],
      ["-f", "stylish"],
      ["--", "--rules"],
    ]) {
      expect({ args, prints: printsPassSummary(args) }).toEqual({ args, prints: true });
    }
    for (const args of [
      ["--format=json", "--output-file=lint.json"],
      ["--format", "github"],
      ["-f", "json"],
      ["-fjson"],
      ["-f=sarif"],
      ["--list-files"],
      ["--rules"],
      ["--explain=no-console"],
      ["--print-config=a.ts"],
      ["--silent"],
    ]) {
      expect({ args, prints: printsPassSummary(args) }).toEqual({ args, prints: false });
    }
  });
});

describe("bunVersionProblem", () => {
  test("refuses a Bun without the built-in bun lint, the old canary included, and accepts 1.5.0 and later", () => {
    expect(bunVersionProblem("1.4.4")).toBe(
      "Starship needs Bun 1.5.0 or later, and this is Bun 1.4.4; run `bun upgrade`",
    );
    expect(bunVersionProblem("1.4.6")).toBeDefined();
    expect(bunVersionProblem("1.5.0")).toBeUndefined();
    expect(bunVersionProblem("1.5.1")).toBeUndefined();
    expect(bunVersionProblem("2.0.0")).toBeUndefined();
  });
});

describe("doctorArgsOf", () => {
  test("keeps config, files, and rules while dropping reporting and fix flags", () => {
    expect(
      doctorArgsOf([
        "-c",
        "other.config.ts",
        "--rule",
        "eqeqeq: error",
        "-f",
        "json",
        "-o",
        "out.json",
        "--format=stylish",
        "--quiet",
        "--fix",
        "--fix-type=layout",
        "--max-warnings",
        "0",
        "src",
      ]),
    ).toEqual([
      "lint",
      "--no-script",
      "--flavor=oxlint",
      "--type-aware",
      "--no-inline-config",
      "--doctor",
      "--format=json",
      "-c",
      "other.config.ts",
      "--rule",
      "eqeqeq: error",
      "src",
    ]);
  });

  test("swaps --type-aware for --no-type-aware when the config skips type information", () => {
    expect(doctorArgsOf(["src"], false)).toEqual([
      "lint",
      "--no-script",
      "--flavor=oxlint",
      "--no-type-aware",
      "--no-inline-config",
      "--doctor",
      "--format=json",
      "src",
    ]);
    expect(listFilesArgsOf(["--quiet", "src"], false)).toEqual([
      "lint",
      "--no-script",
      "--flavor=oxlint",
      "--no-type-aware",
      "--no-inline-config",
      "--list-files",
      "src",
    ]);
  });
});

describe("hasExplicitConfig", () => {
  test("recognizes -c with a separate, attached, or --config path", () => {
    expect(hasExplicitConfig(["-c", "a.ts"])).toBe(true);
    expect(hasExplicitConfig(["-ca.ts"])).toBe(true);
    expect(hasExplicitConfig(["-c=a.ts"])).toBe(true);
    expect(hasExplicitConfig(["--config", "a.ts"])).toBe(true);
    expect(hasExplicitConfig(["--config=a.ts"])).toBe(true);
    expect(hasExplicitConfig(["src", "--fix"])).toBe(false);
  });
});

describe("lintTargetsOf", () => {
  test("keeps positional paths, skips flag values, and gives up on partial selections", () => {
    expect(lintTargetsOf(["-c", "x.config.ts", "--rule", "eqeqeq: error", "src", "lib"])).toEqual([
      "src",
      "lib",
    ]);
    expect(lintTargetsOf(["-c", "x.config.ts"])).toEqual(["."]);
    expect(lintTargetsOf(["--staged"])).toBeUndefined();
    expect(lintTargetsOf(["--changed=main", "src"])).toBeUndefined();
  });
});

describe("unloadableConfig", () => {
  test("names the config bun lint cannot load, and nothing for any other failure", () => {
    expect(
      unloadableConfig(
        Array.join(
          [
            "error: Cannot load the configuration file /repo/oxlint.config.ts:",
            "error: sunsets.yaml is invalid",
            "",
            "Bun v1.5.0 (macOS arm64)",
          ],
          "\n",
        ),
      ),
    ).toBe("/repo/oxlint.config.ts");
    expect(unloadableConfig("error: unknown rule linebreak-style\n")).toBeUndefined();
  });
});

describe("unlintedTestProblems", () => {
  test("names each test file bun test finds that the listed lint files leave out", () => {
    const dir = project({
      "a.test.ts": "",
      "b.TEST.TS": "",
      "node_modules/pkg/c.test.ts": "",
      ".cache/d.test.ts": "",
      "e.ts": "",
    });
    const tests = runnableTestFiles(["."], dir);
    expect(
      Array.map(tests, (file) =>
        String.slice(Option.getOrElse(String.lastIndexOf("/")(file), () => -1) + 1)(file),
      ),
    ).toEqual(["a.test.ts", "b.TEST.TS"]);
    const lintedA = Array.join(
      Array.filter(tests, (file) => String.endsWith("a.test.ts")(file)),
      "\n",
    );
    expect(unlintedTestProblems(tests, lintedA, dir)).toEqual([
      "1 test file(s) that bun test runs are not linted (rename to a lowercase extension or stop ignoring them): b.TEST.TS",
    ]);
    expect(unlintedTestProblems(tests, Array.join(tests, "\n"), dir)).toEqual([]);
  });
});

describe("runnableTestFiles", () => {
  test("leaves out the same files as bun lint for each kind of ignore pattern", async () => {
    const dir = realpathSync(
      project({
        "a.test.ts": "",
        "gen/b.test.ts": "",
        "gen/deep/c.test.ts": "",
        "src/gen/d.test.ts": "",
        "src/e.gen.test.ts": "",
        "src/keep.test.ts": "",
        "src/other.test.ts": "",
        "apps/web/gen/f.test.ts": "",
        "apps/web/[id]/g.test.ts": "",
        "oxlint.json": "{}",
      }),
    );
    for (const patterns of [
      [],
      ["gen/**"],
      ["gen"],
      ["/gen"],
      ["gen/"],
      ["./gen"],
      ["**/gen/**"],
      ["*.gen.test.ts"],
      ["apps/*/gen/**"],
      [globalThis.String.raw`apps/web/\[id\]/**`],
      ["src/*.ts", "!src/keep.test.ts"],
      ["src/**", "!src/keep.test.ts"],
      ["src/gen/**", "!src/gen/d.test.ts"],
      ["src", "!src/keep.test.ts"],
      ["!src/keep.test.ts", "src/*.ts"],
    ]) {
      const { ignoreFlags } = relocateOxlintConfig({ ignorePatterns: patterns }, dir);
      const listing = Bun.spawn(
        [process.execPath, ...listFilesArgsOf(["-c", "oxlint.json", ...ignoreFlags, "."], false)],
        { cwd: dir, stdout: "pipe", stderr: "ignore" },
      );
      const listed = Array.filter(
        String.split(await new Response(listing.stdout).text(), "\n"),
        (line) => String.endsWith(".test.ts")(line),
      );
      expect({
        patterns,
        files: runnableTestFiles(["."], dir, ignorePatternsOf(ignoreFlags)),
      }).toEqual({
        patterns,
        files: Array.sort(listed, Order.String),
      });
    }
  });
});

function doctorReportJson(overrides: {
  readonly config?: {
    readonly path: string | null;
    readonly kind: string;
    readonly ignored: string | null;
  };
  readonly files?: { readonly not_linted: Readonly<Record<string, number>> };
  readonly rules?: {
    readonly not_run: ReadonlyArray<{ readonly rule: string; readonly reason: string }>;
  };
}): string {
  return Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      config: { path: "oxlint.config.ts", kind: "oxlint", ignored: null },
      files: { not_linted: {} },
      rules: { not_run: [] },
      ...overrides,
    }),
  );
}

describe("doctorProblems", () => {
  test("names each rule and file that does not run", () => {
    expect(
      doctorProblems(
        doctorReportJson({
          files: { not_linted: { ".vue": 2 } },
          rules: { not_run: [{ rule: "linebreak-style", reason: "formatting" }] },
        }),
      ),
    ).toEqual(["2 .vue file(s) cannot be linted", "linebreak-style does not run (formatting)"]);
  });

  test("refuses a non-oxlint config and invalid JSON", () => {
    expect(
      doctorProblems(
        doctorReportJson({ config: { path: "eslint.config.ts", kind: "eslint", ignored: null } }),
      ),
    ).toEqual(["expected an Oxlint config, found eslint.config.ts"]);
    expect(doctorProblems("not json")).toEqual(["bun lint --doctor printed no valid JSON report"]);
  });

  test("finds nothing in a clean report", () => {
    expect(doctorProblems(doctorReportJson({}))).toEqual([]);
  });
});
