import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { StarshipConfigInput } from "../core/index.ts";
import { CORE_RULE_META, Starship } from "../core/index.ts";
import { Schema } from "effect";
import { createStarshipOxlintConfig, toOxlintConfig } from "./config.ts";
import {
  BUG_RULES,
  STYLE_RULES,
  TESTING_RULES,
  TYPE_AWARE_BUG_RULES,
  UNTYPED_BUG_RULES,
} from "./layers/upstream.ts";
import { LINT_RULE_META } from "./meta.ts";
import type { OxlintConfig } from "./oxlint-types.ts";
import { clearQuarantineCache, starshipPlugin } from "./plugin.ts";
import { isOffLevel, levelOf } from "./rule-entries.ts";
import { clearScopeCaches } from "./rules/scope.ts";
import { doctorArgsOf, LINT_FLAGS } from "./runner.ts";
import { TEST_FILES } from "./test-files.ts";

const CONFIG_MODULE = join(import.meta.dir, "config.ts");
const CORE_MODULE = join(import.meta.dir, "../core/index.ts");
const dirs: Array<string> = [];

type DiagnosticSummary = {
  readonly code: string;
  readonly filename: string;
  readonly message: string;
};

function scratchProject(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-lint-plugin-"));
  dirs.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
}

function isUnknownArray(value: unknown): value is ReadonlyArray<unknown> {
  return Array.isArray(value);
}

function lintJson(dir: string, target = "."): Array<DiagnosticSummary> {
  const proc = Bun.spawnSync(
    [process.execPath, "lint", ...LINT_FLAGS, "--format=json", "--all", target],
    {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const parsed: unknown = JSON.parse(proc.stdout.toString());
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return [];
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (key === "diagnostics" && isUnknownArray(value)) {
      const results: Array<DiagnosticSummary> = [];
      for (const item of value) {
        if (typeof item === "object" && item !== null && !Array.isArray(item)) {
          let code = "";
          let filename = "";
          let message = "";
          for (const [field, val] of Object.entries(item)) {
            if (field === "code" && typeof val === "string") {
              code = val;
            } else if (field === "filename" && typeof val === "string") {
              filename = val;
            } else if (field === "message" && typeof val === "string") {
              message = val;
            }
          }
          results.push({ code, filename, message });
        }
      }
      return results;
    }
  }
  return [];
}

function ruleHits(diags: ReadonlyArray<DiagnosticSummary>, code: string): Map<string, number> {
  const hits = new Map<string, number>();
  for (const diag of diags) {
    if (diag.code === code) {
      hits.set(diag.filename, (hits.get(diag.filename) ?? 0) + 1);
    }
  }
  return hits;
}

type JsonValue =
  | string
  | number
  | boolean
  | null
  | ReadonlyArray<JsonValue>
  | { readonly [key: string]: JsonValue };

type BaseSourceOptions = {
  readonly noProseComments?: boolean;
  readonly overrides?: JsonValue;
};

function baseConfigSource(options: BaseSourceOptions = {}): string {
  return [
    `import { createStarshipOxlintConfig } from ${JSON.stringify(CONFIG_MODULE)};`,
    `export default createStarshipOxlintConfig(${JSON.stringify({
      noProseComments: options.noProseComments === true,
      overrides: options.overrides,
    })});`,
    "",
  ].join("\n");
}

function starshipConfigSource(
  config: StarshipConfigInput,
  options: { readonly [key: string]: JsonValue } = {},
): string {
  return [
    `import { Starship } from ${JSON.stringify(CORE_MODULE)};`,
    `import { toOxlintConfig } from ${JSON.stringify(CONFIG_MODULE)};`,
    `const config = Starship.define(${JSON.stringify(config)});`,
    `export default toOxlintConfig(config, { root: import.meta.dir, ...${JSON.stringify(options)} });`,
    "",
  ].join("\n");
}

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: "es2024",
    lib: ["es2024", "dom"],
    module: "preserve",
    strict: true,
  },
});

type Packages = StarshipConfigInput["workspaces"]["packages"];

const CORE_ONLY = (packages: Packages): StarshipConfigInput => ({
  workspaces: { packages },
  packs: [{ pack: "core" }],
});

const ROOT = (...workspaces: ReadonlyArray<string>): string =>
  JSON.stringify({ name: "root", private: true, workspaces });

const pkg = (name: string, extra = {}): string => JSON.stringify({ name, ...extra });

const sourceLines = (count: number): string =>
  Array.from({ length: count }, (_, index) => `export const v${index} = ${index};\n\n`).join("");

afterEach(() => {
  clearScopeCaches();
  clearQuarantineCache();
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("starship lint plugin rules", () => {
  test("enforces test integrity: no module mocks, no source reads, no inline disables, and native bun:test checks", () => {
    const dir = scratchProject({
      "oxlint.config.ts": baseConfigSource(),
      "tsconfig.json": TSCONFIG,
      "bad.test.ts": [
        'import { expect, mock, test } from "bun:test";',
        'import { readFileSync } from "node:fs";',
        "// eslint-disable-next-line no-console",
        'mock.module("./dep.ts", () => ({}));',
        'test("reads source", () => {',
        '  const src = readFileSync("src/app.ts", "utf8");',
        "  expect(src).toBeDefined();",
        "});",
        'test.skip("skipped", () => {',
        "  expect(1).toBe(1);",
        "});",
        'test.only("focused", () => {',
        "  expect(1).toBe(1);",
        "});",
        'test("missing assertion", () => {',
        "  const value = 1;",
        "  void value;",
        "});",
        "",
      ].join("\n"),
    });

    const codes = new Set(lintJson(dir, "bad.test.ts").map((diag) => diag.code));
    expect(codes.has("starship(no-module-mock)")).toBe(true);
    expect(codes.has("starship(no-source-reads-in-tests)")).toBe(true);
    expect(codes.has("starship(no-inline-lint-disable-in-tests)")).toBe(true);
    expect(codes.has("bun:test(no-disabled-tests)")).toBe(true);
    expect(codes.has("bun:test(no-focused-tests)")).toBe(true);
    expect(codes.has("bun:test(expect-expect)")).toBe(true);
  });

  test("a test file cannot switch off the inline-disable ban and another rule in one comment", () => {
    const dir = scratchProject({
      "oxlint.config.ts": baseConfigSource(),
      "tsconfig.json": TSCONFIG,
      "quiet.test.ts": [
        "/* oxlint-disable starship/no-inline-lint-disable-in-tests, no-console */",
        'console.log("still reported");',
        "",
      ].join("\n"),
    });

    const codes = new Set(lintJson(dir, "quiet.test.ts").map((diag) => diag.code));
    expect(codes.has("starship(no-inline-lint-disable-in-tests)")).toBe(true);
    expect(codes.has("eslint(no-console)")).toBe(true);
  });

  test("requires an assertion in it.effect, it.scoped, and it.live tests", () => {
    const dir = scratchProject({
      "oxlint.config.ts": baseConfigSource(),
      "tsconfig.json": TSCONFIG,
      "effects.test.ts": [
        'import { expect } from "bun:test";',
        "declare const it: {",
        "  effect(name: string, body: () => void): void;",
        "  scoped(name: string, body: () => void): void;",
        "  live(name: string, body: () => void): void;",
        "};",
        'it.effect("asserts nothing", () => undefined);',
        'it.scoped("asserts nothing either", () => undefined);',
        'it.live("asserts nothing live", () => undefined);',
        'it.effect("asserts", () => {',
        "  expect(1).toBe(1);",
        "});",
        "",
      ].join("\n"),
    });

    const missing = lintJson(dir, "effects.test.ts").filter(
      (diag) => diag.code === "bun:test(expect-expect)",
    );
    expect(missing).toHaveLength(3);
  });

  test("refuses every spelling of a real timer that dodges a plain identifier, and allows type queries", () => {
    const dir = scratchProject({
      "oxlint.config.ts": baseConfigSource(),
      "tsconfig.json": TSCONFIG,
      "computed.test.ts": 'export const later = globalThis["setTimeout"];\n',
      "renamed.test.ts": "const { setTimeout: later } = globalThis;\nexport { later };\n",
      "sleep.test.ts": "const { sleep } = Bun;\nexport { sleep };\n",
      "aliased.test.ts": "const later = setTimeout;\nexport { later };\n",
      "required.test.ts": 'export const timers = require("node:timers");\n',
      "dynamic.test.ts": 'export const timers = import("node:timers/promises");\n',
      "types.test.ts": [
        "export type Timer = ReturnType<typeof setTimeout>;",
        "export const settings = { setTimeout: 1 };",
        "",
      ].join("\n"),
    });

    const hits = ruleHits(lintJson(dir), "starship(no-real-timers-in-tests)");
    for (const file of [
      "computed.test.ts",
      "renamed.test.ts",
      "sleep.test.ts",
      "aliased.test.ts",
      "required.test.ts",
      "dynamic.test.ts",
    ]) {
      expect(hits.has(file), `expected a real-timer violation in ${file}`).toBe(true);
    }
    expect(hits.has("types.test.ts")).toBe(false);
  });

  test("supports opt-in no-prose-comments with directive allowlist and shebangs", () => {
    const dir = scratchProject({
      "oxlint.config.ts": baseConfigSource({ noProseComments: true }),
      "tsconfig.json": TSCONFIG,
      "sample.ts": [
        "#!/usr/bin/env bun",
        '/// <reference types="bun" />',
        "// This is a prose comment.",
        'export const label = "alpha";',
        "",
      ].join("\n"),
    });

    const diags = lintJson(dir, "sample.ts");
    expect(diags.filter((diag) => diag.code === "starship(no-prose-comments)")).toHaveLength(1);
  });

  test("blocks every import spelling of quarantined sunset paths, including package exports and directories", () => {
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource(CORE_ONLY({}), {
        quarantinePaths: ["src/legacy.ts", "packages/legacy/src/shim.ts", "src/retired"],
      }),
      "tsconfig.json": TSCONFIG,
      "package.json": ROOT("packages/*"),
      "packages/legacy/package.json": pkg("@example/legacy", {
        exports: { ".": "./src/index.ts", "./shim": "./src/shim.ts" },
      }),
      "packages/legacy/src/index.ts": "export const current = 1;\n",
      "packages/legacy/src/shim.ts": "export const shim = 1;\n",
      "src/legacy.ts": "export const legacy = 1;\n",
      "src/retired/index.ts": "export const retired = 1;\n",
      "src/retired/deep.ts": "export const deep = 1;\n",
      "src/retired/sibling.ts": 'export { deep } from "./deep.ts";\n',
      "src/static.ts": 'import { legacy } from "./legacy.ts";\nexport const value = legacy;\n',
      "src/package.ts": 'export { shim } from "@example/legacy/shim";\n',
      "src/dynamic.ts": 'export const load = () => import("./legacy.ts");\n',
      "src/required.ts": 'export const legacy = require("./legacy");\n',
      "src/directory.ts": 'export * from "./retired";\n',
      "src/nested.ts": 'export { deep } from "./retired/deep.ts";\n',
      "src/clean.ts": 'export { current } from "@example/legacy";\n',
    });

    const hits = ruleHits(lintJson(dir), "starship(no-quarantined-imports)");
    for (const file of [
      "src/static.ts",
      "src/package.ts",
      "src/dynamic.ts",
      "src/required.ts",
      "src/directory.ts",
      "src/nested.ts",
    ]) {
      expect(hits.has(file), `expected a quarantine violation in ${file}`).toBe(true);
    }
    expect(hits.has("src/clean.ts")).toBe(false);
    expect(hits.has("src/retired/sibling.ts")).toBe(false);
  });

  test("every rule the plugin defines has metadata in exactly one of the lint and core registries, and every message names its fix and its explain command", () => {
    const ids = Object.keys(starshipPlugin.rules)
      .map((name) => `starship/${name}`)
      .toSorted((a, b) => a.localeCompare(b));
    const coreIds = new Set(Object.keys(CORE_RULE_META));
    expect(Object.keys(LINT_RULE_META).toSorted((a, b) => a.localeCompare(b))).toEqual(
      ids.filter((id) => !coreIds.has(id)),
    );
    expect(ids.filter((id) => coreIds.has(id))).toEqual([
      "starship/allowed-paths",
      "starship/import-zone",
    ]);
    for (const [id, meta] of Object.entries(LINT_RULE_META)) {
      expect(meta.id).toBe(id);
    }
    const dir = scratchProject({
      "oxlint.config.ts": baseConfigSource(),
      "tsconfig.json": TSCONFIG,
      "mock.test.ts": 'import { mock } from "bun:test";\nmock.module("./a.ts", () => ({}));\n',
    });
    const [diag] = lintJson(dir, "mock.test.ts").filter(
      (item) => item.code === "starship(no-module-mock)",
    );
    expect(diag?.message).toContain("Tests must not call `mock.module`.");
    expect(diag?.message).toContain("[care] Provide a fake Layer");
    expect(diag?.message).toContain("(run `starship explain starship/no-module-mock`)");
  });

  test("boundary-imports applies the kind matrix, shared browser safety, db slices, the runtime subpath, ORM bans, and raw fetch in domains", () => {
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource({
        workspaces: {
          packages: {
            "@example/model": { kind: "shared" },
            "@example/db": { kind: "platform" },
            "@example/billing": { kind: "domain", db: "billing" },
            "@example/orders": { kind: "domain", db: "orders" },
            "@example/stripe": { kind: "vendor" },
            "@example/api": { kind: "app" },
          },
        },
        packs: [
          { pack: "core" },
          { pack: "database", package: "@example/db", banOrmInApps: ["orm"] },
        ],
      }),
      "tsconfig.json": TSCONFIG,
      "package.json": ROOT("packages/*", "apps/*"),
      "packages/model/package.json": pkg("@example/model"),
      "packages/model/index.ts": 'export { readFileSync } from "node:fs";\n',
      "packages/model/model.test.ts": 'export { readFileSync } from "node:fs";\n',
      "packages/model/db.ts": 'export { db } from "@example/db";\n',
      "packages/db/package.json": pkg("@example/db", {
        exports: { ".": "./index.ts", "./runtime": "./runtime.ts", "./schema/*": "./schema/*.ts" },
      }),
      "packages/db/index.ts": "export const db = 1;\n",
      "packages/billing/package.json": pkg("@example/billing"),
      "packages/billing/index.ts": "export const billing = 1;\n",
      "packages/orders/package.json": pkg("@example/orders"),
      "packages/orders/domain.ts": 'export { billing } from "@example/billing";\n',
      "packages/orders/vendor.ts": 'export { stripe } from "@example/stripe";\n',
      "packages/orders/slice.ts": 'export { other } from "@example/db/schema/billing";\n',
      "packages/orders/own.ts": 'export { orders } from "@example/db/schema/orders";\n',
      "packages/orders/runtime.ts": 'export { pool } from "@example/db/runtime";\n',
      "packages/orders/orders.test.ts": 'export { pool } from "@example/db/runtime";\n',
      "packages/orders/fetch.ts": 'export const run = () => fetch("https://example.com");\n',
      "packages/stripe/package.json": pkg("@example/stripe"),
      "packages/stripe/index.ts": "export const stripe = 1;\n",
      "apps/api/package.json": pkg("@example/api"),
      "apps/api/orm.ts": 'export { table } from "orm/pg";\n',
      "apps/api/api.test.ts": 'export { table } from "orm";\n',
      "apps/api/runtime.ts": 'export { pool } from "@example/db/runtime";\n',
      "apps/api/react.ts": 'export { useState } from "react";\n',
    });

    const diags = lintJson(dir).filter((diag) => diag.code === "starship(boundary-imports)");
    const explained = (file: string): string | undefined =>
      diags.find((diag) => diag.filename === file)?.message.match(/starship explain (\S+)`/)?.[1];
    expect(explained("packages/model/index.ts")).toBe("starship/shared-browser-safe");
    expect(explained("packages/model/db.ts")).toBe("starship/kind-matrix");
    expect(explained("packages/orders/domain.ts")).toBe("starship/domain-vendor-isolation");
    expect(explained("packages/orders/vendor.ts")).toBe("starship/domain-vendor-isolation");
    expect(explained("packages/orders/slice.ts")).toBe("starship/db-slice-isolation");
    expect(explained("packages/orders/runtime.ts")).toBe("starship/db-runtime-subpath");
    expect(explained("packages/orders/fetch.ts")).toBe("starship/domain-no-fetch");
    expect(explained("apps/api/orm.ts")).toBe("starship/db-no-orm-in-apps");
    const hits = ruleHits(diags, "starship(boundary-imports)");
    for (const file of [
      "packages/model/model.test.ts",
      "packages/orders/own.ts",
      "packages/orders/orders.test.ts",
      "apps/api/api.test.ts",
      "apps/api/runtime.ts",
      "apps/api/react.ts",
    ]) {
      expect(hits.has(file), `expected no boundary violation in ${file}`).toBe(false);
    }
    expect(diags.find((diag) => diag.filename === "packages/orders/domain.ts")?.message).toContain(
      "@example/orders (domain) must not use @example/billing (domain)",
    );
  });

  test("resolves relative, dynamic, and required imports to their workspace, lets tests use tooling, and keeps UI browser files on shared packages", () => {
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource({
        workspaces: {
          packages: {
            "@example/billing": { kind: "domain" },
            "@example/orders": { kind: "domain" },
            "@example/harness": { kind: "tooling" },
            "@example/model": { kind: "shared" },
            "@example/db": { kind: "platform" },
            "@example/observability": { kind: "platform" },
            "@example/web": {
              kind: "app",
              ui: {
                serverPaths: ["src/server", "./src/edge.ts"],
                allowServer: ["@example/observability"],
              },
            },
          },
        },
        packs: [{ pack: "core" }],
      }),
      "tsconfig.json": TSCONFIG,
      "package.json": ROOT("packages/*", "apps/*"),
      "packages/billing/package.json": pkg("@example/billing"),
      "packages/billing/src/index.ts": "export const billing = 1;\n",
      "packages/harness/package.json": pkg("@example/harness"),
      "packages/harness/index.ts": "export const harness = 1;\n",
      "packages/model/package.json": pkg("@example/model"),
      "packages/model/index.ts": "export const model = 1;\n",
      "packages/db/package.json": pkg("@example/db"),
      "packages/db/index.ts": "export const db = 1;\n",
      "packages/observability/package.json": pkg("@example/observability"),
      "packages/observability/index.ts": "export const report = 1;\n",
      "packages/orders/package.json": pkg("@example/orders"),
      "packages/orders/src/reexport.ts": 'export { billing } from "../../billing/src/index.ts";\n',
      "packages/orders/src/dynamic.ts": 'export const load = () => import("@example/billing");\n',
      "packages/orders/src/required.ts": 'export const billing = require("@example/billing");\n',
      "packages/orders/src/prod.ts": 'export { harness } from "@example/harness";\n',
      "packages/orders/src/orders.test.ts": 'export { harness } from "@example/harness";\n',
      "packages/orders/src/nested/package.json": JSON.stringify({ type: "module" }),
      "packages/orders/src/nested/inner.ts": 'export { billing } from "@example/billing";\n',
      "packages/orders/src/own.ts": 'export { model } from "@example/model";\n',
      "packages/orders/src/sibling.ts": 'export { model } from "../../model/index.ts";\n',
      "apps/web/package.json": pkg("@example/web"),
      "apps/web/src/browser.ts": 'export { db } from "@example/db";\n',
      "apps/web/src/lazy.ts": 'export const load = () => import("@example/db");\n',
      "apps/web/src/client.ts": 'export { report } from "@example/observability";\n',
      "apps/web/src/domain.ts": 'export { billing } from "@example/billing";\n',
      "apps/web/src/server/report.ts": 'export { report } from "@example/observability";\n',
      "apps/web/src/server/db.ts": 'export { db } from "@example/db";\n',
      "apps/web/src/edge.ts": 'export { report } from "@example/observability";\n',
      "apps/web/src/model.ts": 'export { model } from "@example/model";\n',
      "apps/web/src/web.test.ts": 'export { harness } from "@example/harness";\n',
    });

    const diags = lintJson(dir);
    const hits = ruleHits(diags, "starship(boundary-imports)");
    for (const file of [
      "packages/orders/src/reexport.ts",
      "packages/orders/src/dynamic.ts",
      "packages/orders/src/required.ts",
      "packages/orders/src/prod.ts",
      "packages/orders/src/nested/inner.ts",
      "packages/orders/src/sibling.ts",
      "apps/web/src/browser.ts",
      "apps/web/src/lazy.ts",
      "apps/web/src/client.ts",
      "apps/web/src/domain.ts",
      "apps/web/src/server/db.ts",
    ]) {
      expect(hits.get(file), `expected one boundary violation in ${file}`).toBe(1);
    }
    for (const file of [
      "packages/orders/src/orders.test.ts",
      "packages/orders/src/own.ts",
      "apps/web/src/server/report.ts",
      "apps/web/src/edge.ts",
      "apps/web/src/model.ts",
      "apps/web/src/web.test.ts",
    ]) {
      expect(hits.has(file), `expected no boundary violation in ${file}`).toBe(false);
    }
    expect(
      diags.find((diag) => diag.filename === "packages/orders/src/sibling.ts")?.message,
    ).toContain(
      'Import @example/model by its package name, not by the relative path "../../model/index.ts".',
    );
  });

  test("custom rules from starship.config.ts block packages by name or kind, and an exact import waiver lets one specifier through", () => {
    const files = {
      "tsconfig.json": TSCONFIG,
      "package.json": ROOT("packages/*", "apps/*"),
      "packages/model/package.json": pkg("@example/model"),
      "packages/model/wire.ts": 'export { wire } from "@example/wire";\n',
      "packages/wire/package.json": pkg("@example/wire"),
      "packages/wire/index.ts": "export const wire = 1;\n",
      "packages/wire/model.ts": 'export { model } from "@example/model";\n',
      "packages/db/package.json": pkg("@example/db"),
      "packages/db/wire.ts": 'export { wire } from "@example/wire";\n',
      "packages/stripe/package.json": pkg("@example/stripe"),
      "packages/stripe/wire.ts": 'export { wire } from "@example/wire";\n',
      "packages/stripe/model.ts": 'export { model } from "@example/model";\n',
      "apps/api/package.json": pkg("@example/api"),
      "apps/api/wire.ts": 'export { wire } from "@example/wire";\n',
      "apps/worker/package.json": pkg("@example/worker", {
        exports: { "./client": "./client.ts" },
      }),
      "apps/worker/client.ts": "export const client = 1;\n",
      "apps/api/worker.ts": 'export { client } from "@example/worker/client";\n',
    };
    const config: StarshipConfigInput = {
      workspaces: {
        packages: {
          "@example/model": { kind: "shared" },
          "@example/wire": { kind: "shared" },
          "@example/db": { kind: "platform" },
          "@example/stripe": { kind: "vendor" },
          "@example/api": { kind: "app" },
          "@example/worker": { kind: "app" },
        },
      },
      packs: [
        { pack: "core" },
        {
          pack: "rules",
          rules: [
            {
              id: "example/no-wire-below-app",
              from: { kind: ["platform", "vendor"] },
              deny: "@example/wire",
              why: "The wire belongs to apps.",
              ways: [{ safety: "safe", text: "Import the model instead." }],
            },
            {
              id: "example/model-no-wire",
              from: "@example/model",
              deny: "@example/wire",
              why: "The model never depends on the wire.",
              ways: [{ safety: "care", text: "Move the value into the model." }],
            },
          ],
        },
      ],
    };
    const waived = scratchProject({
      ...files,
      "oxlint.config.ts": starshipConfigSource(config, {
        waivers: [{ manifest: "apps/api/package.json", specifier: "@example/worker/client" }],
      }),
    });

    const diags = lintJson(waived).filter((diag) => diag.code === "starship(boundary-imports)");
    const hits = ruleHits(diags, "starship(boundary-imports)");
    for (const file of [
      "packages/model/wire.ts",
      "packages/db/wire.ts",
      "packages/stripe/wire.ts",
    ]) {
      expect(hits.get(file), `expected one boundary violation in ${file}`).toBe(1);
    }
    for (const file of [
      "packages/wire/model.ts",
      "packages/stripe/model.ts",
      "apps/api/wire.ts",
      "apps/api/worker.ts",
    ]) {
      expect(hits.has(file), `expected no boundary violation in ${file}`).toBe(false);
    }
    expect(diags.find((diag) => diag.filename === "packages/stripe/wire.ts")?.message).toContain(
      "[safe] Import the model instead. (run `starship explain example/no-wire-below-app`)",
    );

    const strict = scratchProject({ ...files, "oxlint.config.ts": starshipConfigSource(config) });
    expect(
      ruleHits(lintJson(strict, "apps/api/worker.ts"), "starship(boundary-imports)").get(
        "apps/api/worker.ts",
      ),
    ).toBe(1);
  });

  test.each([
    { title: "object-form workspaces", workspaces: { packages: ["packages/*"] }, base: "packages" },
    {
      title: "multi-segment workspace globs",
      workspaces: ["modules/*/packages/*"],
      base: "modules/billing/packages",
    },
    { title: "recursive workspace globs", workspaces: ["libs/**"], base: "libs/deep" },
  ])("finds workspace packages declared through $title", ({ workspaces, base }) => {
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource(
        CORE_ONLY({
          "@example/billing": { kind: "domain" },
          "@example/orders": { kind: "domain" },
        }),
      ),
      "tsconfig.json": TSCONFIG,
      "package.json": JSON.stringify({ name: "root", private: true, workspaces }),
      [`${base}/billing/package.json`]: pkg("@example/billing"),
      [`${base}/billing/index.ts`]: "export const billing = 1;\n",
      [`${base}/orders/package.json`]: pkg("@example/orders"),
      [`${base}/orders/index.ts`]: 'export { billing } from "@example/billing";\n',
    });

    const hits = ruleHits(lintJson(dir), "starship(boundary-imports)");
    expect(hits.get(`${base}/orders/index.ts`)).toBe(1);
  });

  test("import-zone applies any workspace's zones to relative imports inside that workspace only", () => {
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource(
        CORE_ONLY({
          "@example/web": {
            kind: "app",
            ui: { serverPaths: ["src/server"], allowServer: [] },
            zones: [
              {
                name: "components",
                paths: ["src/components"],
                denyZones: ["server"],
                allowExternal: false,
              },
              { name: "routes", paths: ["src/routes"], allowZones: ["components"] },
              { name: "server", paths: ["src/server"] },
            ],
          },
          "@example/api": {
            kind: "app",
            zones: [
              { name: "handlers", paths: ["src/handlers"], denyZones: ["runtime"] },
              { name: "runtime", paths: ["src/runtime"] },
            ],
          },
          "@example/admin": { kind: "app" },
        }),
      ),
      "tsconfig.json": TSCONFIG,
      "package.json": ROOT("apps/*", "apps/web/admin"),
      "apps/api/package.json": pkg("@example/api"),
      "apps/api/src/runtime/layer.ts": "export const layer = 1;\n",
      "apps/api/src/handlers/orders.ts": 'export { layer } from "../runtime/layer.ts";\n',
      "apps/api/src/runtime/main.ts": 'export { layer } from "./layer.ts";\n',
      "apps/web/admin/package.json": pkg("@example/admin"),
      "apps/web/admin/src/components/a.ts": "export const a = 1;\n",
      "apps/web/admin/src/server/db.ts": 'export { a } from "../components/a.ts";\n',
      "apps/web/admin/src/components/b.ts": 'export { a } from "../server/db.ts";\n',
      "apps/web/package.json": pkg("@example/web"),
      "apps/web/src/server/db.ts": "export const db = 1;\n",
      "apps/web/src/util.ts": "export const util = 1;\n",
      "apps/web/src/components/cart.ts": 'export { db } from "../server/db.ts";\n',
      "apps/web/src/components/util.ts": 'export { util } from "../util.ts";\n',
      "apps/web/src/components/button.ts": "export const button = 1;\n",
      "apps/web/src/components/list.ts": 'export { button } from "./button.ts";\n',
      "apps/web/src/routes/index.ts": 'export { button } from "../components/button.ts";\n',
      "apps/web/src/routes/server.ts": 'export { db } from "../server/db.ts";\n',
      "apps/web/src/routes/util.ts": 'export { util } from "../util.ts";\n',
    });

    const diags = lintJson(dir).filter((diag) => diag.code === "starship(import-zone)");
    const hits = ruleHits(diags, "starship(import-zone)");
    for (const file of [
      "apps/web/src/components/cart.ts",
      "apps/web/src/components/util.ts",
      "apps/web/src/routes/server.ts",
      "apps/api/src/handlers/orders.ts",
    ]) {
      expect(hits.get(file), `expected one zone violation in ${file}`).toBe(1);
    }
    for (const file of [
      "apps/web/src/components/list.ts",
      "apps/web/src/routes/index.ts",
      "apps/web/src/routes/util.ts",
      "apps/api/src/runtime/main.ts",
      "apps/web/admin/src/components/b.ts",
    ]) {
      expect(hits.has(file), `expected no zone violation in ${file}`).toBe(false);
    }
    expect(diags[0]?.message).toContain("(run `starship explain starship/import-zone`)");
  });

  test("a root package without workspaces is one workspace at '.', whose zones and allowedPaths apply to the whole repository", () => {
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource(
        CORE_ONLY({
          "@example/solo": {
            kind: "tooling",
            allowedPaths: ["src", "*.config.ts"],
            zones: [
              { name: "core", paths: ["src/core"], allowZones: [], allowExternal: false },
              { name: "cli", paths: ["src/cli"], allowZones: ["core"] },
            ],
          },
        }),
      ),
      "tsconfig.json": TSCONFIG,
      "package.json": pkg("@example/solo"),
      "src/cli/b.ts": "export const b = 1;\n",
      "src/cli/c.ts": 'export { a } from "../core/a.ts";\n',
      "src/core/a.ts": 'export { b } from "../cli/b.ts";\n',
      "src/core/d.ts": 'export { a } from "./a.ts";\n',
      "stray/x.ts": "export const x = 1;\n",
    });

    const diags = lintJson(dir);
    const zones = ruleHits(diags, "starship(import-zone)");
    expect([...zones]).toEqual([["src/core/a.ts", 1]]);
    const paths = ruleHits(diags, "starship(allowed-paths)");
    expect([...paths]).toEqual([["stray/x.ts", 1]]);
  });

  test("allowed-paths keeps each file of a workspace that declares allowedPaths under them, exempts its test files, and ignores workspaces without them", () => {
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource(
        CORE_ONLY({
          "@example/api": {
            kind: "app",
            allowedPaths: ["src/index.ts", "src/handlers/**", "src/runtime"],
          },
          "@example/orders": { kind: "domain" },
          "@example/tools": { kind: "tooling" },
        }),
      ),
      "tsconfig.json": TSCONFIG,
      "package.json": ROOT("apps/*", "packages/*", "apps/api/tools"),
      "apps/api/package.json": pkg("@example/api"),
      "apps/api/src/index.ts": "export const index = 1;\n",
      "apps/api/src/handlers/orders.ts": "export const orders = 1;\n",
      "apps/api/src/handlers/deep/refunds.ts": "export const refunds = 1;\n",
      "apps/api/src/runtime/layer.ts": "export const layer = 1;\n",
      "apps/api/src/util.ts": "export const util = 1;\n",
      "apps/api/vite.config.ts": "export default {};\n",
      "apps/api/src/util.test.ts": [
        'import { expect, test } from "bun:test";',
        'test("util", () => {',
        "  expect(1).toBe(1);",
        "});",
        "",
      ].join("\n"),
      "apps/api/tools/package.json": pkg("@example/tools"),
      "apps/api/tools/src/gen.ts": "export const gen = 1;\n",
      "packages/orders/package.json": pkg("@example/orders"),
      "packages/orders/src/anything.ts": "export const anything = 1;\n",
    });

    const diags = lintJson(dir).filter((diag) => diag.code === "starship(allowed-paths)");
    const hits = ruleHits(diags, "starship(allowed-paths)");
    expect(hits.get("apps/api/src/util.ts")).toBe(1);
    expect(hits.get("apps/api/vite.config.ts")).toBe(1);
    expect(hits.size).toBe(2);
    const message = diags.find((diag) => diag.filename === "apps/api/src/util.ts")?.message;
    expect(message).toContain(
      "src/util.ts is outside the allowedPaths of @example/api: src/index.ts, src/handlers/**, src/runtime",
    );
    expect(message).toContain("(run `starship explain starship/allowed-paths`)");
  });

  test("validator-not-function refuses a raw function as a createServerFn validator and allows a Standard Schema", () => {
    const dir = scratchProject({
      "oxlint.config.ts": baseConfigSource(),
      "tsconfig.json": TSCONFIG,
      "fns.ts": [
        'import { createServerFn as serverFn } from "@tanstack/react-start";',
        'import { Schema } from "effect";',
        "const Id = Schema.toStandardSchemaV1(Schema.String);",
        "const other = () => ({ validator: (value: unknown) => value });",
        'export const a = serverFn({ method: "GET" })',
        "  .inputValidator((id: string) => id)",
        "  .handler(({ data }) => data);",
        "export const b = serverFn()",
        "  .middleware([])",
        "  .validator(function (id: string) {",
        "    return id;",
        "  });",
        "export const c = createServerFn().inputValidator(((id: string) => id) satisfies unknown);",
        "export const d = serverFn().inputValidator(Id).handler(({ data }) => data);",
        "export const e = serverFn().validator(Schema.toStandardSchemaV1(Schema.Number));",
        "export const f = other().validator((value: unknown) => value);",
        "",
      ].join("\n"),
    });

    const diags = lintJson(dir, "fns.ts").filter(
      (diag) => diag.code === "starship(validator-not-function)",
    );
    expect(diags).toHaveLength(3);
    expect(diags[0]?.message).toContain("Pass a Standard Schema to `.inputValidator`");
    expect(diags[0]?.message).toContain("(run `starship explain starship/validator-not-function`)");
  });

  test("leaves external-imports and no-ambient-env off, and boundary-imports silent on external packages, until starship.config.ts and the host configure them", () => {
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource(
        CORE_ONLY({ "@example/orders": { kind: "domain" } }),
      ),
      "tsconfig.json": TSCONFIG,
      "package.json": ROOT("packages/*"),
      "packages/orders/package.json": pkg("@example/orders"),
      "packages/orders/index.ts": [
        'import React from "react";',
        'import { drizzle } from "drizzle-orm";',
        'import { env } from "node:process";',
        "export const value = [React, drizzle, env, process.env.CI];",
        "",
      ].join("\n"),
    });

    const codes = new Set(lintJson(dir).map((diag) => diag.code));
    for (const code of [
      "starship(external-imports)",
      "starship(no-ambient-env)",
      "starship(boundary-imports)",
    ]) {
      expect(codes.has(code), code).toBe(false);
    }
  });

  test("external-imports bans host-listed packages and scope globs in the workspaces a selector picks", () => {
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource(
        CORE_ONLY({
          "@example/orders": { kind: "domain" },
          "@example/stripe": { kind: "vendor" },
          "@example/model": { kind: "shared" },
          "@example/api": { kind: "app" },
        }),
        {
          externalImports: [
            {
              packages: ["react", "@tanstack/*"],
              from: { kind: ["domain", "vendor"] },
              why: "domains stay transport-neutral",
            },
            { packages: ["orm"], from: "@example/model", allowTests: true, why: "no queries" },
          ],
        },
      ),
      "tsconfig.json": TSCONFIG,
      "package.json": ROOT("packages/*", "apps/*"),
      "packages/orders/package.json": pkg("@example/orders"),
      "packages/orders/react.ts": 'export { useState } from "react";\n',
      "packages/orders/router.ts": 'export const load = () => import("@tanstack/react-router");\n',
      "packages/orders/dom.ts": 'export { render } from "react-dom";\n',
      "packages/orders/orders.test.ts": 'export { useState } from "react";\n',
      "packages/stripe/package.json": pkg("@example/stripe"),
      "packages/stripe/react.ts": 'export { useState } from "react";\n',
      "packages/model/package.json": pkg("@example/model"),
      "packages/model/orm.ts": 'export { table } from "orm/pg";\n',
      "packages/model/model.test.ts": 'export { table } from "orm";\n',
      "apps/api/package.json": pkg("@example/api"),
      "apps/api/react.ts": 'export { useState } from "react";\n',
    });

    const diags = lintJson(dir).filter((diag) => diag.code === "starship(external-imports)");
    const hits = ruleHits(diags, "starship(external-imports)");
    for (const file of [
      "packages/orders/react.ts",
      "packages/orders/router.ts",
      "packages/orders/orders.test.ts",
      "packages/stripe/react.ts",
      "packages/model/orm.ts",
    ]) {
      expect(hits.get(file), `expected one external-imports violation in ${file}`).toBe(1);
    }
    for (const file of [
      "packages/orders/dom.ts",
      "packages/model/model.test.ts",
      "apps/api/react.ts",
    ]) {
      expect(hits.has(file), `expected no external-imports violation in ${file}`).toBe(false);
    }
    expect(diags.find((diag) => diag.filename === "packages/orders/react.ts")?.message).toContain(
      '@example/orders (domain) must not import "react": domains stay transport-neutral.',
    );
  });

  test("external-imports matches node: and bun: modules by pattern, so node:* bans every node: module but never a bare builtin name", () => {
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource({
        workspaces: {
          packages: { "@example/orders": { kind: "domain" }, "@example/api": { kind: "app" } },
        },
        packs: [
          { pack: "core" },
          {
            pack: "externalImports",
            bans: [
              { packages: ["node:*"], from: { kind: ["domain"] }, why: "domains stay portable" },
              {
                packages: ["bun:test"],
                from: "@example/orders",
                why: "tests use @example/testing",
              },
            ],
          },
        ],
      }),
      "tsconfig.json": TSCONFIG,
      "package.json": ROOT("packages/*", "apps/*"),
      "packages/orders/package.json": pkg("@example/orders"),
      "packages/orders/fs.ts": 'export { readFileSync } from "node:fs";\n',
      "packages/orders/promises.ts": 'export { readFile } from "node:fs/promises";\n',
      "packages/orders/bare.ts": 'export { readFileSync } from "fs";\n',
      "packages/orders/sqlite.ts": 'export { Database } from "bun:sqlite";\n',
      "packages/orders/harness.ts": 'export { test } from "bun:test";\n',
      "packages/orders/orders.test.ts":
        'import { expect, test } from "bun:test";\ntest("x", () => expect(1).toBe(1));\n',
      "apps/api/package.json": pkg("@example/api"),
      "apps/api/fs.ts": 'export { readFileSync } from "node:fs";\n',
      "apps/api/harness.ts": 'export { test } from "bun:test";\n',
    });

    const diags = lintJson(dir).filter((diag) => diag.code === "starship(external-imports)");
    expect(Object.fromEntries(ruleHits(diags, "starship(external-imports)"))).toEqual({
      "packages/orders/fs.ts": 1,
      "packages/orders/promises.ts": 1,
      "packages/orders/harness.ts": 1,
      "packages/orders/orders.test.ts": 1,
    });
    expect(diags.find((diag) => diag.filename === "packages/orders/harness.ts")?.message).toContain(
      '@example/orders (domain) must not import "bun:test": tests use @example/testing.',
    );
  });

  test("no-ambient-env refuses every ambient env spelling outside the ambientEnv pack's allowed workspaces and tests, including declared env modules", () => {
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource({
        workspaces: {
          packages: {
            "@example/orders": { kind: "domain" },
            "@example/host": { kind: "platform" },
            "@example/tools": { kind: "tooling" },
          },
        },
        packs: [
          { pack: "core" },
          {
            pack: "ambientEnv",
            allow: ["@example/host", { kind: ["tooling"] }],
            envModules: [{ source: "cloudflare:workers", imports: ["env"] }],
          },
        ],
      }),
      "tsconfig.json": TSCONFIG,
      "package.json": ROOT("packages/*"),
      "packages/orders/package.json": pkg("@example/orders"),
      "packages/orders/process.ts": "export const a = process.env.CI;\n",
      "packages/orders/computed.ts": 'export const a = process["env"];\n',
      "packages/orders/bun.ts": "export const b = Bun.env.CI;\n",
      "packages/orders/deno.ts": [
        "declare const Deno: { readonly env: unknown };",
        "export const c = Deno.env;",
        "",
      ].join("\n"),
      "packages/orders/meta.ts": "export const d = import.meta.env;\n",
      "packages/orders/global.ts": "export const e = globalThis.process.env;\n",
      "packages/orders/destructure.ts": "const { env } = process;\nexport { env };\n",
      "packages/orders/node.ts": 'import { env } from "node:process";\nexport { env };\n',
      "packages/orders/default.ts":
        'import proc from "node:process";\nexport const f = proc.env;\n',
      "packages/orders/worker.ts": 'import { env } from "cloudflare:workers";\nexport { env };\n',
      "packages/orders/namespace.ts":
        'import * as cf from "cloudflare:workers";\nexport const g = cf.env;\n',
      "packages/orders/reexport.ts": 'export { env } from "cloudflare:workers";\n',
      "packages/orders/clean.ts": [
        "const settings = { env: 1 };",
        "export const h = settings.env;",
        'export { waitUntil } from "cloudflare:workers";',
        "",
      ].join("\n"),
      "packages/orders/orders.test.ts": "export const t = process.env.CI;\n",
      "packages/host/package.json": pkg("@example/host"),
      "packages/host/env.ts": 'export { env } from "cloudflare:workers";\n',
      "packages/tools/package.json": pkg("@example/tools"),
      "packages/tools/env.ts": "export const ci = process.env.CI;\n",
    });

    const hits = ruleHits(lintJson(dir), "starship(no-ambient-env)");
    for (const file of [
      "process.ts",
      "computed.ts",
      "bun.ts",
      "deno.ts",
      "meta.ts",
      "global.ts",
      "destructure.ts",
      "node.ts",
      "default.ts",
      "worker.ts",
      "namespace.ts",
      "reexport.ts",
    ]) {
      expect(hits.get(`packages/orders/${file}`), `expected one env read in ${file}`).toBe(1);
    }
    for (const file of [
      "packages/orders/clean.ts",
      "packages/orders/orders.test.ts",
      "packages/host/env.ts",
      "packages/tools/env.ts",
    ]) {
      expect(hits.has(file), `expected no env read in ${file}`).toBe(false);
    }
  });

  test("file-size counts lines of code against the last fileSize budget that matches, skips tests and unbudgeted files, and yields to host overrides and sunset waivers", () => {
    const commented = [
      "// header comment",
      "/**",
      " * block",
      " */",
      "export const a = 1; // trailing",
      "/* lead */ export const b = 2;",
      "",
      "export const c = `",
      "   ",
      "`;",
      "export const d = 4; /* multi",
      "line */",
      "export const e = 5;",
      "",
    ].join("\n");
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource(
        {
          workspaces: { packages: {} },
          packs: [
            { pack: "core" },
            {
              pack: "fileSize",
              budgets: [
                { max: 6, paths: ["apps/*/src"] },
                { max: 3, paths: ["apps/*/src/index.ts"] },
              ],
            },
          ],
        },
        {
          overrides: [
            { files: ["apps/web/src/legacy.ts"], rules: { "starship/file-size": "off" } },
          ],
          lintOverrides: [
            {
              files: ["apps/api/src/index.ts", "apps/api/src/index.ts/**"],
              rules: { "starship/file-size": "off" },
            },
          ],
        },
      ),
      "tsconfig.json": TSCONFIG,
      "apps/web/src/index.ts": sourceLines(4),
      "apps/api/src/index.ts": sourceLines(4),
      "apps/web/src/page.ts": sourceLines(6),
      "apps/web/src/big.ts": sourceLines(7),
      "apps/web/src/legacy.ts": sourceLines(7),
      "apps/web/src/commented.ts": commented,
      "apps/web/src/dense.ts": `${commented}export const f = 6;\n`,
      "apps/web/src/big.test.ts": sourceLines(7),
      "apps/web/vite.config.ts": sourceLines(7),
    });

    const diags = lintJson(dir).filter((diag) => diag.code === "starship(file-size)");
    const hits = ruleHits(diags, "starship(file-size)");
    expect(hits.get("apps/web/src/index.ts")).toBe(1);
    expect(hits.get("apps/web/src/big.ts")).toBe(1);
    expect(hits.get("apps/web/src/dense.ts")).toBe(1);
    expect(hits.size).toBe(3);
    const message = diags.find((diag) => diag.filename === "apps/web/src/dense.ts")?.message;
    expect(message).toContain("apps/web/src/dense.ts has 7 lines of code, over its 6-line budget.");
    expect(message).toContain("[safe] Remove redundant manual types");
    expect(message).toContain("(run `starship explain starship/file-size`)");
    expect(diags.find((diag) => diag.filename === "apps/web/src/index.ts")?.message).toContain(
      "has 4 lines of code, over its 3-line budget.",
    );
  });

  test("thin-shell counts each function's own branch points against the last thinShell budget that matches, and skips nested functions, ??, tests, and unbudgeted paths", () => {
    const shell = [
      "export function factory(flag: boolean | undefined) {",
      "  const small = (x: number): number => (x > 0 ? 1 : 0);",
      "  const busy = (x: number): number => {",
      "    if (x > 1) {",
      "      return 1;",
      "    }",
      "    return x > 2 && x < 9 ? 2 : 3;",
      "  };",
      "  return { small, busy, flag: flag ?? false };",
      "}",
      "export function nullish(a: string | undefined, b: string | null): string {",
      '  return a ?? b ?? "none";',
      "}",
      "export function loops(items: ReadonlyArray<number>): boolean {",
      "  for (const item of items) {",
      "    while (item > 0) {",
      "      break;",
      "    }",
      "  }",
      "  return items.length > 0 || items.length < 0;",
      "}",
      "export function cases(kind: string): number {",
      "  switch (kind) {",
      '    case "a":',
      "      return 1;",
      '    case "b":',
      "      return 2;",
      "    default:",
      "      return 0;",
      "  }",
      "}",
      "",
    ].join("\n");
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource({
        workspaces: { packages: {} },
        packs: [
          { pack: "core" },
          {
            pack: "thinShell",
            budgets: [
              { maxBranches: 2, paths: ["packages/*/src/shell"] },
              { maxBranches: 1, paths: ["packages/*/src/shell/strict.ts"] },
            ],
          },
        ],
      }),
      "tsconfig.json": TSCONFIG,
      "packages/orders/src/shell/run.ts": shell,
      "packages/orders/src/shell/run.test.ts": shell,
      "packages/orders/src/core/rules.ts": shell,
      "packages/orders/src/shell/strict.ts":
        "export const two = (x: boolean, y: boolean): number => (x ? 1 : y ? 2 : 3);\nexport const one = (x: boolean): number => (x ? 1 : 2);\n",
    });

    const diags = lintJson(dir).filter((diag) => diag.code === "starship(thin-shell)");
    expect(ruleHits(diags, "starship(thin-shell)")).toEqual(
      new Map([
        ["packages/orders/src/shell/run.ts", 2],
        ["packages/orders/src/shell/strict.ts", 1],
      ]),
    );
    const messages = diags.map((diag) => diag.message);
    const naming = (text: string): number =>
      messages.filter((message) => message.includes(text)).length;
    expect(
      naming(
        "`busy` in packages/orders/src/shell/run.ts has 3 branch points, over its 2-branch thin-shell budget.",
      ),
    ).toBe(1);
    expect(
      naming(
        "`loops` in packages/orders/src/shell/run.ts has 3 branch points, over its 2-branch thin-shell budget.",
      ),
    ).toBe(1);
    expect(
      naming(
        "`two` in packages/orders/src/shell/strict.ts has 2 branch points, over its 1-branch thin-shell budget.",
      ),
    ).toBe(1);
    expect(messages[0]).toContain("[care] Extract the decision into a pure core function");
    expect(messages[0]).toContain("(run `starship explain starship/thin-shell`)");
  });

  test("react hook rules check UI apps and .tsx files only, so an Effect Service.use call in a backend package passes", () => {
    const shapes = [
      "declare const PayoutHolds: { readonly use: <A>(f: (holds: number) => A) => A };",
      "export function release(flag: boolean): number {",
      "  if (flag) {",
      "    return PayoutHolds.use((holds) => holds);",
      "  }",
      "  return 0;",
      "}",
      "export const totals = (flag: boolean): number => (flag ? PayoutHolds.use((h) => h + 1) : 0);",
      "export class Payouts {",
      "  run(): number {",
      "    return PayoutHolds.use((h) => h);",
      "  }",
      "}",
      "",
    ].join("\n");
    const widget = [
      "declare function useThing(): number;",
      "export function Widget({ on }: { readonly on: boolean }): null {",
      "  if (on) {",
      "    useThing();",
      "  }",
      "  return null;",
      "}",
      "",
    ].join("\n");
    const dir = scratchProject({
      "package.json": ROOT("packages/*", "apps/*"),
      "packages/orders/package.json": pkg("@acme/orders"),
      "apps/web/package.json": pkg("@acme/web"),
      "apps/api/package.json": pkg("@acme/api"),
      "oxlint.config.ts": starshipConfigSource(
        CORE_ONLY({
          "@acme/orders": { kind: "domain" },
          "@acme/api": { kind: "app" },
          "@acme/web": { kind: "app", ui: { serverPaths: ["src/server"], allowServer: [] } },
        }),
      ),
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          target: "es2024",
          lib: ["es2024", "dom"],
          module: "preserve",
          strict: true,
          jsx: "react-jsx",
        },
      }),
      "packages/orders/src/payouts.ts": shapes,
      "apps/api/src/payouts.ts": shapes,
      "apps/web/src/ui/payouts.ts": shapes,
      "apps/api/src/widget.tsx": widget,
    });

    const hits = ruleHits(lintJson(dir), "react-hooks(rules-of-hooks)");
    expect(hits.get("packages/orders/src/payouts.ts")).toBeUndefined();
    expect(hits.get("apps/api/src/payouts.ts")).toBeUndefined();
    expect(hits.get("apps/web/src/ui/payouts.ts")).toBe(3);
    expect(hits.get("apps/api/src/widget.tsx")).toBe(1);
  });

  test("no-junk-drawer-files refuses grab-bag module names and numbered part splits, and allows domain names that end in digits, declaration files, and tests", () => {
    const flagged = [
      "src/types.ts",
      "src/helpers.ts",
      "src/helper.ts",
      "src/utils.tsx",
      "src/Util.ts",
      "src/common.mts",
      "src/misc.js",
      "src/shared.ts",
      "src/stuff.ts",
      "src/orders-part2.ts",
      "src/orders_part_3.ts",
      "src/part2.ts",
    ];
    const allowed = [
      "src/types.d.ts",
      "src/utils.test.ts",
      "src/v1.ts",
      "src/v2.ts",
      "src/es2024.ts",
      "src/sha256.ts",
      "src/ed25519.ts",
      "src/oauth2.ts",
      "src/p256.ts",
      "src/order-types.ts",
      "src/counterpart2.ts",
      "src/types/order.ts",
    ];
    const dir = scratchProject({
      "oxlint.config.ts": baseConfigSource(),
      "tsconfig.json": TSCONFIG,
      ...Object.fromEntries(
        [...flagged, ...allowed].map((file) => [file, "export const value = 1;\n"]),
      ),
    });

    const diags = lintJson(dir).filter((diag) => diag.code === "starship(no-junk-drawer-files)");
    expect(diags.map((diag) => diag.filename).toSorted((a, b) => a.localeCompare(b))).toEqual(
      flagged.toSorted((a, b) => a.localeCompare(b)),
    );
    const message = diags.find((diag) => diag.filename === "src/utils.tsx")?.message;
    expect(message).toContain('"utils.tsx" names a grab bag, not the concept it owns.');
    expect(message).toContain("(run `starship explain starship/no-junk-drawer-files`)");
  });

  test("flags each interface declaration, and a host override keeps interface in a file that merges a global declaration", () => {
    const declarations = [
      "export interface Order { readonly id: string }",
      "export type Refund = { readonly id: string };",
      "declare global {",
      "  namespace Cloudflare {",
      "    interface Env { readonly ORIGIN: string }",
      "  }",
      "}",
      "",
    ].join("\n");
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource(CORE_ONLY({}), {
        overrides: [
          {
            files: ["src/env.ts"],
            rules: { "typescript/consistent-type-definitions": "off" },
          },
        ],
      }),
      "tsconfig.json": TSCONFIG,
      "src/orders.ts": declarations,
      "src/env.ts": declarations,
    });

    const hits = ruleHits(lintJson(dir), "typescript(consistent-type-definitions)");
    expect(Object.fromEntries(hits)).toEqual({ "src/orders.ts": 2 });
  });

  test("appends host overrides after the built-in ones so a path can switch a rule off without losing test integrity", () => {
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource(CORE_ONLY({}), {
        lintOverrides: [
          { files: ["legacy", "legacy/**"], rules: { "starship/no-prose-comments": "off" } },
        ],
      }),
      "tsconfig.json": TSCONFIG,
      "legacy/old.ts": "// legacy note\nexport const label = 1;\n",
      "src/new.ts": "// fresh note\nexport const label = 1;\n",
      "legacy/old.test.ts":
        'import { mock } from "bun:test";\nmock.module("./old.ts", () => ({}));\n',
    });

    const diags = lintJson(dir);
    const prose = ruleHits(diags, "starship(no-prose-comments)");
    expect(prose.has("legacy/old.ts")).toBe(false);
    expect(prose.get("src/new.ts")).toBe(1);
    expect(ruleHits(diags, "starship(no-module-mock)").get("legacy/old.test.ts")).toBe(1);
  });
});

const DoctorReport = Schema.Struct({
  rules: Schema.Struct({
    native: Schema.Array(Schema.String),
    javascript: Schema.Record(Schema.String, Schema.Array(Schema.String)),
    not_run: Schema.Array(Schema.Unknown),
  }),
});

function doctorRules(dir: string, typeAware = true): typeof DoctorReport.Type.rules {
  const proc = Bun.spawnSync([process.execPath, ...doctorArgsOf(["."], typeAware)], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
  });
  const parsed: unknown = JSON.parse(proc.stdout.toString());
  return Schema.decodeUnknownSync(DoctorReport)(parsed).rules;
}

function ruleNames(config: OxlintConfig): ReadonlyArray<string> {
  return [
    ...new Set([
      ...Object.keys(config.rules ?? {}),
      ...(config.overrides ?? []).flatMap((override) => Object.keys(override.rules ?? {})),
    ]),
  ];
}

function enabledRuleNames(config: OxlintConfig): ReadonlySet<string> {
  const entries = [
    ...Object.entries(config.rules ?? {}),
    ...(config.overrides ?? []).flatMap((override) => Object.entries(override.rules ?? {})),
  ];
  return new Set(entries.flatMap(([name, entry]) => (isOffLevel(levelOf(entry)) ? [] : [name])));
}

const bucketed = (names: ReadonlyArray<string>, bucket: ReadonlySet<string>) =>
  names.filter((name) => bucket.has(name));

const LAYER_FILES = {
  "package.json": ROOT(),
  "tsconfig.json": TSCONFIG,
  "src/a.ts": "export const a = 1;\n",
  "src/b.tsx": "export const b = 1;\n",
  "src/c.js": "export const c = 1;\n",
  "src/d.test.ts":
    'import { expect, test } from "bun:test";\ntest("d", () => expect(1).toBe(1));\n',
};

const layerConfig = (packs: StarshipConfigInput["packs"]): StarshipConfigInput => ({
  workspaces: { packages: {} },
  packs,
});

function builtFor(packs: StarshipConfigInput["packs"]): OxlintConfig {
  const dir = scratchProject({ "package.json": ROOT() });
  return toOxlintConfig(Starship.define(layerConfig(packs)), { root: dir });
}

describe("pyramid lint layers", () => {
  test("every rule a layer stack enables runs, so the computed plugins cover layer rules, overrides, and Starship.oxlint rules", () => {
    const stacks: ReadonlyArray<StarshipConfigInput["packs"]> = [
      [Starship.core()],
      [Starship.core(), Starship.lintBugs({ typeAware: false })],
      [Starship.boundaries()],
      [Starship.boundaries(), Starship.lintBugs()],
      [Starship.boundaries(), Starship.lintStyle()],
      [Starship.boundaries(), Starship.testing()],
      [Starship.boundaries(), Starship.prose()],
      [
        Starship.boundaries(),
        Starship.oxlint({
          rules: { "unicorn/prefer-at": "error" },
          overrides: [
            {
              files: ["src/**"],
              rules: { "promise/no-nesting": "error", "quality/no-array-filter-map": "error" },
            },
          ],
        }),
      ],
    ];
    for (const packs of stacks) {
      const dir = scratchProject({
        ...LAYER_FILES,
        "oxlint.config.ts": starshipConfigSource(layerConfig(packs)),
      });
      const built = toOxlintConfig(Starship.define(layerConfig(packs)), { root: dir });
      const ran = doctorRules(dir, built.options?.typeAware !== false);
      const label = packs.map((pack) => pack.pack).join("+");
      expect(ran.not_run, label).toEqual([]);
      expect(ran.native.length + Object.values(ran.javascript).flat().length, label).toBe(
        enabledRuleNames(built).size,
      );
    }
  });

  test("boundaries-only lint reports nothing for bug, style, or test-integrity code, holds none of their rules, and skips type information", () => {
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource(layerConfig([Starship.boundaries()])),
      "package.json": ROOT(),
      "tsconfig.json": TSCONFIG,
      "src/sloppy.ts": [
        "// a prose comment",
        "export interface Order { readonly id: any }",
        "var count = [1][[1].length - 1];",
        "debugger;",
        "export const total = count == 1;",
        "",
      ].join("\n"),
      "src/sloppy.test.ts": 'import { test } from "bun:test";\ntest.only("x", () => {});\n',
    });
    expect(lintJson(dir)).toEqual([]);

    const built = builtFor([Starship.boundaries()]);
    const names = ruleNames(built);
    expect(bucketed(names, new Set([...BUG_RULES, ...STYLE_RULES, ...TESTING_RULES]))).toEqual([]);
    expect(names).not.toContain("starship/no-prose-comments");
    expect(built.categories).toEqual({ correctness: "off" });
    expect(built.options?.typeAware).toBe(false);
    expect(built.plugins).toEqual([]);
    expect(
      (built.jsPlugins ?? []).map((plugin) => (typeof plugin === "string" ? plugin : plugin.name)),
    ).toEqual(["starship"]);
  });

  test("style-only lint holds every style rule and no bug or test rule, and skips type information", () => {
    const names = ruleNames(builtFor([Starship.boundaries(), Starship.lintStyle()]));
    expect(bucketed(names, STYLE_RULES)).toHaveLength(STYLE_RULES.size);
    expect(bucketed(names, BUG_RULES)).toEqual([]);
    expect(bucketed(names, TESTING_RULES)).toEqual([]);
    expect(builtFor([Starship.boundaries(), Starship.lintStyle()]).options?.typeAware).toBe(false);
  });

  test("core holds every bucket's rules and no-prose-comments with type information, and lintBugs typeAware false keeps every bug rule that needs no types", () => {
    const core = builtFor([Starship.core()]);
    const names = ruleNames(core);
    for (const bucket of [BUG_RULES, STYLE_RULES, TESTING_RULES]) {
      expect(bucketed(names, bucket)).toHaveLength(bucket.size);
    }
    expect(core.rules?.["starship/no-prose-comments"]).toBe("error");
    expect(core.options).toEqual({ reportUnusedDisableDirectives: "error", typeAware: true });
    expect(core.plugins).not.toContain("bun:test");

    const untyped = builtFor([Starship.core(), Starship.lintBugs({ typeAware: false })]);
    expect(bucketed(ruleNames(untyped), UNTYPED_BUG_RULES)).toHaveLength(UNTYPED_BUG_RULES.size);
    expect(bucketed(ruleNames(untyped), TYPE_AWARE_BUG_RULES)).toEqual([]);
    expect(untyped.options?.typeAware).toBe(false);
  });

  test("testing keeps every test rule, no-only-tests included, in the test-file override and adds testBlocks to the Effect test blocks", () => {
    const built = builtFor([Starship.boundaries(), Starship.testing({ testBlocks: ["it.prop"] })]);
    expect(bucketed(Object.keys(built.rules ?? {}), TESTING_RULES)).toEqual([]);
    const tests = (built.overrides ?? []).filter((override) =>
      TEST_FILES.every((glob) => override.files.includes(glob)),
    );
    expect(tests).toHaveLength(1);
    expect(bucketed(Object.keys(tests[0]?.rules ?? {}), TESTING_RULES)).toHaveLength(
      TESTING_RULES.size,
    );
    expect(tests[0]?.rules?.["bun:test/expect-expect"]).toEqual([
      "error",
      { additionalTestBlockFunctions: ["it.effect", "it.scoped", "it.live", "it.prop"] },
    ]);
  });

  test("prose exclude switches no-prose-comments off under each excluded path, and comments false leaves the rule out", () => {
    const dir = scratchProject({
      "oxlint.config.ts": starshipConfigSource(
        layerConfig([Starship.boundaries(), Starship.prose({ exclude: ["legacy"] })]),
      ),
      "package.json": ROOT(),
      "tsconfig.json": TSCONFIG,
      "legacy/old.ts": "// legacy note\nexport const a = 1;\n",
      "legacy/deep/older.ts": "// legacy note\nexport const b = 1;\n",
      "src/new.ts": "// fresh note\nexport const c = 1;\n",
    });
    expect(Object.fromEntries(ruleHits(lintJson(dir), "starship(no-prose-comments)"))).toEqual({
      "src/new.ts": 1,
    });

    const silent = builtFor([Starship.boundaries(), Starship.prose({ comments: false })]);
    expect(ruleNames(silent)).not.toContain("starship/no-prose-comments");
  });

  test("createStarshipOxlintConfig turns the bug, style, and testing layers off one by one and follows the bug layer for type information", () => {
    const all = createStarshipOxlintConfig();
    expect(all.options?.typeAware).toBe(true);
    for (const bucket of [BUG_RULES, STYLE_RULES, TESTING_RULES]) {
      expect(bucketed(ruleNames(all), bucket)).toHaveLength(bucket.size);
    }

    const noBugs = createStarshipOxlintConfig({ bugs: false });
    expect(bucketed(ruleNames(noBugs), BUG_RULES)).toEqual([]);
    expect(noBugs.options?.typeAware).toBe(false);

    const untyped = createStarshipOxlintConfig({ bugs: { typeAware: false } });
    expect(bucketed(ruleNames(untyped), UNTYPED_BUG_RULES)).toHaveLength(UNTYPED_BUG_RULES.size);
    expect(bucketed(ruleNames(untyped), TYPE_AWARE_BUG_RULES)).toEqual([]);
    expect(untyped.options?.typeAware).toBe(false);

    const bare = createStarshipOxlintConfig({ style: false, testing: false });
    expect(bucketed(ruleNames(bare), STYLE_RULES)).toEqual([]);
    expect(bucketed(ruleNames(bare), TESTING_RULES)).toEqual([]);

    const blocks = createStarshipOxlintConfig({ testing: { testBlocks: ["it.prop"] } });
    const tests = (blocks.overrides ?? []).find((override) =>
      TEST_FILES.every((glob) => override.files.includes(glob)),
    );
    expect(tests?.rules?.["vitest/expect-expect"]).toEqual([
      "error",
      { additionalTestBlockFunctions: ["it.effect", "it.scoped", "it.live", "it.prop"] },
    ]);
  });
});
