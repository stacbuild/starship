import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Result } from "effect";
import { LINT_FLAGS } from "../lint/index.ts";
import type { StarshipConfigInput } from "../core/index.ts";
import { createOracleJsPlugin, oracleRules } from "../oracle/lint.ts";
import type { OracleIo } from "../oracle/runner.ts";
import { oracleStrictPackages, runOracleCommand } from "./index.ts";

const CONFIG_MODULE = join(import.meta.dir, "../lint/config.ts");
const STARSHIP_PACKAGE = resolve(import.meta.dir, "../..");
const BUN_TYPES = dirname(Bun.resolveSync("@types/bun/package.json", import.meta.dir));
const dirs: Array<string> = [];

type Diagnostic = {
  readonly code: string;
  readonly filename: string;
  readonly message: string;
};

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function scratchProject(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-cli-oracle-"));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
}

function textField(entries: ReadonlyArray<readonly [string, unknown]>, field: string): string {
  const value = entries.find(([key]) => key === field)?.[1];
  return typeof value === "string" ? value : "";
}

function lintJson(dir: string): ReadonlyArray<Diagnostic> {
  const proc = Bun.spawnSync(
    [
      process.execPath,
      "lint",
      ...LINT_FLAGS,
      "-c",
      "oxlint.config.ts",
      "--format=json",
      "--all",
      ".",
    ],
    {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const parsed: unknown = JSON.parse(proc.stdout.toString());
  if (typeof parsed !== "object" || parsed === null) {
    return [];
  }
  const diagnostics: unknown = Object.entries(parsed).find(([key]) => key === "diagnostics")?.[1];
  if (!Array.isArray(diagnostics)) {
    return [];
  }
  const items: ReadonlyArray<unknown> = diagnostics;
  return items.flatMap((item) => {
    if (typeof item !== "object" || item === null) {
      return [];
    }
    const entries = Object.entries(item);
    return [
      {
        code: textField(entries, "code"),
        filename: textField(entries, "filename"),
        message: textField(entries, "message"),
      },
    ];
  });
}

function codesOf(diagnostics: ReadonlyArray<Diagnostic>, filename: string): ReadonlyArray<string> {
  return diagnostics.flatMap((diagnostic) =>
    diagnostic.filename === filename ? [`${diagnostic.code}: ${diagnostic.message}`] : [],
  );
}

function oracleCodes(
  diagnostics: ReadonlyArray<Diagnostic>,
  filename: string,
): ReadonlySet<string> {
  return new Set(
    diagnostics
      .filter((diagnostic) => diagnostic.filename === filename)
      .flatMap((diagnostic) => (diagnostic.code.startsWith("oracle(") ? [diagnostic.code] : [])),
  );
}

const lines = (...parts: ReadonlyArray<string>): string => `${parts.join("\n")}\n`;

function oxlintConfig(root: string): string {
  return lines(
    `import { createStarshipOxlintConfig } from ${JSON.stringify(CONFIG_MODULE)};`,
    "export default createStarshipOxlintConfig({",
    `  jsPlugins: [${JSON.stringify(createOracleJsPlugin())}],`,
    `  rules: ${JSON.stringify(
      oracleRules({
        requireOracleTests: {
          root,
          workspaces: [
            { name: "@example/orders", dir: "packages/orders", kind: "domain" },
            { name: "@example/web", dir: "packages/web", kind: "app" },
            { name: "@example/db", dir: "packages/db", kind: "platform" },
            { name: "@example/tools", dir: "packages/tools", kind: "tooling" },
          ],
          frozen: ["packages/orders/src/legacy.test.ts"],
        },
      }),
    )},`,
    "});",
  );
}

function linkModules(root: string): void {
  mkdirSync(join(root, "node_modules", "@stacbuild"), { recursive: true });
  mkdirSync(join(root, "node_modules", "@types"), { recursive: true });
  symlinkSync(STARSHIP_PACKAGE, join(root, "node_modules", "@stacbuild", "starship"), "dir");
  symlinkSync(BUN_TYPES, join(root, "node_modules", "@types", "bun"), "dir");
}

const GOOD_ORACLE = lines(
  'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
  'import { isAdult } from "./adult.ts";',
  "oracleProperty({",
  '  id: "adult",',
  '  law: { statement: "For every age.", authority: "Fixture.", limits: "None." },',
  '  owns: ["src/adult.ts#isAdult"],',
  "  model: (age: number) => age >= 18,",
  "  histories: { arbitrary: fc.integer({ min: 0, max: 120 }), runs: 10, fixedSeeds: [1] },",
  "  driver: (age: number, observe: (checkpoint: string, value: unknown) => void) => {",
  '    observe("adult", isAdult(age));',
  "  },",
  "  check: (_age: number, trace: ReadonlyArray<{ readonly value: unknown }>, expected: boolean) =>",
  '    differs("adult", "adult", trace[0]?.value, expected) ?? pass,',
  "});",
);

const BAD_ORACLE = lines(
  'import { oracleProperty, pass } from "@stacbuild/starship/oracle";',
  'import * as raw from "fast-check";',
  'import { expect, it } from "vitest";',
  'it("an example", () => {',
  "  expect(1).toBe(1);",
  "});",
  "raw.assert(raw.property(raw.nat(), () => true));",
  "oracleProperty({",
  '  id: "orders",',
  "  model: () => Date.now(),",
  "  histories: { arbitrary: raw.nat(), runs: 10, fixedSeeds: [Math.random()] },",
  "  driver: () => undefined,",
  "  check: () => pass,",
  "});",
);

const BAD_PROBE = lines(
  "export function take(queue: Array<number>): number | undefined {",
  "  globalThis.__oracleProbe?.('orders#empty', queue.length === 0);",
  "  return queue.shift();",
  "}",
);

const GOOD_PROBE = lines(
  "declare global {",
  "  var __oracleProbe: ((name: string, condition: unknown) => void) | undefined;",
  "}",
  "",
  "export function isAdult(age: number): boolean {",
  "  const probing = typeof process === 'undefined' ? false : process.env.NODE_ENV !== 'production';",
  "  probing && globalThis.__oracleProbe?.('orders#adult', age >= 18);",
  "  return age >= 18;",
  "}",
);

const PLAIN_TEST = lines(
  'import { expect, test } from "bun:test";',
  'test("plain", () => {',
  "  expect(1).toBe(1);",
  "});",
);

const HIDDEN_TEST = lines(
  'import { expect, test } from "bun:test";',
  "export function double(value: number): number {",
  "  return value * 2;",
  "}",
  'test("hidden in a plain source file", () => {',
  "  expect(double(2)).toBe(4);",
  "});",
);

const TYPE_HELPER = lines(
  'import type { Mock } from "bun:test";',
  "export type Spy = Mock<() => void>;",
);

describe("starship lint with @stacbuild/starship/oracle", () => {
  test("runs all seven oracle rules through bun lint, and leaves well-formed oracle files and probes free of every diagnostic", () => {
    const root = scratchProject({
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "es2024",
          lib: ["es2024", "dom"],
          module: "preserve",
          strict: true,
          types: ["bun"],
        },
      }),
      "sunsets.yaml": "[]\n",
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
      "packages/orders/package.json": JSON.stringify({ name: "@example/orders" }),
      "packages/orders/src/orders.oracle.test.ts": BAD_ORACLE,
      "packages/orders/src/adult.oracle.test.ts": GOOD_ORACLE,
      "packages/orders/src/queue.ts": BAD_PROBE,
      "packages/orders/src/adult.ts": GOOD_PROBE,
      "packages/orders/src/orders.test.ts": PLAIN_TEST,
      "packages/orders/src/legacy.test.ts": PLAIN_TEST,
      "packages/orders/src/orders.smoke.test.ts": PLAIN_TEST,
      "packages/orders/src/orders.oracle.smoke.test.ts": PLAIN_TEST,
      "packages/orders/src/sneaky.ts": HIDDEN_TEST,
      "packages/orders/src/spy.ts": TYPE_HELPER,
      "packages/web/package.json": JSON.stringify({ name: "@example/web" }),
      "packages/web/src/web.smoke.test.ts": PLAIN_TEST,
      "packages/web/src/web.spec.ts": PLAIN_TEST,
      "packages/web/src/sneaky.ts": HIDDEN_TEST,
      "packages/db/package.json": JSON.stringify({ name: "@example/db" }),
      "packages/db/src/db.smoke.test.ts": PLAIN_TEST,
      "packages/tools/package.json": JSON.stringify({ name: "@example/tools" }),
      "packages/tools/src/tools.test.ts": PLAIN_TEST,
    });
    linkModules(root);
    writeFileSync(join(root, "oxlint.config.ts"), oxlintConfig(root));

    const diagnostics = lintJson(root);
    expect(
      [...oracleCodes(diagnostics, "packages/orders/src/orders.oracle.test.ts")].toSorted(),
    ).toEqual([
      "oracle(no-direct-tanstack)",
      "oracle(no-unit-test)",
      "oracle(oracle-property-only)",
      "oracle(pure-model)",
      "oracle(replayable-seed)",
    ]);
    expect([...oracleCodes(diagnostics, "packages/orders/src/queue.ts")]).toEqual([
      "oracle(probe-form)",
    ]);
    for (const failing of [
      "packages/orders/src/orders.test.ts",
      "packages/orders/src/orders.smoke.test.ts",
      "packages/orders/src/orders.oracle.smoke.test.ts",
      "packages/orders/src/sneaky.ts",
      "packages/web/src/web.spec.ts",
      "packages/web/src/sneaky.ts",
    ]) {
      expect([...oracleCodes(diagnostics, failing)], failing).toEqual([
        "oracle(require-oracle-tests)",
      ]);
    }
    for (const clean of [
      "packages/orders/src/legacy.test.ts",
      "packages/orders/src/spy.ts",
      "packages/web/src/web.smoke.test.ts",
      "packages/db/src/db.smoke.test.ts",
      "packages/tools/src/tools.test.ts",
    ]) {
      expect([...oracleCodes(diagnostics, clean)], clean).toEqual([]);
    }
    for (const spotless of [
      "packages/orders/src/adult.oracle.test.ts",
      "packages/orders/src/adult.ts",
    ]) {
      expect(codesOf(diagnostics, spotless), spotless).toEqual([]);
    }
  });
});

describe("starship lint with the opt-in oracle law rules", () => {
  test("law-concise and no-fake-attribution stay off by default and report through bun lint once configured", () => {
    const law = lines(
      'import { oracleProperty } from "@stacbuild/starship/oracle";',
      'const WHO = "Ada (GitHub ada)";',
      "const LAW = {",
      '  statement: ["For every order, a refund pays once", "and never more than was paid."].join(" "),',
      "  authority: `Decision by ${WHO}, 2026-01-02`,",
      "};",
      'oracleProperty({ id: "refund", law: LAW });',
    );
    const configured = (options: Parameters<typeof oracleRules>[0]): string =>
      lines(
        `import { createStarshipOxlintConfig } from ${JSON.stringify(CONFIG_MODULE)};`,
        "export default createStarshipOxlintConfig({",
        `  jsPlugins: [${JSON.stringify(createOracleJsPlugin())}],`,
        `  rules: ${JSON.stringify(oracleRules(options))},`,
        "});",
      );
    const files = {
      "tsconfig.json": JSON.stringify({
        compilerOptions: { target: "es2024", lib: ["es2024"], module: "preserve", strict: true },
      }),
      "src/refund.oracle.test.ts": law,
    };
    const off = scratchProject({ ...files, "oxlint.config.ts": configured({}) });
    linkModules(off);
    expect([...oracleCodes(lintJson(off), "src/refund.oracle.test.ts")]).toEqual([]);

    const on = scratchProject({
      ...files,
      "oxlint.config.ts": configured({ maxStatementChars: 40, banFakeAttribution: true }),
    });
    linkModules(on);
    const diagnostics = lintJson(on).filter(
      (diagnostic) => diagnostic.filename === "src/refund.oracle.test.ts",
    );
    expect([...oracleCodes(diagnostics, "src/refund.oracle.test.ts")].toSorted()).toEqual([
      "oracle(law-concise)",
      "oracle(no-fake-attribution)",
    ]);
    expect(
      diagnostics.some((diagnostic) =>
        diagnostic.message.includes(
          "This law.statement has 65 characters, over the 40-character limit.",
        ),
      ),
    ).toBe(true);
  });
});

type Captured = {
  readonly stdout: Array<string>;
  readonly stderr: Array<string>;
};

function io(captured: Captured): OracleIo {
  return {
    stdout: (text) => {
      captured.stdout.push(text);
    },
    stderr: (text) => {
      captured.stderr.push(text);
    },
  };
}

describe("starship oracle", () => {
  test("prints the reference docs directory the oracle skills cite", async () => {
    const docs: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand(["--docs"], tmpdir(), io(docs))).toBe(0);
    const dir = docs.stdout.join("").trim();
    expect(existsSync(join(dir, "glossary.md"))).toBe(true);
    expect(existsSync(join(dir, "oracle-checklist.md"))).toBe(true);
  });

  test("prints its usage for --help and rejects unknown options", async () => {
    const help: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand(["--help"], tmpdir(), io(help))).toBe(0);
    expect(help.stdout.join("")).toContain("Usage: starship oracle");

    const bad: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand(["--waive-gaps"], tmpdir(), io(bad))).toBe(1);
    expect(bad.stderr.join("")).toContain("Unknown option: --waive-gaps");
  });

  test("exits 0 with a clear message, and in JSON, when the package has no oracle files", async () => {
    const root = scratchProject({
      "package.json": JSON.stringify({ name: "@example/plain", private: true }),
      "src/plain.test.ts": PLAIN_TEST,
    });
    const text: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand([], root, io(text))).toBe(0);
    expect(text.stdout.join("")).toContain("no *.oracle.test.ts files");

    const json: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand(["--json"], root, io(json))).toBe(0);
    expect(JSON.parse(json.stdout.join(""))).toMatchObject({
      exitCode: 0,
      packages: [{ name: "@example/plain", status: "skipped" }],
    });
  });
});

const withoutVitest = (name: string): boolean => name !== "vitest";

describe("starship oracle without the oracle peers", () => {
  test("stops with the install command once Starship.oracle() is declared or an oracle file exists, and runs a repository that needs neither", async () => {
    const plain = scratchProject({
      "package.json": JSON.stringify({ name: "@example/plain", private: true }),
      "starship.config.ts": `export default ${JSON.stringify({ workspaces: { packages: {} }, packs: [{ pack: "core" }] })};\n`,
    });
    const skipped: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand([], plain, io(skipped), withoutVitest)).toBe(0);
    expect(skipped.stdout.join("")).toContain("no *.oracle.test.ts files");

    writeFileSync(join(plain, "src.oracle.test.ts"), "export {};\n");
    const file: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand([], plain, io(file), withoutVitest)).toBe(2);
    expect(file.stderr.join("")).toStartWith("starship oracle: vitest is not installed.");

    const declared = scratchProject({
      "package.json": JSON.stringify({ name: "@example/declared", private: true }),
      "starship.config.ts": `export default ${JSON.stringify({ workspaces: { packages: {} }, packs: [{ pack: "core" }, { pack: "oracle" }] })};\n`,
    });
    const pack: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand([], declared, io(pack), withoutVitest)).toBe(2);
    expect(pack.stderr.join("")).toContain("\n  bun add --dev --exact @tanstack/oracles@");
    expect(pack.stdout).toEqual([]);
    const json: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand(["--json"], declared, io(json), withoutVitest)).toBe(2);
    expect(JSON.parse(json.stdout.join(""))).toEqual({ exitCode: 2, packages: [] });

    const docs: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand(["--docs"], declared, io(docs), () => false)).toBe(2);
    expect(docs.stderr.join("")).toStartWith(
      "starship oracle: @tanstack/oracles is not installed.",
    );
  });
});

const STRICT_CONFIG: StarshipConfigInput = {
  workspaces: {
    packages: {
      "@example/orders": { kind: "domain" },
      "@example/http": { kind: "platform" },
      "@example/model": { kind: "shared" },
    },
  },
  packs: [
    { pack: "core" },
    {
      pack: "oracle",
      strict: [
        { kind: ["domain"], exclude: ["src/repo/**"] },
        { packages: ["@example/model", "@example/orders"], exclude: ["src/repo/**", "src/http"] },
      ],
    },
  ],
};

function strictRepo(
  config: StarshipConfigInput,
  files: Readonly<Record<string, string>> = {},
): string {
  return scratchProject({
    ...files,
    "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
    "packages/orders/package.json": JSON.stringify({ name: "@example/orders" }),
    "packages/http/package.json": JSON.stringify({ name: "@example/http" }),
    "packages/model/package.json": JSON.stringify({ name: "@example/model" }),
    "starship.config.ts": `export default ${JSON.stringify(config, null, 2)};\n`,
  });
}

const SENIOR_ADULT = lines(
  "export function isAdult(age: number): boolean {",
  "  return age >= 18;",
  "}",
  "export function isSenior(age: number): boolean {",
  "  return age >= 65;",
  "}",
);

describe("strict ownership from starship.config.ts", () => {
  test("resolves each workspace a Starship.oracle strict rule selects, with the exclude globs of every selecting rule", () => {
    const resolved = oracleStrictPackages(strictRepo(STRICT_CONFIG));
    expect(Result.isSuccess(resolved)).toBe(true);
    expect(Result.isSuccess(resolved) ? [...resolved.success] : []).toEqual([
      ["@example/model", { exclude: ["src/repo/**", "src/http"] }],
      ["@example/orders", { exclude: ["src/repo/**", "src/http"] }],
    ]);
    const bare = oracleStrictPackages(scratchProject({ "package.json": "{}" }));
    expect(Result.isSuccess(bare) ? bare.success.size : -1).toBe(0);
  });

  test("refuses to run on a config that fails to load, instead of running without its strict rules", async () => {
    const root = strictRepo({
      ...STRICT_CONFIG,
      packs: [{ pack: "core" }, { pack: "oracle", strict: [{ exclude: ["src/repo"] }] }],
    });
    const resolved = oracleStrictPackages(root);
    expect(Result.isFailure(resolved) ? resolved.failure : "").toContain(
      'give it "kind" or "packages"',
    );
    const captured: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand([], root, io(captured))).toBe(2);
    expect(captured.stderr.join("")).toContain("starship oracle: starship.config.ts is invalid");
  });

  test("fails a package a strict rule selects on a function no oracle owns", async () => {
    const root = strictRepo(STRICT_CONFIG, {
      "packages/orders/src/adult.ts": SENIOR_ADULT,
      "packages/orders/src/adult.oracle.test.ts": GOOD_ORACLE,
    });
    linkModules(root);
    const captured: Captured = { stdout: [], stderr: [] };
    const code = await runOracleCommand(
      ["packages/orders", "--allow-gaps", "--json", "--contexts", "1"],
      root,
      io(captured),
    );
    expect(code).toBe(1);
    expect(JSON.parse(captured.stdout.join(""))).toMatchObject({
      exitCode: 1,
      packages: [
        {
          name: "@example/orders",
          status: "failed",
          strictOwnership: true,
          strictExclude: ["src/repo/**", "src/http"],
          unownedFunctions: ["src/adult.ts#isSenior"],
        },
      ],
    });
  }, 45_000);
});
