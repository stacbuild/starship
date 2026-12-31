import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Array, Option, Order, Record, Result, Schema, String } from "effect";
import { LINT_FLAGS } from "../lint/index.ts";
import type { StarshipConfigInput } from "../core/index.ts";
import { createOracleJsPlugin, oracleRules } from "../oracle/lint.ts";
import type { OracleIo } from "../oracle/runner.ts";
import { shareEngine, testEnv } from "../oracle/runner.testkit.ts";
import {
  checkSetup,
  oracleStrictPackages,
  runCheck,
  runCheckCommand,
  runOracleCommand,
} from "./index.ts";
import { ownershipWaiversOf } from "./strict-ownership.ts";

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
  for (const [name, content] of Record.toEntries(files)) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
}

function textField(entries: ReadonlyArray<readonly [string, unknown]>, field: string): string {
  const value = Option.getOrUndefined(Array.findFirst(entries, ([key]) => key === field))?.[1];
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
  const parsed: unknown = Result.getOrThrow(
    Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(proc.stdout.toString()),
  );
  if (typeof parsed !== "object" || parsed === null) {
    return [];
  }
  const diagnostics: unknown = Option.getOrUndefined(
    Array.findFirst(Record.toEntries(parsed), ([key]) => key === "diagnostics"),
  )?.[1];
  if (!Array.isArray(diagnostics)) {
    return [];
  }
  const items: ReadonlyArray<unknown> = diagnostics;
  return Array.flatMap(items, (item) => {
    if (typeof item !== "object" || item === null) {
      return [];
    }
    const entries = Record.toEntries(item);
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
  return Array.flatMap(diagnostics, (diagnostic) =>
    diagnostic.filename === filename ? [`${diagnostic.code}: ${diagnostic.message}`] : [],
  );
}

function oracleCodes(
  diagnostics: ReadonlyArray<Diagnostic>,
  filename: string,
): ReadonlySet<string> {
  const matching = Array.filter(diagnostics, (diagnostic) => diagnostic.filename === filename);
  return new Set(
    Array.flatMap(matching, (diagnostic) =>
      String.startsWith("oracle(")(diagnostic.code) ? [diagnostic.code] : [],
    ),
  );
}

const lines = (...parts: ReadonlyArray<string>): string => `${Array.join(parts, "\n")}\n`;

function oxlintConfig(root: string): string {
  return lines(
    `import { createStarshipOxlintConfig } from ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(CONFIG_MODULE))};`,
    "export default createStarshipOxlintConfig({",
    `  jsPlugins: [${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(createOracleJsPlugin()))}],`,
    `  rules: ${Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(
        oracleRules({
          requireOracleTests: {
            root,
            workspaces: [
              { name: "@example/orders", dir: "packages/orders", kind: "domain" },
              {
                name: "@example/web",
                dir: "packages/web",
                kind: "ui",
                uiServerPaths: ["src/server"],
              },
              { name: "@example/db", dir: "packages/db", kind: "platform" },
              { name: "@example/tools", dir: "packages/tools", kind: "tooling" },
              { name: "@example/e2e", dir: "packages/e2e", kind: "tooling" },
            ],
            e2e: ["@example/e2e"],
          },
        }),
      ),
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
  '  law: { statement: "An age of 18 or more is adult.", authority: "Fixture.", limits: "None." },',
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

const TESTKIT_HELPER = lines(
  'import { expect } from "bun:test";',
  "export function expectEven(value: number): void {",
  "  expect(value % 2).toBe(0);",
  "}",
);

describe("starship lint with @stacbuild/starship/oracle", () => {
  test("runs every oracle rule through bun lint, places each test kind by workspace kind, and leaves well-formed oracle files, probes, testkits, and placed tests free of every diagnostic", () => {
    const root = scratchProject({
      "tsconfig.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          compilerOptions: {
            target: "es2024",
            lib: ["es2024", "dom"],
            module: "preserve",
            strict: true,
            types: ["bun"],
          },
        }),
      ),
      "sunsets.yaml": "[]\n",
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "root",
          private: true,
          workspaces: ["packages/*"],
        }),
      ),
      "packages/orders/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@example/orders",
        }),
      ),
      "packages/orders/src/orders.oracle.test.ts": BAD_ORACLE,
      "packages/orders/src/adult.oracle.test.ts": GOOD_ORACLE,
      "packages/orders/src/queue.ts": BAD_PROBE,
      "packages/orders/src/adult.ts": GOOD_PROBE,
      "packages/orders/src/orders.test.ts": PLAIN_TEST,
      "packages/orders/src/orders.smoke.test.ts": PLAIN_TEST,
      "packages/orders/src/orders.oracle.smoke.test.ts": PLAIN_TEST,
      "packages/orders/src/orders.contract.test.ts": PLAIN_TEST,
      "packages/orders/src/orders.e2e.test.ts": PLAIN_TEST,
      "packages/orders/src/repo/orders.contract.test.ts": PLAIN_TEST,
      "packages/orders/src/http/client.contract.test.ts": PLAIN_TEST,
      "packages/orders/src/register.testkit.ts": PLAIN_TEST,
      "packages/orders/src/even.testkit.ts": TESTKIT_HELPER,
      "packages/orders/src/sneaky.ts": HIDDEN_TEST,
      "packages/orders/src/spy.ts": TYPE_HELPER,
      "packages/web/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@example/web" }),
      ),
      "packages/web/src/web.spec.ts": PLAIN_TEST,
      "packages/web/src/page.contract.test.ts": PLAIN_TEST,
      "packages/web/src/server/api.contract.test.ts": PLAIN_TEST,
      "packages/web/src/sneaky.ts": HIDDEN_TEST,
      "packages/db/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@example/db" }),
      ),
      "packages/db/src/db.contract.test.ts": PLAIN_TEST,
      "packages/tools/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@example/tools",
        }),
      ),
      "packages/tools/src/tools.test.ts": PLAIN_TEST,
      "packages/tools/src/tools.contract.test.ts": PLAIN_TEST,
      "packages/tools/src/sneaky.ts": HIDDEN_TEST,
      "packages/e2e/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@example/e2e" }),
      ),
      "packages/e2e/src/checkout.e2e.test.ts": PLAIN_TEST,
      "packages/e2e/src/checkout.contract.test.ts": PLAIN_TEST,
      "packages/e2e/src/session.testkit.ts": TESTKIT_HELPER,
    });
    linkModules(root);
    writeFileSync(join(root, "oxlint.config.ts"), oxlintConfig(root));

    const diagnostics = lintJson(root);
    expect(
      Array.sort(
        [...oracleCodes(diagnostics, "packages/orders/src/orders.oracle.test.ts")],
        Order.String,
      ),
    ).toEqual([
      "oracle(law-readability)",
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
      "packages/orders/src/orders.contract.test.ts",
      "packages/orders/src/orders.e2e.test.ts",
      "packages/orders/src/register.testkit.ts",
      "packages/orders/src/sneaky.ts",
      "packages/web/src/web.spec.ts",
      "packages/web/src/page.contract.test.ts",
      "packages/web/src/sneaky.ts",
      "packages/tools/src/tools.test.ts",
      "packages/e2e/src/checkout.contract.test.ts",
    ]) {
      expect([...oracleCodes(diagnostics, failing)], failing).toEqual([
        "oracle(require-oracle-tests)",
      ]);
    }
    for (const clean of [
      "packages/orders/src/repo/orders.contract.test.ts",
      "packages/orders/src/http/client.contract.test.ts",
      "packages/orders/src/even.testkit.ts",
      "packages/orders/src/spy.ts",
      "packages/web/src/server/api.contract.test.ts",
      "packages/db/src/db.contract.test.ts",
      "packages/tools/src/tools.contract.test.ts",
      "packages/tools/src/sneaky.ts",
      "packages/e2e/src/checkout.e2e.test.ts",
      "packages/e2e/src/session.testkit.ts",
    ]) {
      expect([...oracleCodes(diagnostics, clean)], clean).toEqual([]);
    }
    for (const spotless of [
      "packages/orders/src/adult.oracle.test.ts",
      "packages/orders/src/adult.ts",
    ]) {
      expect(codesOf(diagnostics, spotless), spotless).toEqual([]);
    }
    const message = (filename: string): string =>
      Option.getOrUndefined(
        Array.findFirst(diagnostics, (diagnostic) => diagnostic.filename === filename),
      )?.message ?? "";
    expect(message("packages/orders/src/orders.contract.test.ts")).toContain(
      "outside src/repo, src/http",
    );
    expect(message("packages/orders/src/register.testkit.ts")).toContain(
      "registers a test in a testkit",
    );
    expect(message("packages/e2e/src/checkout.contract.test.ts")).toContain(
      "which holds *.e2e.test.* files only",
    );
  });
});

describe("starship lint with the oracle law rules", () => {
  test("no-fake-attribution and an 1100-character law-concise run by default, false turns each off, and maxStatementChars moves the cap", () => {
    const law = lines(
      'import { oracleProperty } from "@stacbuild/starship/oracle";',
      'const WHO = "Ada (GitHub ada)";',
      "const LAW = {",
      '  statement: ["A refund of any order pays once,", "and never over the paid amount."].join(" "),',
      "  authority: `Decision by ${WHO}, 2026-01-02`,",
      "};",
      'oracleProperty({ id: "refund", law: LAW });',
    );
    const configured = (options: Parameters<typeof oracleRules>[0]): string =>
      lines(
        `import { createStarshipOxlintConfig } from ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(CONFIG_MODULE))};`,
        "export default createStarshipOxlintConfig({",
        `  jsPlugins: [${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(createOracleJsPlugin()))}],`,
        `  rules: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(oracleRules(options)))},`,
        "});",
      );
    const files = {
      "tsconfig.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          compilerOptions: { target: "es2024", lib: ["es2024"], module: "preserve", strict: true },
        }),
      ),
      "src/refund.oracle.test.ts": law,
    };
    const off = scratchProject({
      ...files,
      "oxlint.config.ts": configured({ maxStatementChars: false, banFakeAttribution: false }),
    });
    linkModules(off);
    expect([...oracleCodes(lintJson(off), "src/refund.oracle.test.ts")]).toEqual([]);

    const byDefault = scratchProject({ ...files, "oxlint.config.ts": configured({}) });
    linkModules(byDefault);
    expect([...oracleCodes(lintJson(byDefault), "src/refund.oracle.test.ts")]).toEqual([
      "oracle(no-fake-attribution)",
    ]);

    const on = scratchProject({
      ...files,
      "oxlint.config.ts": configured({ maxStatementChars: 40 }),
    });
    linkModules(on);
    const diagnostics = Array.filter(
      lintJson(on),
      (diagnostic) => diagnostic.filename === "src/refund.oracle.test.ts",
    );
    expect(
      Array.sort([...oracleCodes(diagnostics, "src/refund.oracle.test.ts")], Order.String),
    ).toEqual(["oracle(law-concise)", "oracle(no-fake-attribution)"]);
    expect(
      Array.some(diagnostics, (diagnostic) =>
        String.includes("This law.statement has 64 characters, over the 40-character limit.")(
          diagnostic.message,
        ),
      ),
    ).toBe(true);
  });

  test("fails closed once per call when an oracle file imports law from a testkit", () => {
    const project = scratchProject({
      "tsconfig.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          compilerOptions: { target: "es2024", lib: ["es2024"], module: "preserve", strict: true },
        }),
      ),
      "oxlint.config.ts": lines(
        `import { createStarshipOxlintConfig } from ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(CONFIG_MODULE))};`,
        "export default createStarshipOxlintConfig({",
        `  jsPlugins: [${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(createOracleJsPlugin()))}],`,
        `  rules: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(oracleRules({ maxStatementChars: 40, banFakeAttribution: true })))},`,
        "});",
      ),
      "src/refund.testkit.ts": lines(
        "export const REFUND_LAW = {",
        '  statement: "A refund pays once.",',
        '  authority: "GLOSSARY.md",',
        "};",
      ),
      "src/refund.oracle.test.ts": lines(
        'import { oracleProperty } from "@stacbuild/starship/oracle";',
        'import { REFUND_LAW } from "./refund.testkit.ts";',
        'oracleProperty({ id: "refund", law: REFUND_LAW });',
      ),
    });
    linkModules(project);
    const diagnostics = Array.filter(
      lintJson(project),
      (diagnostic) => diagnostic.filename === "src/refund.oracle.test.ts",
    );
    expect(Array.map(diagnostics, (diagnostic) => diagnostic.code)).toEqual([
      "oracle(law-readability)",
    ]);
    expect(diagnostics[0]?.message).toContain(
      'oracleProperty "refund" has no statically resolvable `law`.',
    );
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
    const dir = String.trim(Array.join(docs.stdout, ""));
    expect(existsSync(join(dir, "glossary.md"))).toBe(true);
    expect(existsSync(join(dir, "oracle-checklist.md"))).toBe(true);
  });

  test("prints its usage for --help and rejects unknown options", async () => {
    const help: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand(["--help"], tmpdir(), io(help))).toBe(0);
    expect(Array.join(help.stdout, "")).toContain("Usage: starship oracle");

    const bad: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand(["--waive-gaps"], tmpdir(), io(bad))).toBe(1);
    expect(Array.join(bad.stderr, "")).toContain("Unknown option: --waive-gaps");
  });

  test("exits 0 with a clear message, and in JSON, when the package has no oracle files", async () => {
    const root = scratchProject({
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@example/plain",
          private: true,
        }),
      ),
      "src/plain.test.ts": PLAIN_TEST,
    });
    const text: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand([], root, io(text))).toBe(0);
    expect(Array.join(text.stdout, "")).toContain("no *.oracle.test.ts files");

    const json: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand(["--json"], root, io(json))).toBe(0);
    expect(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(Array.join(json.stdout, "")).pipe(
        Result.getOrThrow,
      ),
    ).toMatchObject({
      exitCode: 0,
      packages: [{ name: "@example/plain", status: "skipped" }],
    });
  });
});

const STRICT_CONFIG: StarshipConfigInput = {
  workspaces: {
    packages: {
      "@example/orders": { kind: "domain" },
      "@example/stripe": { kind: "vendor" },
      "@example/model": { kind: "shared" },
      "@example/http": { kind: "platform" },
      "@example/db": { kind: "platform" },
      "@example/web": { kind: "service" },
      "@example/tools": { kind: "tooling" },
    },
  },
  packs: [
    { pack: "core" },
    { pack: "database", package: "@example/db" },
    {
      pack: "ioWalls",
      httpPackages: ["@example/http"],
      adapters: { maxBranches: 2, maxFileBranches: 3 },
    },
    { pack: "oracle", strict: [{ packages: ["@example/http"], exclude: ["src/client.ts"] }] },
    { pack: "sunsets" },
  ],
};

const STRICT_WORKSPACES = ["orders", "stripe", "model", "http", "db", "web", "tools"];

function strictRepo(
  config: StarshipConfigInput,
  files: Readonly<Record<string, string>> = {},
): string {
  return scratchProject({
    ...files,
    "package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
      }),
    ),
    ...Record.fromEntries(
      Array.map(STRICT_WORKSPACES, (name) => [
        `packages/${name}/package.json`,
        Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: `@example/${name}`,
          }),
        ),
      ]),
    ),
    "starship.config.ts": `export default ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))(config))};\n`,
  });
}

const DB_ADAPTER = lines(
  'import { sql } from "@example/db";',
  "export const listOrders = () => sql`select * from orders`;",
);

const FAT_ADAPTER = lines(
  'import { sql } from "@example/db";',
  "export function pick(a: number): unknown {",
  "  if (a === 0) return sql`select 0`;",
  "  if (a === 1) return sql`select 1`;",
  "  if (a === 2) return sql`select 2`;",
  "  return undefined;",
  "}",
);

const HTTP_ADAPTER = lines(
  'import { HttpClient } from "@example/http";',
  "export const charge = HttpClient.post;",
);

const TYPE_ONLY_HTTP = lines(
  'import type { HttpClient } from "@example/http";',
  "export type Client = HttpClient;",
);

const STOWAWAY = lines("export const double = (value: number): number => value * 2;");

const OWNERSHIP_SUNSET = lines(
  "- id: stripe-and-model-oracles",
  "  paths: [packages/stripe, packages/model]",
  "  reason: The vendor and shared packages have no oracles yet.",
  "  trigger: { kind: state, check: Oracles own both packages }",
  '  expires: "2099-01-01"',
  "  remove: Write the oracles.",
  "  owner: alice",
  "  waiveOwnership:",
  "    - { path: packages/stripe/src/legacy/** }",
  "    - { path: packages/model }",
);

const SENIOR_ADULT = lines(
  "export function isAdult(age: number): boolean {",
  "  return age >= 18;",
  "}",
  "export function isSenior(age: number): boolean {",
  "  return age >= 65;",
  "}",
);

const waivingOwnership = (...paths: ReadonlyArray<string>): string =>
  lines(
    "- id: late-oracles",
    "  paths: [packages/db, packages/tools]",
    "  reason: These packages have no oracles for their other code yet.",
    "  trigger: { kind: state, check: Oracles own both packages }",
    '  expires: "2099-01-01"',
    "  remove: Write the oracles.",
    "  owner: alice",
    "  waiveOwnership:",
    ...Array.map(paths, (path) => `    - { path: ${path} }`),
  );

const unstrict = (root: string) =>
  Array.map(checkSetup(root, { checkSkills: false }).findings, ({ rule, detail }) => [
    rule,
    detail,
  ]);

function strictEntries(root: string): ReadonlyArray<readonly [string, unknown]> {
  const resolved = oracleStrictPackages(root);
  return Result.isSuccess(resolved)
    ? Array.sort(
        [...resolved.success],
        Order.make<readonly [string, unknown]>(([a], [b]) => String.localeCompare(b)(a)),
      )
    : [["failure", Result.isFailure(resolved) ? resolved.failure : ""]];
}

const checkFast = async (root: string) => {
  linkModules(root);
  const captured: Captured = { stdout: [], stderr: [] };
  const calls: Array<string> = [];
  const passes = (step: string) => async () => {
    calls.push(step);
    return 0;
  };
  await runCheckCommand(["--fast"], root, {
    io: io(captured),
    checkSkills: false,
    runTypecheckStep: passes("typecheck"),
    runFormatStep: passes("format"),
    runLintStep: passes("lint"),
    runOracleStep: passes("oracle"),
  });
  expect(calls).toEqual(["typecheck", "format", "lint"]);
  const text = Array.join(captured.stdout, "");
  return String.slice(
    Option.getOrElse(String.indexOf("$ starship oracle --ownership-only")(text), () => -1),
  )(text);
};

describe("strict ownership from starship.config.ts", () => {
  test("owns shared, domain, and vendor packages by kind, opts platform packages in by strict rule, and leaves out only adapters that pass both the I/O and branch locks, plus active ownership waivers", () => {
    const root = strictRepo(STRICT_CONFIG, {
      "sunsets.yaml": OWNERSHIP_SUNSET,
      "packages/orders/src/orders.ts": STOWAWAY,
      "packages/orders/src/repo/orders.ts": DB_ADAPTER,
      "packages/orders/src/repo/stowaway.ts": STOWAWAY,
      "packages/orders/src/repo/fat.ts": FAT_ADAPTER,
      "packages/orders/src/repo/orders.contract.test.ts": PLAIN_TEST,
      "packages/orders/src/repo/seed.testkit.ts": DB_ADAPTER,
      "packages/orders/src/repo/types.d.ts": "export type Row = { id: string };\n",
      "packages/orders/src/http/stripe.ts": HTTP_ADAPTER,
      "packages/stripe/src/http/client.ts": HTTP_ADAPTER,
      "packages/stripe/src/http/types.ts": TYPE_ONLY_HTTP,
      "packages/stripe/src/legacy/charge.ts": STOWAWAY,
      "packages/model/src/money.ts": STOWAWAY,
      "packages/http/src/client.ts": STOWAWAY,
      "packages/web/src/repo/web.ts": DB_ADAPTER,
    });
    expect(strictEntries(root)).toEqual([
      ["@example/http", { exclude: ["src/client.ts"], isStrictKind: false }],
      ["@example/model", { exclude: ["**"], isStrictKind: true }],
      [
        "@example/orders",
        { exclude: ["src/http/stripe.ts", "src/repo/orders.ts"], isStrictKind: true },
      ],
      ["@example/stripe", { exclude: ["src/http/client.ts", "src/legacy/**"], isStrictKind: true }],
    ]);

    const noIoWalls = strictRepo(
      {
        ...STRICT_CONFIG,
        packs: Array.filter(STRICT_CONFIG.packs, (pack) => pack.pack !== "ioWalls"),
      },
      {
        "packages/orders/src/repo/fat.ts": FAT_ADAPTER,
        "packages/stripe/src/http/client.ts": HTTP_ADAPTER,
      },
    );
    expect(strictEntries(noIoWalls)).toEqual([
      ["@example/http", { exclude: ["src/client.ts"], isStrictKind: false }],
      ["@example/model", { exclude: [], isStrictKind: true }],
      ["@example/orders", { exclude: ["src/repo/fat.ts"], isStrictKind: true }],
      ["@example/stripe", { exclude: [], isStrictKind: true }],
    ]);

    expect(oracleStrictPackages(scratchProject({ "package.json": "{}" }))).toEqual(
      Result.succeed(new Map()),
    );
    const noOracle = strictRepo({ ...STRICT_CONFIG, packs: [{ pack: "core" }] });
    expect(strictEntries(noOracle)).toEqual([]);
  });

  test("leaves out a src/http/ adapter whose only I/O is another vendor workspace, as starship/adapter-io does", () => {
    const calls = lines(
      'import { charge } from "@example/stripe";',
      "export const pay = () => charge();",
    );
    const root = strictRepo(STRICT_CONFIG, {
      "packages/orders/src/http/pay.ts": calls,
      "packages/orders/src/http/pure.ts": STOWAWAY,
      "packages/orders/src/repo/pay.ts": calls,
      "packages/stripe/src/http/self.ts": calls,
    });
    expect(strictEntries(root)).toContainEqual([
      "@example/orders",
      { exclude: ["src/http/pay.ts"], isStrictKind: true },
    ]);
    expect(strictEntries(root)).toContainEqual([
      "@example/stripe",
      { exclude: [], isStrictKind: true },
    ]);
  });

  test("leaves out a repo adapter whose only database import is a workspace package that re-exports drizzle-orm, as starship/adapter-io does", () => {
    const root = strictRepo(
      {
        ...STRICT_CONFIG,
        packs: Array.filter(STRICT_CONFIG.packs, (pack) => pack.pack !== "database"),
      },
      {
        "packages/orders/src/repo/orders.ts": DB_ADAPTER,
        "packages/orders/src/repo/http.ts": HTTP_ADAPTER,
        "packages/db/src/index.ts": lines('export * from "drizzle-orm";'),
      },
    );
    expect(strictEntries(root)).toContainEqual([
      "@example/orders",
      { exclude: [], isStrictKind: true },
    ]);
    writeFileSync(
      join(root, "packages/db/package.json"),
      Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@example/db",
          dependencies: { "drizzle-orm": "1.0.0" },
        }),
      ),
    );
    expect(strictEntries(root)).toContainEqual([
      "@example/orders",
      { exclude: ["src/repo/orders.ts"], isStrictKind: true },
    ]);
  });

  test("maps each repository waiver path onto the workspace that owns it, for the root workspace and for nested ones", () => {
    const dirs = [".", "packages/kliva", "packages/kliva/tools"];
    const waivers = [
      "packages/kliva/src/**",
      "packages/kliva",
      "packages/kliva/src/rain.ts",
      "packages/kliva/tools/src/a.ts",
      "scripts/**",
      "packages",
      "packages/*/src/**",
    ];
    expect(ownershipWaiversOf(".", dirs, waivers)).toEqual([
      "scripts/**",
      "packages",
      "packages/*/src/**",
    ]);
    expect(ownershipWaiversOf("packages/kliva", dirs, waivers)).toEqual([
      "src/**",
      "**",
      "src/rain.ts",
      "**",
    ]);
    expect(ownershipWaiversOf("packages/kliva/tools", dirs, waivers)).toEqual([
      "**",
      "src/a.ts",
      "**",
    ]);
    expect(ownershipWaiversOf("packages/other", ["packages/other"], waivers)).toEqual(["**"]);
  });

  test("maps a waiver glob that spans workspaces onto the production files it matches in each strict workspace", () => {
    const dirs = [".", "packages/orders", "packages/orders/tools", "packages/stripe"];
    const owned = [
      "packages/orders/src/legacy.ts",
      "packages/orders/src/orders.ts",
      "packages/orders/src/repo/db.ts",
    ];
    expect(
      ownershipWaiversOf("packages/orders", dirs, ["packages/*/src/legacy.ts"], owned),
    ).toEqual(["src/legacy.ts"]);
    expect(ownershipWaiversOf("packages/orders", dirs, ["packages/*/src/**"], owned)).toEqual([
      "src/legacy.ts",
      "src/orders.ts",
      "src/repo/db.ts",
    ]);
    expect(ownershipWaiversOf("packages/orders", dirs, ["**/repo"], owned)).toEqual([
      "src/repo/db.ts",
    ]);
    expect(
      ownershipWaiversOf(
        "packages/orders/tools",
        dirs,
        ["packages/*/src/**"],
        ["packages/orders/tools/src/run.ts"],
      ),
    ).toEqual([]);

    const root = strictRepo(STRICT_CONFIG, {
      "sunsets.yaml": lines(
        "- id: legacy-oracles",
        "  paths: [packages]",
        "  reason: The legacy modules have no oracles yet.",
        "  trigger: { kind: state, check: Oracles own the legacy modules }",
        '  expires: "2099-01-01"',
        "  remove: Write the oracles.",
        "  owner: alice",
        "  waiveOwnership:",
        "    - { path: packages/*/src/legacy.ts }",
        "    - { path: packages/*/src/http/** }",
      ),
      "packages/orders/src/legacy.ts": STOWAWAY,
      "packages/orders/src/orders.ts": STOWAWAY,
      "packages/orders/src/http/parse.ts": STOWAWAY,
      "packages/orders/src/legacy.contract.test.ts": PLAIN_TEST,
      "packages/stripe/src/http/client.ts": HTTP_ADAPTER,
      "packages/model/src/legacy.ts": STOWAWAY,
    });
    expect(strictEntries(root)).toEqual([
      ["@example/http", { exclude: ["src/client.ts"], isStrictKind: false }],
      ["@example/model", { exclude: ["src/legacy.ts"], isStrictKind: true }],
      ["@example/orders", { exclude: ["src/legacy.ts", "src/http/parse.ts"], isStrictKind: true }],
      ["@example/stripe", { exclude: ["src/http/client.ts"], isStrictKind: true }],
    ]);
  });

  test("requires a strict rule, or a waiver over the whole package, for a platform or tooling package that holds oracle files", () => {
    const files = {
      "packages/http/src/client.oracle.test.ts": PLAIN_TEST,
      "packages/db/src/plan.ts": STOWAWAY,
      "packages/db/src/plan.oracle.test.ts": PLAIN_TEST,
      "packages/db/src/rows.oracle.test.tsx": PLAIN_TEST,
      "packages/tools/src/release.ts": STOWAWAY,
      "packages/tools/src/release.oracle.test.ts": PLAIN_TEST,
      "packages/model/src/money.oracle.test.ts": PLAIN_TEST,
    };
    const db = [
      "starship/unstrict-oracles",
      "@example/db (platform) holds 2 oracle file(s), such as packages/db/src/plan.oracle.test.ts, and no Starship.oracle({ strict }) rule selects it",
    ];
    const tools = [
      "starship/unstrict-oracles",
      "@example/tools (tooling) holds 1 oracle file(s), such as packages/tools/src/release.oracle.test.ts, and no Starship.oracle({ strict }) rule selects it",
    ];

    const bare = strictRepo(STRICT_CONFIG, files);
    expect(unstrict(bare)).toEqual([db, tools]);
    const checked = runCheck(bare, { steps: ["setup"], checkSkills: false });
    expect(checked.exitCode).toBe(1);
    expect(checked.stdout).toContain("✗ setup starship/unstrict-oracles: @example/db");

    const partly = waivingOwnership("packages/db/src/rows.ts", "packages/tools/src");
    expect(unstrict(strictRepo(STRICT_CONFIG, { ...files, "sunsets.yaml": partly }))).toEqual([db]);
    const whole = waivingOwnership("packages/db", "packages/*/src/release.ts");
    expect(unstrict(strictRepo(STRICT_CONFIG, { ...files, "sunsets.yaml": whole }))).toEqual([]);

    const byKind: StarshipConfigInput = {
      ...STRICT_CONFIG,
      packs: [{ pack: "core" }, { pack: "oracle", strict: [{ kind: ["platform", "tooling"] }] }],
    };
    expect(unstrict(strictRepo(byKind, files))).toEqual([]);
    const ungoverned = {
      ...STRICT_CONFIG,
      packs: [{ pack: "core" }],
    } satisfies StarshipConfigInput;
    expect(unstrict(strictRepo(ungoverned, files))).toEqual([]);
  });

  test("refuses to run on a config that fails to load or a sunsets ledger it cannot read, instead of running without their exclusions", async () => {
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
    expect(Array.join(captured.stderr, "")).toContain(
      "starship oracle: starship.config.ts is invalid",
    );

    const ledger = strictRepo(STRICT_CONFIG, { "sunsets.yaml": "- id: [\n" });
    expect(strictEntries(ledger)[0]?.[1]).toEqual(
      expect.stringMatching(/^sunsets\.yaml is invalid, so Starship cannot read its waivers: /),
    );
    const failed: Captured = { stdout: [], stderr: [] };
    expect(await runOracleCommand([], ledger, io(failed))).toBe(2);
    expect(Array.join(failed.stderr, "")).toContain("starship oracle: sunsets.yaml is invalid");
  });

  test("fails a domain package on a function no oracle owns, outside the adapters it leaves out", async () => {
    const root = strictRepo(STRICT_CONFIG, {
      "packages/orders/src/adult.ts": SENIOR_ADULT,
      "packages/orders/src/adult.oracle.test.ts": GOOD_ORACLE,
    });
    linkModules(root);
    await shareEngine(root, root);
    const captured: Captured = { stdout: [], stderr: [] };
    const code = await runOracleCommand(
      ["packages/orders", "--allow-gaps", "--json", "--contexts", "1"],
      root,
      io(captured),
      testEnv(root),
    );
    expect(code).toBe(1);
    expect(
      Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(
        Array.join(captured.stdout, ""),
      ).pipe(Result.getOrThrow),
    ).toMatchObject({
      exitCode: 1,
      packages: [
        {
          name: "@example/orders",
          status: "failed",
          strictOwnership: true,
          strictExclude: [],
          unownedFunctions: ["src/adult.ts#isSenior"],
        },
      ],
    });
  }, 45_000);

  test("fails starship check --fast on a function or file no oracle owns, without an engine or a test run, and passes once a waiver covers it", async () => {
    const files = {
      "packages/orders/src/adult.ts": SENIOR_ADULT,
      "packages/orders/src/adult.oracle.test.ts": GOOD_ORACLE,
      "packages/model/src/money.ts": STOWAWAY,
    };
    const failed = await checkFast(strictRepo(STRICT_CONFIG, files));
    expect(failed).toContain("✗ starship oracle @example/orders: failed");
    expect(failed).toContain("no oracle owns: src/adult.ts#isSenior.");
    expect(failed).toContain("so no oracle owns src/money.ts.");
    expect(failed).toContain("to the waiveOwnership of a temporary sunsets.yaml entry");

    const waived = await checkFast(
      strictRepo(STRICT_CONFIG, {
        ...files,
        "sunsets.yaml": waivingOwnership("packages/orders/src/adult.ts", "packages/model"),
      }),
    );
    expect(waived).toContain("✓ starship oracle @example/orders: passed");
    expect(waived).not.toContain("✗ starship oracle");
  });

  test("passes starship check --fast once a waiveOwnership path with literal brackets covers the file no oracle owns", async () => {
    const page = "packages/model/src/[userId]/money.ts";
    const ledger = lines(
      "- id: late-oracles",
      `  paths: ["${page}"]`,
      "  reason: The page has no oracles yet.",
      "  trigger: { kind: state, check: Oracles own the page }",
      '  expires: "2099-01-01"',
      "  remove: Write the oracles.",
      "  owner: alice",
      "  waiveOwnership:",
      `    - { path: "${page}" }`,
    );
    const files = { [page]: STOWAWAY };
    expect(await checkFast(strictRepo(STRICT_CONFIG, files))).toContain(
      "so no oracle owns src/[userId]/money.ts.",
    );
    const waived = await checkFast(strictRepo(STRICT_CONFIG, { ...files, "sunsets.yaml": ledger }));
    expect(waived).not.toContain("✗ starship oracle");
  });
});
