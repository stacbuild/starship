import { afterEach, describe, expect, test } from "bun:test";
import type { StarshipConfigInput } from "../core/index.ts";
import { CORE_RULE_META, Starship } from "../core/index.ts";
import { Array, Option, Order, Record, Result, Schema, String } from "effect";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync } from "oxc-parser";
import { createStarshipOxlintConfig, toOxlintConfig } from "./config.ts";
import {
  BUG_RULES,
  STYLE_RULES,
  TESTING_RULES,
  TYPE_AWARE_BUG_RULES,
  UNTYPED_BUG_RULES,
} from "./layers/upstream.ts";
import { LINT_RULE_META } from "./meta.ts";
import type { OxlintConfig, RuleEntry, RuleOptionValue } from "./oxlint-types.ts";
import { clearQuarantineCache, starshipPlugin } from "./plugin.ts";
import { isOffLevel, levelOf } from "./rule-entries.ts";
import { clearScopeCaches } from "./rules/scope.ts";
import { fileBranchCounts, isAstNode } from "./rules/branches.ts";
import {
  DEFAULT_ADAPTER_MAX_BRANCHES,
  DEFAULT_ADAPTER_MAX_FILE_BRANCHES,
  evaluateAdapterLocks,
} from "./rules/io-walls.ts";
import {
  baseConfig,
  CORE_ONLY,
  hitsFrom,
  lines,
  lintTogether,
  messageOf,
  pkg,
  removeProjects,
  ROOT,
  ruleHits,
  scratchProject,
  sourceLines,
  starshipConfig,
  TSCONFIG,
} from "./project.testkit.ts";
import { doctorArgsOf } from "./runner.ts";
import { TEST_FILES, TEST_SUPPORT_FILES, TESTKIT_FILES_GLOB } from "./test-files.ts";

afterEach(() => {
  clearScopeCaches();
  clearQuarantineCache();
  removeProjects();
});

const linted = lintTogether();

describe("starship lint plugin rules", () => {
  test(
    "enforces test integrity: no module mocks, no source reads, no inline disables, and native bun:test checks",
    linted(
      {
        config: baseConfig(),
        files: {
          "tsconfig.json": TSCONFIG,
          "bad.test.ts": Array.join(
            [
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
            ],
            "\n",
          ),
        },
      },
      (diags) => {
        const codes = new Set(Array.map(diags, (diag) => diag.code));
        expect(codes.has("starship(no-module-mock)")).toBe(true);
        expect(codes.has("starship(no-source-reads-in-tests)")).toBe(true);
        expect(codes.has("starship(no-inline-lint-disable-in-tests)")).toBe(true);
        expect(codes.has("bun:test(no-disabled-tests)")).toBe(true);
        expect(codes.has("bun:test(no-focused-tests)")).toBe(true);
        expect(codes.has("bun:test(expect-expect)")).toBe(true);
      },
    ),
  );

  test(
    "a test file cannot switch off the inline-disable ban and another rule in one comment",
    linted(
      {
        config: baseConfig(),
        files: {
          "tsconfig.json": TSCONFIG,
          "quiet.test.ts": Array.join(
            [
              "/* oxlint-disable starship/no-inline-lint-disable-in-tests, no-console */",
              'console.log("still reported");',
              "",
            ],
            "\n",
          ),
        },
      },
      (diags) => {
        const codes = new Set(Array.map(diags, (diag) => diag.code));
        expect(codes.has("starship(no-inline-lint-disable-in-tests)")).toBe(true);
        expect(codes.has("eslint(no-console)")).toBe(true);
      },
    ),
  );

  test(
    "requires an assertion in it.effect, it.scoped, and it.live tests",
    linted(
      {
        config: baseConfig(),
        files: {
          "tsconfig.json": TSCONFIG,
          "effects.test.ts": Array.join(
            [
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
            ],
            "\n",
          ),
        },
      },
      (diags) => {
        const missing = Array.filter(diags, (diag) => diag.code === "bun:test(expect-expect)");
        expect(missing).toHaveLength(3);
      },
    ),
  );

  test(
    "refuses every spelling of a real timer that dodges a plain identifier, and allows type queries",
    linted(
      {
        config: baseConfig(),
        files: {
          "tsconfig.json": TSCONFIG,
          "computed.test.ts": 'export const later = globalThis["setTimeout"];\n',
          "renamed.test.ts": "const { setTimeout: later } = globalThis;\nexport { later };\n",
          "sleep.test.ts": "const { sleep } = Bun;\nexport { sleep };\n",
          "aliased.test.ts": "const later = setTimeout;\nexport { later };\n",
          "required.test.ts": 'export const timers = require("node:timers");\n',
          "dynamic.test.ts": 'export const timers = import("node:timers/promises");\n',
          "types.test.ts": Array.join(
            [
              "export type Timer = ReturnType<typeof setTimeout>;",
              "export const settings = { setTimeout: 1 };",
              "",
            ],
            "\n",
          ),
        },
      },
      (diags) => {
        const hits = ruleHits(diags, "starship(no-real-timers-in-tests)");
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
      },
    ),
  );

  test(
    "supports opt-in no-prose-comments with directive allowlist and shebangs",
    linted(
      {
        config: baseConfig({ noProseComments: true }),
        files: {
          "tsconfig.json": TSCONFIG,
          "sample.ts": Array.join(
            [
              "#!/usr/bin/env bun",
              '/// <reference types="bun" />',
              "// This is a prose comment.",
              'export const label = "alpha";',
              "",
            ],
            "\n",
          ),
        },
      },
      (diags) => {
        expect(
          Array.filter(diags, (diag) => diag.code === "starship(no-prose-comments)"),
        ).toHaveLength(1);
      },
    ),
  );

  test(
    "blocks every import spelling of quarantined sunset paths, including package exports and directories",
    linted(
      {
        config: starshipConfig(CORE_ONLY({}), {
          quarantinePaths: ["src/legacy.ts", "packages/legacy/src/shim.ts", "src/retired"],
        }),
        files: {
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
        },
      },
      (diags) => {
        const hits = ruleHits(diags, "starship(no-quarantined-imports)");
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
      },
    ),
  );

  test("every rule the plugin defines has metadata in exactly one of the lint and core registries", () => {
    const ids = Array.sort(
      Array.map(Record.keys(starshipPlugin.rules), (name) => `starship/${name}`),
      Order.make<string>((a, b) => String.localeCompare(b)(a)),
    );
    const coreIds: ReadonlySet<string> = new Set(Record.keys(CORE_RULE_META));
    const lintIds: ReadonlyArray<string> = Record.keys(LINT_RULE_META);
    expect(
      Array.sort(
        lintIds,
        Order.make<string>((a, b) => String.localeCompare(b)(a)),
      ),
    ).toEqual(Array.filter(ids, (id) => !coreIds.has(id)));
    expect(Array.filter(ids, (id) => coreIds.has(id))).toEqual([
      "starship/allowed-paths",
      "starship/import-zone",
    ]);
    for (const [id, meta] of Record.toEntries(LINT_RULE_META)) {
      expect(meta.id).toBe(id);
    }
  });

  test(
    "a message names its fix and its explain command",
    linted(
      {
        config: baseConfig(),
        files: {
          "tsconfig.json": TSCONFIG,
          "mock.test.ts": 'import { mock } from "bun:test";\nmock.module("./a.ts", () => ({}));\n',
        },
      },
      (diags) => {
        const [diag] = Array.filter(diags, (item) => item.code === "starship(no-module-mock)");
        expect(diag?.message).toContain("Tests must not call `mock.module`.");
        expect(diag?.message).toContain("[care] Provide a fake Layer");
        expect(diag?.message).toContain("(run `starship explain starship/no-module-mock`)");
      },
    ),
  );

  test(
    "boundary-imports applies the kind matrix, shared browser safety, db slices, the runtime subpath, ORM bans, and raw fetch in domains",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              "@example/model": { kind: "shared" },
              "@example/db": { kind: "platform" },
              "@example/billing": { kind: "domain", db: "billing" },
              "@example/orders": { kind: "domain", db: "orders" },
              "@example/stripe": { kind: "vendor" },
              "@example/api": { kind: "service" },
            },
          },
          packs: [
            { pack: "core" },
            { pack: "database", package: "@example/db", banOrmInShells: ["orm"] },
          ],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*", "apps/*"),
          "packages/model/package.json": pkg("@example/model"),
          "packages/model/index.ts": 'export { readFileSync } from "node:fs";\n',
          "packages/model/model.test.ts": 'export { readFileSync } from "node:fs";\n',
          "packages/model/db.ts": 'export { db } from "@example/db";\n',
          "packages/db/package.json": pkg("@example/db", {
            exports: {
              ".": "./index.ts",
              "./runtime": "./runtime.ts",
              "./schema/*": "./schema/*.ts",
            },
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
        },
      },
      (all) => {
        const diags = Array.filter(all, (diag) => diag.code === "starship(boundary-imports)");
        const explained = (file: string): string | undefined => {
          const message = Option.getOrUndefined(
            Array.findFirst(diags, (diag) => diag.filename === file),
          )?.message;
          return message === undefined
            ? undefined
            : Option.getOrNull(String.match(/starship explain (\S+)`/)(message))?.[1];
        };
        expect(explained("packages/model/index.ts")).toBe("starship/shared-browser-safe");
        expect(explained("packages/model/db.ts")).toBe("starship/kind-matrix");
        expect(explained("packages/orders/domain.ts")).toBe("starship/domain-vendor-isolation");
        expect(explained("packages/orders/vendor.ts")).toBe("starship/domain-vendor-isolation");
        expect(explained("packages/orders/slice.ts")).toBe("starship/db-slice-isolation");
        expect(explained("packages/orders/runtime.ts")).toBe("starship/db-runtime-subpath");
        expect(explained("packages/orders/fetch.ts")).toBe("starship/domain-no-fetch");
        expect(explained("apps/api/orm.ts")).toBe("starship/db-no-orm-in-shells");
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
        expect(
          Option.getOrUndefined(
            Array.findFirst(diags, (diag) => diag.filename === "packages/orders/domain.ts"),
          )?.message,
        ).toContain("@example/orders (domain) must not use @example/billing (domain)");
      },
    ),
  );

  test(
    "resolves relative, dynamic, and required imports to their workspace, lets tests use tooling, and keeps UI browser files on shared packages",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              "@example/billing": { kind: "domain" },
              "@example/orders": { kind: "domain" },
              "@example/harness": { kind: "tooling" },
              "@example/model": { kind: "shared" },
              "@example/db": { kind: "platform" },
              "@example/observability": { kind: "platform" },
              "@example/web": {
                kind: "ui",
                ui: {
                  serverPaths: ["src/server", "./src/edge.ts"],
                  allowServer: ["@example/observability"],
                },
              },
              "@example/admin": { kind: "ui" },
              "@example/forms": { kind: "ui", ui: { library: true } },
              "@example/buttons": { kind: "ui", ui: { library: true } },
            },
          },
          packs: [{ pack: "core" }],
        }),
        files: {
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
          "packages/orders/src/reexport.ts":
            'export { billing } from "../../billing/src/index.ts";\n',
          "packages/orders/src/dynamic.ts":
            'export const load = () => import("@example/billing");\n',
          "packages/orders/src/required.ts":
            'export const billing = require("@example/billing");\n',
          "packages/orders/src/prod.ts": 'export { harness } from "@example/harness";\n',
          "packages/orders/src/orders.test.ts": 'export { harness } from "@example/harness";\n',
          "packages/orders/src/nested/package.json": Result.getOrThrow(
            Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ type: "module" }),
          ),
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
          "apps/web/src/form.ts": 'export { form } from "@example/forms";\n',
          "apps/web/src/server/form.ts": 'export { form } from "@example/forms";\n',
          "apps/web/src/admin.ts": 'export { admin } from "@example/admin";\n',
          "apps/admin/package.json": pkg("@example/admin"),
          "apps/admin/index.ts": 'export { form as admin } from "@example/forms";\n',
          "packages/forms/package.json": pkg("@example/forms"),
          "packages/forms/index.ts": 'export { button as form } from "@example/buttons";\n',
          "packages/forms/app.ts": 'export { admin } from "@example/admin";\n',
          "packages/forms/billing.ts": 'export { billing } from "@example/billing";\n',
          "packages/buttons/package.json": pkg("@example/buttons"),
          "packages/buttons/index.ts": 'export { model as button } from "@example/model";\n',
          "packages/orders/src/button.ts": 'export { button } from "@example/buttons";\n',
          "apps/web/src/web.test.ts": 'export { harness } from "@example/harness";\n',
        },
      },
      (diags) => {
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
          "apps/web/src/admin.ts",
          "packages/forms/app.ts",
          "packages/forms/billing.ts",
          "packages/orders/src/button.ts",
        ]) {
          expect(hits.get(file), `expected one boundary violation in ${file}`).toBe(1);
        }
        for (const file of [
          "packages/orders/src/orders.test.ts",
          "packages/orders/src/own.ts",
          "apps/web/src/server/report.ts",
          "apps/web/src/edge.ts",
          "apps/web/src/model.ts",
          "apps/web/src/form.ts",
          "apps/web/src/server/form.ts",
          "apps/admin/index.ts",
          "packages/forms/index.ts",
          "packages/buttons/index.ts",
          "apps/web/src/web.test.ts",
        ]) {
          expect(hits.has(file), `expected no boundary violation in ${file}`).toBe(false);
        }
        expect(messageOf(diags, "starship(boundary-imports)", "apps/web/src/admin.ts")).toContain(
          "[care] Move the components both need into a ui package that declares ui: { library: true }",
        );
        expect(
          messageOf(diags, "starship(boundary-imports)", "packages/forms/billing.ts"),
        ).toContain(
          "[care] Keep @example/forms (ui) a ui library: take what it needs from @example/billing (domain) as props",
        );
        expect(
          Option.getOrUndefined(
            Array.findFirst(diags, (diag) => diag.filename === "packages/orders/src/sibling.ts"),
          )?.message,
        ).toContain(
          'Import @example/model by its package name, not by the relative path "../../model/index.ts".',
        );
      },
    ),
  );

  const RULED = {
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
  const ruled: StarshipConfigInput = {
    workspaces: {
      packages: {
        "@example/model": { kind: "shared" },
        "@example/wire": { kind: "shared" },
        "@example/db": { kind: "platform" },
        "@example/stripe": { kind: "vendor" },
        "@example/api": { kind: "service" },
        "@example/worker": { kind: "service" },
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
  test(
    "custom rules from starship.config.ts block packages by name or kind, and an exact import waiver lets one specifier through",
    linted(
      {
        config: starshipConfig(ruled, {
          waivers: [{ manifest: "apps/api/package.json", specifier: "@example/worker/client" }],
        }),
        files: RULED,
      },
      (all) => {
        const diags = Array.filter(all, (diag) => diag.code === "starship(boundary-imports)");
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
        expect(
          Option.getOrUndefined(
            Array.findFirst(diags, (diag) => diag.filename === "packages/stripe/wire.ts"),
          )?.message,
        ).toContain(
          "[safe] Import the model instead. (run `starship explain example/no-wire-below-app`)",
        );
      },
    ),
  );

  test(
    "without the import waiver, the same specifier is a boundary violation",
    linted({ config: starshipConfig(ruled), files: RULED }, (diags) => {
      expect(ruleHits(diags, "starship(boundary-imports)").get("apps/api/worker.ts")).toBe(1);
    }),
  );

  for (const { title, workspaces, base } of [
    { title: "object-form workspaces", workspaces: { packages: ["packages/*"] }, base: "packages" },
    {
      title: "multi-segment workspace globs",
      workspaces: ["modules/*/packages/*"],
      base: "modules/billing/packages",
    },
    { title: "recursive workspace globs", workspaces: ["libs/**"], base: "libs/deep" },
  ]) {
    test(
      `finds workspace packages declared through ${title}`,
      linted(
        {
          config: starshipConfig(
            CORE_ONLY({
              "@example/billing": { kind: "domain" },
              "@example/orders": { kind: "domain" },
            }),
          ),
          files: {
            "tsconfig.json": TSCONFIG,
            "package.json": Result.getOrThrow(
              Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
                name: "root",
                private: true,
                workspaces,
              }),
            ),
            [`${base}/billing/package.json`]: pkg("@example/billing"),
            [`${base}/billing/index.ts`]: "export const billing = 1;\n",
            [`${base}/orders/package.json`]: pkg("@example/orders"),
            [`${base}/orders/index.ts`]: 'export { billing } from "@example/billing";\n',
          },
        },
        (diags) => {
          expect(ruleHits(diags, "starship(boundary-imports)").get(`${base}/orders/index.ts`)).toBe(
            1,
          );
        },
      ),
    );
  }

  test(
    "import-zone applies any workspace's zones to relative imports inside that workspace only",
    linted(
      {
        config: starshipConfig(
          CORE_ONLY({
            "@example/web": {
              kind: "ui",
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
              kind: "service",
              zones: [
                { name: "handlers", paths: ["src/handlers"], denyZones: ["runtime"] },
                { name: "runtime", paths: ["src/runtime"] },
              ],
            },
            "@example/admin": { kind: "service" },
          }),
        ),
        files: {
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
        },
      },
      (all) => {
        const diags = Array.filter(all, (diag) => diag.code === "starship(import-zone)");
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
      },
    ),
  );

  test(
    "a root package without workspaces is one workspace at '.', whose zones and allowedPaths apply to the whole repository",
    linted(
      {
        config: starshipConfig(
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
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": pkg("@example/solo"),
          "src/cli/b.ts": "export const b = 1;\n",
          "src/cli/c.ts": 'export { a } from "../core/a.ts";\n',
          "src/core/a.ts": 'export { b } from "../cli/b.ts";\n',
          "src/core/d.ts": 'export { a } from "./a.ts";\n',
          "stray/x.ts": "export const x = 1;\n",
        },
      },
      (diags) => {
        const zones = ruleHits(diags, "starship(import-zone)");
        expect([...zones]).toEqual([["src/core/a.ts", 1]]);
        const paths = ruleHits(diags, "starship(allowed-paths)");
        expect([...paths]).toEqual([["stray/x.ts", 1]]);
      },
    ),
  );

  test(
    "allowed-paths keeps each file of a workspace that declares allowedPaths under them, exempts its test files, and ignores workspaces without them",
    linted(
      {
        config: starshipConfig(
          CORE_ONLY({
            "@example/api": {
              kind: "service",
              allowedPaths: ["src/index.ts", "src/handlers/**", "src/runtime"],
            },
            "@example/orders": { kind: "domain" },
            "@example/tools": { kind: "tooling" },
          }),
        ),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("apps/*", "packages/*", "apps/api/tools"),
          "apps/api/package.json": pkg("@example/api"),
          "apps/api/src/index.ts": "export const index = 1;\n",
          "apps/api/src/handlers/orders.ts": "export const orders = 1;\n",
          "apps/api/src/handlers/deep/refunds.ts": "export const refunds = 1;\n",
          "apps/api/src/runtime/layer.ts": "export const layer = 1;\n",
          "apps/api/src/util.ts": "export const util = 1;\n",
          "apps/api/vite.config.ts": "export default {};\n",
          "apps/api/src/util.test.ts": Array.join(
            [
              'import { expect, test } from "bun:test";',
              'test("util", () => {',
              "  expect(1).toBe(1);",
              "});",
              "",
            ],
            "\n",
          ),
          "apps/api/tools/package.json": pkg("@example/tools"),
          "apps/api/tools/src/gen.ts": "export const gen = 1;\n",
          "packages/orders/package.json": pkg("@example/orders"),
          "packages/orders/src/anything.ts": "export const anything = 1;\n",
        },
      },
      (all) => {
        const diags = Array.filter(all, (diag) => diag.code === "starship(allowed-paths)");
        const hits = ruleHits(diags, "starship(allowed-paths)");
        expect(hits.get("apps/api/src/util.ts")).toBe(1);
        expect(hits.get("apps/api/vite.config.ts")).toBe(1);
        expect(hits.size).toBe(2);
        const message = Option.getOrUndefined(
          Array.findFirst(diags, (diag) => diag.filename === "apps/api/src/util.ts"),
        )?.message;
        expect(message).toContain(
          "src/util.ts is outside the allowedPaths of @example/api: src/index.ts, src/handlers/**, src/runtime",
        );
        expect(message).toContain("(run `starship explain starship/allowed-paths`)");
      },
    ),
  );

  test(
    "validator-not-function refuses a raw function as a createServerFn validator and allows a Standard Schema",
    linted(
      {
        config: baseConfig(),
        files: {
          "tsconfig.json": TSCONFIG,
          "fns.ts": Array.join(
            [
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
            ],
            "\n",
          ),
        },
      },
      (all) => {
        const diags = Array.filter(all, (diag) => diag.code === "starship(validator-not-function)");
        expect(diags).toHaveLength(3);
        expect(diags[0]?.message).toContain("Pass a Standard Schema to `.inputValidator`");
        expect(diags[0]?.message).toContain(
          "(run `starship explain starship/validator-not-function`)",
        );
      },
    ),
  );

  test(
    "leaves no-ambient-env off, and external-imports and boundary-imports silent on an ORM, until starship.config.ts and the host configure them",
    linted(
      {
        config: starshipConfig(CORE_ONLY({ "@example/orders": { kind: "domain" } })),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*"),
          "packages/orders/package.json": pkg("@example/orders"),
          "packages/orders/index.ts": Array.join(
            [
              'import { drizzle } from "drizzle-orm";',
              'import { env } from "node:process";',
              "export const value = [drizzle, env, process.env.CI];",
              "",
            ],
            "\n",
          ),
        },
      },
      (diags) => {
        const codes = new Set(Array.map(diags, (diag) => diag.code));
        for (const code of [
          "starship(external-imports)",
          "starship(no-ambient-env)",
          "starship(boundary-imports)",
        ]) {
          expect(codes.has(code), code).toBe(false);
        }
      },
    ),
  );

  test(
    "external-imports bans host-listed packages and scope globs in the workspaces a selector picks",
    linted(
      {
        config: starshipConfig(
          CORE_ONLY({
            "@example/orders": { kind: "domain" },
            "@example/stripe": { kind: "vendor" },
            "@example/model": { kind: "shared" },
            "@example/api": { kind: "service" },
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
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*", "apps/*"),
          "packages/orders/package.json": pkg("@example/orders"),
          "packages/orders/react.ts": 'export { useState } from "react";\n',
          "packages/orders/router.ts":
            'export const load = () => import("@tanstack/react-router");\n',
          "packages/orders/form.ts": 'export { useForm } from "react-hook-form";\n',
          "packages/orders/orders.test.ts": 'export { useState } from "react";\n',
          "packages/stripe/package.json": pkg("@example/stripe"),
          "packages/stripe/react.ts": 'export { useState } from "react";\n',
          "packages/model/package.json": pkg("@example/model"),
          "packages/model/orm.ts": 'export { table } from "orm/pg";\n',
          "packages/model/model.test.ts": 'export { table } from "orm";\n',
          "apps/api/package.json": pkg("@example/api"),
          "apps/api/react.ts": 'export { useState } from "react";\n',
        },
      },
      (all) => {
        const diags = Array.filter(all, (diag) => diag.code === "starship(external-imports)");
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
          "packages/orders/form.ts",
          "packages/model/model.test.ts",
          "apps/api/react.ts",
        ]) {
          expect(hits.has(file), `expected no external-imports violation in ${file}`).toBe(false);
        }
        expect(
          Option.getOrUndefined(
            Array.findFirst(diags, (diag) => diag.filename === "packages/orders/react.ts"),
          )?.message,
        ).toContain(
          '@example/orders (domain) must not import "react": domains stay transport-neutral.',
        );
      },
    ),
  );

  test(
    "external-imports matches node: and bun: modules by pattern, so node:* bans every node: module but never a bare builtin name",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              "@example/orders": { kind: "domain" },
              "@example/api": { kind: "service" },
            },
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
        files: {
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
        },
      },
      (all) => {
        const diags = Array.filter(all, (diag) => diag.code === "starship(external-imports)");
        expect(Record.fromEntries(ruleHits(diags, "starship(external-imports)"))).toEqual({
          "packages/orders/fs.ts": 1,
          "packages/orders/promises.ts": 1,
          "packages/orders/harness.ts": 1,
          "packages/orders/orders.test.ts": 1,
        });
        expect(
          Option.getOrUndefined(
            Array.findFirst(diags, (diag) => diag.filename === "packages/orders/harness.ts"),
          )?.message,
        ).toContain(
          '@example/orders (domain) must not import "bun:test": tests use @example/testing.',
        );
      },
    ),
  );

  test(
    "no-ambient-env refuses every ambient env spelling outside the ambientEnv pack's allowed workspaces and tests, including declared env modules",
    linted(
      {
        config: starshipConfig({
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
              allowPaths: ["packages/orders/standalone.mjs"],
              envModules: [{ source: "cloudflare:workers", imports: ["env"] }],
            },
          ],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*"),
          "packages/orders/package.json": pkg("@example/orders"),
          "packages/orders/process.ts": "export const a = process.env.CI;\n",
          "packages/orders/computed.ts": 'export const a = process["env"];\n',
          "packages/orders/bun.ts": "export const b = Bun.env.CI;\n",
          "packages/orders/deno.ts": Array.join(
            ["declare const Deno: { readonly env: unknown };", "export const c = Deno.env;", ""],
            "\n",
          ),
          "packages/orders/meta.ts": "export const d = import.meta.env;\n",
          "packages/orders/global.ts": "export const e = globalThis.process.env;\n",
          "packages/orders/destructure.ts": "const { env } = process;\nexport { env };\n",
          "packages/orders/node.ts": 'import { env } from "node:process";\nexport { env };\n',
          "packages/orders/default.ts":
            'import proc from "node:process";\nexport const f = proc.env;\n',
          "packages/orders/worker.ts":
            'import { env } from "cloudflare:workers";\nexport { env };\n',
          "packages/orders/namespace.ts":
            'import * as cf from "cloudflare:workers";\nexport const g = cf.env;\n',
          "packages/orders/reexport.ts": 'export { env } from "cloudflare:workers";\n',
          "packages/orders/clean.ts": Array.join(
            [
              "const settings = { env: 1 };",
              "export const h = settings.env;",
              'export { waitUntil } from "cloudflare:workers";',
              "",
            ],
            "\n",
          ),
          "packages/orders/orders.test.ts": "export const t = process.env.CI;\n",
          "packages/orders/standalone.mjs": "export const standalone = process.env.CI;\n",
          "packages/host/package.json": pkg("@example/host"),
          "packages/host/env.ts": 'export { env } from "cloudflare:workers";\n',
          "packages/tools/package.json": pkg("@example/tools"),
          "packages/tools/env.ts": "export const ci = process.env.CI;\n",
        },
      },
      (diags) => {
        const hits = ruleHits(diags, "starship(no-ambient-env)");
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
          "packages/orders/standalone.mjs",
          "packages/host/env.ts",
          "packages/tools/env.ts",
        ]) {
          expect(hits.has(file), `expected no env read in ${file}`).toBe(false);
        }
      },
    ),
  );

  const commented = Array.join(
    [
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
    ],
    "\n",
  );

  test(
    "file-size counts lines of code against the last fileSize budget that matches, skips tests and unbudgeted files, and yields to host overrides and sunset waivers",
    linted(
      {
        config: starshipConfig(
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
        files: {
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
        },
      },
      (all) => {
        const diags = Array.filter(all, (diag) => diag.code === "starship(file-size)");
        const hits = ruleHits(diags, "starship(file-size)");
        expect(hits.get("apps/web/src/index.ts")).toBe(1);
        expect(hits.get("apps/web/src/big.ts")).toBe(1);
        expect(hits.get("apps/web/src/dense.ts")).toBe(1);
        expect(hits.size).toBe(3);
        const message = Option.getOrUndefined(
          Array.findFirst(diags, (diag) => diag.filename === "apps/web/src/dense.ts"),
        )?.message;
        expect(message).toContain(
          "apps/web/src/dense.ts has 7 lines of code, over its 6-line budget.",
        );
        expect(message).toContain(
          "budget. [care] Split the module along its domain nouns, one concept or Context.Service per file, named after what it owns.",
        );
        expect(message).toContain("(run `starship explain starship/file-size`)");
        expect(
          Option.getOrUndefined(
            Array.findFirst(diags, (diag) => diag.filename === "apps/web/src/index.ts"),
          )?.message,
        ).toContain("has 4 lines of code, over its 3-line budget.");
      },
    ),
  );

  const shapes = Array.join(
    [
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
    ],
    "\n",
  );
  const widget = Array.join(
    [
      "declare function useThing(): number;",
      "export function Widget({ on }: { readonly on: boolean }): null {",
      "  if (on) {",
      "    useThing();",
      "  }",
      "  return null;",
      "}",
      "",
    ],
    "\n",
  );

  test(
    "react hook rules check ui workspaces, with or without a ui boundary, and .tsx files only, so an Effect Service.use call in a backend package passes",
    linted(
      {
        config: starshipConfig(
          CORE_ONLY({
            "@acme/orders": { kind: "domain" },
            "@acme/api": { kind: "service" },
            "@acme/web": { kind: "ui", ui: { serverPaths: ["src/server"], allowServer: [] } },
            "@acme/spa": { kind: "ui" },
          }),
        ),
        files: {
          "package.json": ROOT("packages/*", "apps/*"),
          "packages/orders/package.json": pkg("@acme/orders"),
          "apps/web/package.json": pkg("@acme/web"),
          "apps/api/package.json": pkg("@acme/api"),
          "tsconfig.json": Result.getOrThrow(
            Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
              compilerOptions: {
                target: "es2024",
                lib: ["es2024", "dom"],
                module: "preserve",
                strict: true,
                jsx: "react-jsx",
              },
            }),
          ),
          "packages/orders/src/payouts.ts": shapes,
          "apps/api/src/payouts.ts": shapes,
          "apps/web/src/ui/payouts.ts": shapes,
          "apps/spa/package.json": pkg("@acme/spa"),
          "apps/spa/src/payouts.ts": shapes,
          "apps/api/src/widget.tsx": widget,
        },
      },
      (diags) => {
        const hits = ruleHits(diags, "react-hooks(rules-of-hooks)");
        expect(hits.get("packages/orders/src/payouts.ts")).toBeUndefined();
        expect(hits.get("apps/api/src/payouts.ts")).toBeUndefined();
        expect(hits.get("apps/web/src/ui/payouts.ts")).toBe(3);
        expect(hits.get("apps/spa/src/payouts.ts")).toBe(3);
        expect(hits.get("apps/api/src/widget.tsx")).toBe(1);
      },
    ),
  );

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

  test(
    "no-junk-drawer-files refuses grab-bag module names and numbered part splits, and allows domain names that end in digits, declaration files, and tests",
    linted(
      {
        config: baseConfig(),
        files: {
          "tsconfig.json": TSCONFIG,
          ...Record.fromEntries(
            Array.map([...flagged, ...allowed], (file) => [file, "export const value = 1;\n"]),
          ),
        },
      },
      (all) => {
        const diags = Array.filter(all, (diag) => diag.code === "starship(no-junk-drawer-files)");
        expect(
          Array.sort(
            Array.map(diags, (diag) => diag.filename),
            Order.make<string>((a, b) => String.localeCompare(b)(a)),
          ),
        ).toEqual(
          Array.sort(
            flagged,
            Order.make<string>((a, b) => String.localeCompare(b)(a)),
          ),
        );
        const message = Option.getOrUndefined(
          Array.findFirst(diags, (diag) => diag.filename === "src/utils.tsx"),
        )?.message;
        expect(message).toBe(
          '"utils.tsx" names a grab bag, not the concept it owns. [care] Move each export to a module named after the concept it owns, such as invoice.ts, refund-policy.ts, or http-client.ts, keep each type beside the code that produces it, and delete the grab bag. (run `starship explain starship/no-junk-drawer-files`)',
        );
      },
    ),
  );

  const declarations = Array.join(
    [
      "export interface Order { readonly id: string }",
      "export type Refund = { readonly id: string };",
      "declare global {",
      "  namespace Cloudflare {",
      "    interface Env { readonly ORIGIN: string }",
      "  }",
      "}",
      "",
    ],
    "\n",
  );

  test(
    "flags an interface outside declare global, and a host override of the native rule keeps interface in its files",
    linted(
      {
        config: starshipConfig(CORE_ONLY({}), {
          overrides: [
            {
              files: ["src/env.ts"],
              rules: { "typescript/consistent-type-definitions": "off" },
            },
          ],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "src/orders.ts": declarations,
          "src/env.ts": declarations,
        },
      },
      (diags) => {
        expect(hitsFrom(diags, "starship(consistent-type-definitions)")).toEqual({
          "src/orders.ts": 1,
        });
        expect(hitsFrom(diags, "typescript(consistent-type-definitions)")).toEqual({});
      },
    ),
  );

  test(
    "appends host overrides after the built-in ones so a path can switch a rule off without losing test integrity",
    linted(
      {
        config: starshipConfig(CORE_ONLY({}), {
          lintOverrides: [
            { files: ["legacy", "legacy/**"], rules: { "starship/no-prose-comments": "off" } },
          ],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "legacy/old.ts": "// legacy note\nexport const label = 1;\n",
          "src/new.ts": "// fresh note\nexport const label = 1;\n",
          "legacy/old.test.ts":
            'import { mock } from "bun:test";\nmock.module("./old.ts", () => ({}));\n',
        },
      },
      (diags) => {
        const prose = ruleHits(diags, "starship(no-prose-comments)");
        expect(prose.has("legacy/old.ts")).toBe(false);
        expect(prose.get("src/new.ts")).toBe(1);
        expect(ruleHits(diags, "starship(no-module-mock)").get("legacy/old.test.ts")).toBe(1);
      },
    ),
  );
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
  const parsed: unknown = Result.getOrThrow(
    Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(proc.stdout.toString()),
  );
  return Result.getOrThrow(Schema.decodeUnknownResult(DoctorReport)(parsed)).rules;
}

function ruleNames(config: OxlintConfig): ReadonlyArray<string> {
  return [
    ...new Set([
      ...Record.keys(config.rules ?? {}),
      ...Array.flatMap(config.overrides ?? [], (override) => Record.keys(override.rules ?? {})),
    ]),
  ];
}

function enabledRuleNames(config: OxlintConfig): ReadonlySet<string> {
  const entries = [
    ...Record.toEntries(config.rules ?? {}),
    ...Array.flatMap(config.overrides ?? [], (override) => Record.toEntries(override.rules ?? {})),
  ];
  return new Set(
    Array.flatMap(entries, ([name, entry]) => (isOffLevel(levelOf(entry)) ? [] : [name])),
  );
}

const bucketed = (names: ReadonlyArray<string>, bucket: ReadonlySet<string>) =>
  Array.filter(names, (name) => bucket.has(name));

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
      const dir = scratchProject(LAYER_FILES);
      const built = toOxlintConfig(Starship.define(layerConfig(packs)), { root: dir });
      writeFileSync(
        join(dir, ".oxlintrc.json"),
        Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(built)),
      );
      const ran = doctorRules(dir, built.options?.typeAware !== false);
      const label = Array.join(
        Array.map(packs, (pack) => pack.pack),
        "+",
      );
      expect(ran.not_run, label).toEqual([]);
      expect(ran.native.length + Record.values(ran.javascript).flat().length, label).toBe(
        enabledRuleNames(built).size,
      );
    }
  });

  test(
    "boundaries-only lint reports nothing for bug, style, or test-integrity code, holds none of their rules, and skips type information",
    linted(
      {
        config: starshipConfig(layerConfig([Starship.boundaries()])),
        files: {
          "package.json": ROOT(),
          "tsconfig.json": TSCONFIG,
          "src/sloppy.ts": Array.join(
            [
              "// a prose comment",
              "export interface Order { readonly id: any }",
              "var count = [1][[1].length - 1];",
              "debugger;",
              "export const total = count == 1;",
              "",
            ],
            "\n",
          ),
          "src/sloppy.test.ts": 'import { test } from "bun:test";\ntest.only("x", () => {});\n',
        },
      },
      (diags) => {
        expect(diags).toEqual([]);

        const built = builtFor([Starship.boundaries()]);
        const names = ruleNames(built);
        expect(bucketed(names, new Set([...BUG_RULES, ...STYLE_RULES, ...TESTING_RULES]))).toEqual(
          [],
        );
        expect(names).not.toContain("starship/no-prose-comments");
        expect(built.categories).toEqual({ correctness: "off" });
        expect(built.options?.typeAware).toBe(false);
        expect(built.plugins).toEqual([]);
        expect(
          Array.map(built.jsPlugins ?? [], (plugin) =>
            typeof plugin === "string" ? plugin : plugin.name,
          ),
        ).toEqual(["starship"]);
      },
    ),
  );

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

  test("testing keeps every test rule but no-vitest, no-only-tests included, in the test-file overrides, turns no-vitest on for every file, loads no Vitest plugin, puts the Starship test rules on testkits too, and adds testBlocks to the Effect test blocks", () => {
    const built = builtFor([Starship.boundaries(), Starship.testing({ testBlocks: ["it.prop"] })]);
    expect(bucketed(Record.keys(built.rules ?? {}), TESTING_RULES)).toEqual(["starship/no-vitest"]);
    expect(built.plugins).not.toContain("vitest");
    const tests = Array.filter(built.overrides ?? [], (override) =>
      Array.every(TEST_FILES, (glob) => override.files.includes(glob)),
    );
    expect(tests).toHaveLength(2);
    expect(
      bucketed(
        Array.flatMap(tests, (override) => Record.keys(override.rules ?? {})),
        TESTING_RULES,
      ),
    ).toHaveLength(TESTING_RULES.size - 1);
    const runner = Option.getOrUndefined(
      Array.findFirst(tests, (override) => !override.files.includes(TESTKIT_FILES_GLOB)),
    );
    const support = Option.getOrUndefined(
      Array.findFirst(tests, (override) =>
        Array.every(TEST_SUPPORT_FILES, (glob) => override.files.includes(glob)),
      ),
    );
    expect(
      Array.sort(
        Record.keys(support?.rules ?? {}),
        Order.make<string>((a, b) => String.localeCompare(b)(a)),
      ),
    ).toEqual([
      "starship/no-dom-render-tests",
      "starship/no-inline-lint-disable-in-tests",
      "starship/no-module-mock",
      "starship/no-real-timers-in-tests",
      "starship/no-snapshot-tests",
      "starship/no-source-reads-in-tests",
      "starship/no-test-doubles",
    ]);
    expect(runner?.rules?.["bun:test/expect-expect"]).toEqual([
      "error",
      { additionalTestBlockFunctions: ["it.effect", "it.scoped", "it.live", "it.prop"] },
    ]);
  });

  test(
    "prose exclude switches no-prose-comments off under each excluded path, and comments false leaves the rule out",
    linted(
      {
        config: starshipConfig(
          layerConfig([Starship.boundaries(), Starship.prose({ exclude: ["legacy"] })]),
        ),
        files: {
          "package.json": ROOT(),
          "tsconfig.json": TSCONFIG,
          "legacy/old.ts": "// legacy note\nexport const a = 1;\n",
          "legacy/deep/older.ts": "// legacy note\nexport const b = 1;\n",
          "src/new.ts": "// fresh note\nexport const c = 1;\n",
        },
      },
      (diags) => {
        expect(Record.fromEntries(ruleHits(diags, "starship(no-prose-comments)"))).toEqual({
          "src/new.ts": 1,
        });

        const silent = builtFor([Starship.boundaries(), Starship.prose({ comments: false })]);
        expect(ruleNames(silent)).not.toContain("starship/no-prose-comments");
      },
    ),
  );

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
    const tests = Option.getOrUndefined(
      Array.findFirst(blocks.overrides ?? [], (override) =>
        Array.every(TEST_FILES, (glob) => override.files.includes(glob)),
      ),
    );
    expect(tests?.rules?.["bun:test/expect-expect"]).toEqual([
      "error",
      { additionalTestBlockFunctions: ["it.effect", "it.scoped", "it.live", "it.prop"] },
    ]);
  });
});

const DB_IMPORT = lines('import { DbClient } from "@example/db";', "export const db = DbClient;");

const PURE = lines("export const total = (a: number): number => a + 1;");

const dnsImport = (specifier: string): string =>
  lines(`import { resolveTxt } from "${specifier}";`, "export const records = resolveTxt;");
const DNS_TYPE = lines('import type { MxRecord } from "node:dns";', "export type Mx = MxRecord;");

describe("I/O walls", () => {
  test(
    "io-imports keeps database imports in src/repo/ and HTTP in src/http/ of domain and vendor packages, keeps shared packages free of I/O, and passes type-only imports, HttpApi declarations, and bound fetch ports",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              "@example/orders": { kind: "domain" },
              "@example/stripe": { kind: "vendor" },
              "@example/model": { kind: "shared" },
              "@example/db": { kind: "platform" },
              "@example/api": { kind: "service" },
            },
          },
          packs: [
            { pack: "core" },
            { pack: "database", package: "@example/db", banOrmInShells: ["orm"] },
            { pack: "ioWalls", httpPackages: ["@example/http"] },
          ],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*", "apps/*"),
          "packages/db/package.json": pkg("@example/db"),
          "packages/db/src/client.ts": lines(
            'import { Pool } from "pg";',
            "export const pool = Pool;",
          ),
          "packages/orders/package.json": pkg("@example/orders"),
          "packages/orders/src/accounts.ts": DB_IMPORT,
          "packages/orders/src/orm.ts": lines(
            'import { table } from "orm/pg";',
            "export const t = table;",
          ),
          "packages/orders/src/types-only.ts": lines(
            'import type { Row } from "@example/db/schema/orders";',
            'import { type Other } from "drizzle-orm";',
            'export type { Pool } from "pg";',
            "export type Both = Row | Other;",
          ),
          "packages/orders/src/repo/accounts.ts": lines(
            'import { DbClient } from "@example/db";',
            'import { eq } from "drizzle-orm";',
            "export const db = [DbClient, eq];",
          ),
          "packages/orders/src/reexport.ts": 'export { sql } from "drizzle-orm";\n',
          "packages/orders/src/star.ts": 'export * from "pg";\n',
          "packages/orders/src/dynamic.ts": 'export const load = () => import("@effect/sql-pg");\n',
          "packages/orders/src/client.ts": lines(
            'import { HttpClient } from "effect/unstable/http";',
            "export const client = HttpClient;",
          ),
          "packages/orders/src/api.ts": lines(
            'import { HttpApiGroup } from "effect/unstable/httpapi";',
            'import { group } from "effect/http-api";',
            "export const api = [HttpApiGroup, group];",
          ),
          "packages/orders/src/fetcher.ts":
            'export const get = () => fetch("https://example.com");\n',
          "packages/orders/src/global.ts":
            'export const get = () => globalThis.fetch("https://x");\n',
          "packages/orders/src/port.ts": lines(
            "export const get = (fetch: (url: string) => void) => fetch('https://example.com');",
          ),
          "packages/orders/src/socket.ts": 'export const open = () => new WebSocket("wss://x");\n',
          "packages/orders/src/typed.ts": lines(
            "export type Socket = WebSocket;",
            "export type Fetch = typeof fetch;",
            "export const settings = { fetch: 1 };",
          ),
          "packages/orders/src/http/client.ts": lines(
            'import { HttpClient } from "effect/unstable/http";',
            "export const client = HttpClient;",
          ),
          "packages/orders/src/http/db.ts": DB_IMPORT,
          "packages/orders/src/fs.ts": lines(
            'import { readFileSync } from "node:fs";',
            "export const read = readFileSync;",
          ),
          "packages/orders/src/orders.test.ts": DB_IMPORT,
          "packages/orders/src/world.testkit.ts": DB_IMPORT,
          "packages/stripe/package.json": pkg("@example/stripe"),
          "packages/stripe/src/sdk.ts": lines(
            'import axios from "axios";',
            "export const a = axios;",
          ),
          "packages/stripe/src/platform.ts": lines(
            'import { NodeHttpClient } from "@effect/platform-node";',
            'import * as Fetch from "@effect/platform/FetchHttpClient";',
            "export const clients = [NodeHttpClient, Fetch];",
          ),
          "packages/stripe/src/declarations.ts": lines(
            'import { HttpApi } from "@effect/platform";',
            'import * as Group from "@effect/platform/HttpApiGroup";',
            "export const api = [HttpApi, Group];",
          ),
          "packages/stripe/src/own-http.ts": lines(
            'import { send } from "@example/http/client";',
            "export const s = send;",
          ),
          "packages/model/package.json": pkg("@example/model"),
          "packages/model/src/index.ts": lines(
            'import { readFileSync } from "node:fs";',
            "export const read = readFileSync;",
          ),
          "packages/model/src/bun.ts": 'export { file } from "bun";\n',
          "packages/model/src/cf.ts": lines(
            'import { env } from "cloudflare:workers";',
            "export const e = env;",
          ),
          "packages/model/src/db.ts": 'export type { Row } from "@example/db";\n',
          "packages/model/src/schema.ts": lines(
            'import { HttpApiEndpoint } from "effect/unstable/httpapi";',
            "export const endpoint = HttpApiEndpoint;",
          ),
          "packages/model/src/http.ts": 'export const get = () => fetch("https://x");\n',
          "apps/api/package.json": pkg("@example/api"),
          "apps/api/src/main.ts": lines(
            'import { Pool } from "pg";',
            "export const main = [Pool, fetch];",
          ),
        },
      },
      (all) => {
        const diags = Array.filter(all, (diag) => diag.code === "starship(io-imports)");
        expect(Record.fromEntries(ruleHits(diags, "starship(io-imports)"))).toEqual({
          "packages/orders/src/accounts.ts": 1,
          "packages/orders/src/orm.ts": 1,
          "packages/orders/src/reexport.ts": 1,
          "packages/orders/src/star.ts": 1,
          "packages/orders/src/dynamic.ts": 1,
          "packages/orders/src/client.ts": 1,
          "packages/orders/src/fetcher.ts": 1,
          "packages/orders/src/global.ts": 1,
          "packages/orders/src/socket.ts": 1,
          "packages/orders/src/http/db.ts": 1,
          "packages/stripe/src/sdk.ts": 1,
          "packages/stripe/src/platform.ts": 2,
          "packages/stripe/src/own-http.ts": 1,
          "packages/model/src/index.ts": 1,
          "packages/model/src/bun.ts": 1,
          "packages/model/src/cf.ts": 1,
          "packages/model/src/http.ts": 1,
        });
        const messageOf = (file: string): string | undefined =>
          Option.getOrUndefined(Array.findFirst(diags, (diag) => diag.filename === file))?.message;
        expect(messageOf("packages/orders/src/accounts.ts")).toContain(
          'packages/orders/src/accounts.ts reaches the database ("@example/db"); in @example/orders (domain) only src/repo/** opens it.',
        );
        expect(messageOf("packages/orders/src/fetcher.ts")).toContain(
          "packages/orders/src/fetcher.ts reaches HTTP (`fetch`); in @example/orders (domain) only src/http/** calls it.",
        );
        expect(messageOf("packages/model/src/index.ts")).toContain(
          "@example/model (shared) must not reach other I/O",
        );
        expect(messageOf("packages/model/src/index.ts")).toContain(
          "(run `starship explain starship/io-imports`)",
        );
      },
    ),
  );

  test(
    "io-imports resolves fetch, globalThis, and Bun through the lexical scope chain, catches destructured globals, and counts HttpApiClient as HTTP while HttpApi declarations pass",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              "@example/orders": { kind: "domain" },
              "@example/model": { kind: "shared" },
            },
          },
          packs: [{ pack: "core" }, { pack: "ioWalls" }],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*"),
          "packages/orders/package.json": pkg("@example/orders"),
          "packages/orders/src/sibling.ts": lines(
            "type F = (url: string) => void;",
            'export const a = (fetch: F) => fetch("x");',
            'export const b = () => fetch("https://real");',
          ),
          "packages/orders/src/port-only.ts": lines(
            "type F = (url: string) => void;",
            'export const a = (fetch: F) => fetch("x");',
          ),
          "packages/orders/src/block.ts": lines(
            "type F = (url: string) => void;",
            "export function go(f: F): void {",
            "  {",
            "    const fetch = f;",
            '    fetch("x");',
            "  }",
            '  fetch("https://real");',
            "}",
          ),
          "packages/orders/src/shadowed.ts": lines(
            "type F = (url: string) => void;",
            "export function hoisted(f: F, on: boolean): void {",
            "  if (on) {",
            "    var fetch = f;",
            "  }",
            '  fetch("x");',
            "}",
            "export function caught(): void {",
            "  try {",
            '    throw new Error("x");',
            "  } catch (fetch) {",
            "    void fetch;",
            "  }",
            "}",
            "export class Gateway {",
            "  constructor(private readonly fetch: F) {}",
            "  get(): void {",
            '    this.fetch("x");',
            "  }",
            "}",
            'export const local = (globalThis: { fetch: F }) => globalThis.fetch("x");',
            "export const fromLocal = (window: { fetch: F }) => {",
            "  const { fetch } = window;",
            '  fetch("x");',
            "};",
          ),
          "packages/orders/src/destructured.ts": lines(
            "const { fetch } = globalThis;",
            "const { fetch: get } = window;",
            'export const both = [fetch("x"), get("y")];',
          ),
          "packages/orders/src/api-client.ts": lines(
            'import { HttpApiClient } from "effect/unstable/httpapi";',
            "export const client = HttpApiClient;",
          ),
          "packages/orders/src/platform-client.ts": lines(
            'import * as Client from "@effect/platform/HttpApiClient";',
            'import { HttpApiClient } from "@effect/platform";',
            "export const clients = [Client, HttpApiClient];",
          ),
          "packages/orders/src/api-client-module.ts": lines(
            'import * as Client from "effect/http-api/HttpApiClient";',
            "export const client = Client;",
          ),
          "packages/model/package.json": pkg("@example/model"),
          "packages/model/src/spawn.ts": lines(
            "const { spawn } = Bun;",
            'export const run = () => spawn(["ls"]);',
          ),
          "packages/model/src/api.ts": lines(
            'import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";',
            'import { HttpApi, HttpApiError, HttpApiSchema } from "effect/unstable/httpapi";',
            "export const api = [HttpApiEndpoint, HttpApiGroup, HttpApi, HttpApiError, HttpApiSchema];",
          ),
        },
      },
      (all) => {
        const diags = Array.filter(all, (diag) => diag.code === "starship(io-imports)");
        expect(hitsFrom(diags, "starship(io-imports)")).toEqual({
          "packages/orders/src/sibling.ts": 1,
          "packages/orders/src/block.ts": 1,
          "packages/orders/src/destructured.ts": 2,
          "packages/orders/src/api-client.ts": 1,
          "packages/orders/src/platform-client.ts": 2,
          "packages/orders/src/api-client-module.ts": 1,
          "packages/model/src/spawn.ts": 1,
        });
        const messagesOf = (file: string): ReadonlyArray<string> =>
          Array.map(
            Array.filter(diags, (diag) => diag.filename === file),
            (diag) => diag.message,
          );
        expect(Array.join(messagesOf("packages/orders/src/destructured.ts"), "\n")).toContain(
          "reaches HTTP (`globalThis.fetch`)",
        );
        expect(Array.join(messagesOf("packages/orders/src/destructured.ts"), "\n")).toContain(
          "reaches HTTP (`window.fetch`)",
        );
        expect(messagesOf("packages/model/src/spawn.ts")[0]).toContain(
          "@example/model (shared) must not reach other I/O (`Bun.spawn` in packages/model/src/spawn.ts)",
        );
        expect(messagesOf("packages/orders/src/api-client.ts")[0]).toContain(
          'reaches HTTP ("effect/unstable/httpapi")',
        );
      },
    ),
  );

  const files = {
    "packages/orders/src/repo/orders.ts": DB_IMPORT,
    "packages/orders/src/repo/pure.ts": PURE,
    "packages/orders/src/repo/typed.ts": 'export type { Row } from "@example/db";\n',
    "packages/orders/src/repo/reexport.ts": 'export { DbClient } from "@example/db";\n',
    "packages/orders/src/repo/busy.ts": lines(
      DB_IMPORT,
      "export function pick(a: number): number {",
      "  if (a > 1) {",
      "    return 1;",
      "  }",
      "  return a > 2 && a < 9 ? 2 : 3;",
      "}",
    ),
    "packages/orders/src/repo/wide.ts": lines(
      DB_IMPORT,
      "export const flag = Math.random() > 0.5 ? 1 : 0;",
      "export const a = (x: number) => (x > 0 ? 1 : x < 0 ? -1 : 0);",
      "export const b = (x: number) => (x > 0 ? 1 : x < 0 ? -1 : 0);",
      "export const c = (x: boolean, y: boolean) => x && y;",
      "export const d = (x?: number) => x ?? 0;",
    ),
    "packages/stripe/src/http/client.ts": lines(
      'import { HttpClient } from "effect/unstable/http";',
      "export const client = HttpClient;",
    ),
    "packages/stripe/src/http/fetcher.ts": 'export const get = () => globalThis.fetch("x");\n',
    "packages/stripe/src/http/parse.ts": PURE,
    "packages/stripe/src/http/database.ts": DB_IMPORT,
  };

  test(
    "adapter-io and adapter-branches hold domain and vendor adapters to real I/O and to the ioWalls caps, skip tests, testkits, apps, and shared packages, and agree with evaluateAdapterLocks",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              "@example/orders": { kind: "domain" },
              "@example/stripe": { kind: "vendor" },
              "@example/model": { kind: "shared" },
              "@example/db": { kind: "platform" },
              "@example/api": { kind: "service" },
            },
          },
          packs: [
            { pack: "core" },
            { pack: "database", package: "@example/db" },
            { pack: "ioWalls", adapters: { maxBranches: 2, maxFileBranches: 4 } },
          ],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*", "apps/*"),
          "packages/db/package.json": pkg("@example/db"),
          "packages/orders/package.json": pkg("@example/orders"),
          "packages/stripe/package.json": pkg("@example/stripe"),
          "packages/model/package.json": pkg("@example/model"),
          "apps/api/package.json": pkg("@example/api"),
          ...files,
          "packages/stripe/src/http/client.test.ts": PURE,
          "packages/stripe/src/http/world.testkit.ts": PURE,
          "packages/model/src/http/pure.ts": PURE,
          "apps/api/src/repo/pure.ts": PURE,
        },
      },
      (diags) => {
        const io = hitsFrom(diags, "starship(adapter-io)");
        const branches = hitsFrom(diags, "starship(adapter-branches)");
        expect(io).toEqual({
          "packages/orders/src/repo/pure.ts": 1,
          "packages/orders/src/repo/typed.ts": 1,
          "packages/stripe/src/http/parse.ts": 1,
          "packages/stripe/src/http/database.ts": 1,
        });
        expect(branches).toEqual({
          "packages/orders/src/repo/busy.ts": 1,
          "packages/orders/src/repo/wide.ts": 1,
        });
        const messages = Array.map(
          Array.filter(diags, (diag) => diag.code === "starship(adapter-branches)"),
          (diag) => diag.message,
        );
        expect(
          Array.some(messages, (message) =>
            String.includes(
              "`pick` in adapter packages/orders/src/repo/busy.ts has 3 branch points, over the 2-branch adapter budget.",
            )(message),
          ),
        ).toBe(true);
        expect(
          Array.some(messages, (message) =>
            String.includes(
              "Adapter packages/orders/src/repo/wide.ts has 6 branch points, over the 4-branch file budget.",
            )(message),
          ),
        ).toBe(true);
        expect(
          Option.getOrUndefined(
            Array.findFirst(diags, (diag) => diag.code === "starship(adapter-io)"),
          )?.message,
        ).toContain("(run `starship explain starship/adapter-io`)");

        const caps = { databasePackage: "@example/db", maxBranches: 2, maxFileBranches: 4 };
        for (const [path, source] of Record.toEntries(files)) {
          const relative = Array.join(String.split(path, "/").slice(2), "/");
          const flagged = io[path] !== undefined || branches[path] !== undefined;
          expect(evaluateAdapterLocks(source, relative, caps).passes, path).toBe(!flagged);
        }
      },
    ),
  );

  const VENDOR_IMPORT = lines(
    'import { Payments } from "@example/stripe";',
    "export const pay = Payments;",
  );
  const SDK_IMPORT = lines('import { Sdk } from "acme-sdk/client";', "export const sdk = Sdk;");

  test(
    "adapter-io accepts a src/http/ file that value-imports another vendor workspace or a listed SDK, and rejects type-only, self, domain, and unlisted SDK imports, pure code, and vendor imports in src/repo/",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              "@example/orders": { kind: "domain" },
              "@example/tickets": { kind: "domain" },
              "@example/stripe": { kind: "vendor" },
            },
          },
          packs: [{ pack: "core" }, { pack: "ioWalls", httpPackages: ["acme-sdk"] }],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*"),
          "packages/orders/package.json": pkg("@example/orders"),
          "packages/tickets/package.json": pkg("@example/tickets"),
          "packages/stripe/package.json": pkg("@example/stripe"),
          "packages/orders/src/http/pay.ts": VENDOR_IMPORT,
          "packages/orders/src/http/sdk.ts": SDK_IMPORT,
          "packages/orders/src/http/typed.ts": 'export type { Payments } from "@example/stripe";\n',
          "packages/orders/src/http/sibling.ts": lines(
            'import { Tickets } from "@example/tickets";',
            "export const tickets = Tickets;",
          ),
          "packages/orders/src/http/pure.ts": PURE,
          "packages/orders/src/http/other.ts": lines(
            'import { Sdk } from "other-sdk";',
            "export const sdk = Sdk;",
          ),
          "packages/orders/src/repo/pay.ts": VENDOR_IMPORT,
          "packages/stripe/src/http/self.ts": VENDOR_IMPORT,
          "packages/stripe/src/http/sdk.ts": SDK_IMPORT,
        },
      },
      (diags) => {
        expect(hitsFrom(diags, "starship(adapter-io)")).toEqual({
          "packages/orders/src/http/typed.ts": 1,
          "packages/orders/src/http/sibling.ts": 1,
          "packages/orders/src/http/pure.ts": 1,
          "packages/orders/src/http/other.ts": 1,
          "packages/orders/src/repo/pay.ts": 1,
          "packages/stripe/src/http/self.ts": 1,
        });
      },
    ),
  );

  test(
    "adapter-io accepts a src/http/ file that value-imports a listed subpath, and rejects its types and a sibling subpath",
    linted(
      {
        config: starshipConfig({
          workspaces: { packages: { "@example/orders": { kind: "domain" } } },
          packs: [
            { pack: "core" },
            { pack: "ioWalls", httpPackages: ["@acme/browser/driver/read"] },
          ],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*"),
          "packages/orders/package.json": pkg("@example/orders"),
          "packages/orders/src/http/value.ts":
            'export { read } from "@acme/browser/driver/read";\n',
          "packages/orders/src/http/below.ts":
            'export { read } from "@acme/browser/driver/read/sub";\n',
          "packages/orders/src/http/sibling.ts":
            'export { cart } from "@acme/browser/contracts";\n',
          "packages/orders/src/http/typed.ts": lines(
            'import type { Read } from "@acme/browser/driver/read";',
            "export const open = (read: Read) => read;",
          ),
          "packages/orders/src/http/inline.ts":
            'export const open = (read: import("@acme/browser/driver/read").Read) => read;\n',
        },
      },
      (diags) => {
        expect(hitsFrom(diags, "starship(adapter-io)")).toEqual({
          "packages/orders/src/http/sibling.ts": 1,
          "packages/orders/src/http/typed.ts": 1,
          "packages/orders/src/http/inline.ts": 1,
        });
      },
    ),
  );

  test(
    "DNS lookups are HTTP adapter I/O without the effect pack: adapter-io accepts them in src/http/ of domain and vendor packages, io-imports reports them everywhere else, and type-only imports carry no I/O",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              "@example/domains": { kind: "domain" },
              "@example/cloudflare": { kind: "vendor" },
              "@example/model": { kind: "shared" },
            },
          },
          packs: [{ pack: "core" }, { pack: "ioWalls" }],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*"),
          "packages/domains/package.json": pkg("@example/domains"),
          "packages/cloudflare/package.json": pkg("@example/cloudflare"),
          "packages/model/package.json": pkg("@example/model"),
          "packages/domains/src/http/dns.ts": dnsImport("node:dns"),
          "packages/domains/src/http/promises.ts": dnsImport("node:dns/promises"),
          "packages/domains/src/http/typed.ts": DNS_TYPE,
          "packages/domains/src/http/pure.ts": PURE,
          "packages/domains/src/repo/dns.ts": dnsImport("node:dns"),
          "packages/domains/src/verify.ts": dnsImport("node:dns"),
          "packages/domains/src/verify-promises.ts": dnsImport("node:dns/promises"),
          "packages/domains/src/record.ts": DNS_TYPE,
          "packages/cloudflare/src/http/dns.ts": dnsImport("node:dns"),
          "packages/cloudflare/src/http/promises.ts": dnsImport("node:dns/promises"),
          "packages/cloudflare/src/http/bare.ts": dnsImport("dns"),
          "packages/cloudflare/src/http/bare-promises.ts": dnsImport("dns/promises"),
          "packages/cloudflare/src/http/typed.ts": DNS_TYPE,
          "packages/cloudflare/src/lookup.ts": dnsImport("dns/promises"),
          "packages/model/src/lookup.ts": dnsImport("node:dns/promises"),
          "packages/model/src/bare.ts": dnsImport("dns"),
          "packages/model/src/record.ts": DNS_TYPE,
        },
      },
      (diags) => {
        expect(hitsFrom(diags, "starship(adapter-io)")).toEqual({
          "packages/domains/src/http/typed.ts": 1,
          "packages/domains/src/http/pure.ts": 1,
          "packages/domains/src/repo/dns.ts": 1,
          "packages/cloudflare/src/http/typed.ts": 1,
        });
        expect(hitsFrom(diags, "starship(io-imports)")).toEqual({
          "packages/domains/src/repo/dns.ts": 1,
          "packages/domains/src/verify.ts": 1,
          "packages/domains/src/verify-promises.ts": 1,
          "packages/cloudflare/src/lookup.ts": 1,
          "packages/model/src/lookup.ts": 1,
          "packages/model/src/bare.ts": 1,
        });
      },
    ),
  );

  test("evaluateAdapterLocks gates the strict-ownership exclusion on adapter paths, required I/O, and the default caps of 6 per function and 12 per file", () => {
    const sets = { databasePackage: "@example/db", httpPackages: ["@example/http"] };
    const branchy = (count: number): string =>
      lines(
        DB_IMPORT,
        "export function pick(a: number): number {",
        ...globalThis.Array.from(
          { length: count },
          (_, index) => `  if (a === ${index}) return ${index};`,
        ),
        "  return -1;",
        "}",
      );
    const spread = (functions: number): string =>
      lines(
        DB_IMPORT,
        ...globalThis.Array.from(
          { length: functions },
          (_, index) => `export const f${index} = (x: number) => (x > ${index} ? 1 : 0);`,
        ),
      );
    expect(evaluateAdapterLocks(DB_IMPORT, "src/repo/orders.ts", sets)).toEqual({
      adapter: "repo",
      passesB1: true,
      passesB2: true,
      passes: true,
    });
    expect(evaluateAdapterLocks(PURE, "src/repo/pure.ts", sets)).toEqual({
      adapter: "repo",
      passesB1: false,
      passesB2: true,
      passes: false,
    });
    expect(evaluateAdapterLocks(DB_IMPORT, "src/http/db.ts", sets).passesB1).toBe(false);
    expect(
      evaluateAdapterLocks('export const get = () => fetch("x");\n', "src/http/get.ts", sets)
        .passes,
    ).toBe(true);
    expect(
      evaluateAdapterLocks(
        'import { send } from "@example/http";\nexport const s = send;\n',
        "src/http/own.ts",
        sets,
      ).passes,
    ).toBe(true);
    expect(evaluateAdapterLocks(branchy(6), "src/repo/six.ts", sets).passesB2).toBe(true);
    expect(evaluateAdapterLocks(branchy(7), "src/repo/seven.ts", sets).passesB2).toBe(false);
    expect(evaluateAdapterLocks(spread(12), "src/repo/twelve.ts", sets).passesB2).toBe(true);
    expect(evaluateAdapterLocks(spread(13), "src/repo/thirteen.ts", sets).passesB2).toBe(false);
    expect(DEFAULT_ADAPTER_MAX_BRANCHES).toBe(6);
    expect(DEFAULT_ADAPTER_MAX_FILE_BRANCHES).toBe(12);
    for (const path of [
      "src/orders.ts",
      "src/repo/orders.test.ts",
      "src/repo/orders.contract.test.ts",
      "src/repo/orders.testkit.ts",
      "src/repo/orders.d.ts",
    ]) {
      expect(evaluateAdapterLocks(DB_IMPORT, path, sets), path).toEqual({
        adapter: undefined,
        passesB1: false,
        passesB2: false,
        passes: false,
      });
    }
    expect(evaluateAdapterLocks("export const = ;\n", "src/repo/broken.ts", sets).passes).toBe(
      false,
    );
  });

  test("fileBranchCounts counts every branch point once across top-level code and nested functions", () => {
    const parsed = parseSync(
      "counts.ts",
      lines(
        "export const top = Math.random() > 0.5 ? 1 : 0;",
        "export function outer(a: number): number {",
        "  const inner = (b: number) => (b > 1 || b < -1 ? 1 : 0);",
        "  for (const x of [a]) {",
        "    if (x) {",
        "      return inner(x);",
        "    }",
        "  }",
        "  return a ?? 0;",
        "}",
        "export class Box {",
        "  open(flag: boolean) {",
        "    switch (flag) {",
        "      case true:",
        "        return 1;",
        "      default:",
        "        return 0;",
        "    }",
        "  }",
        "}",
      ),
      { preserveParens: false },
    );
    const program: unknown = parsed.program;
    if (!isAstNode(program)) {
      throw new Error("oxc-parser returned no program");
    }
    const counts = fileBranchCounts(program);
    expect(Array.map(counts.functions, ({ name, count }) => [name, count])).toEqual([
      ["outer", 2],
      ["inner", 2],
      ["open", 1],
    ]);
    expect(counts.total).toBe(6);
  });
});

function optionsOf(entry: RuleEntry | undefined): RuleOptionValue | undefined {
  return typeof entry === "object" ? entry[1] : undefined;
}

describe("ports in the core and oracles without a database", () => {
  const PACKAGES = {
    "@example/orders": { kind: "domain" },
    "@example/stripe": { kind: "vendor" },
    "@example/device": { kind: "domain" },
    "@example/db": { kind: "platform" },
    "@example/testing": { kind: "tooling" },
    "@example/api": { kind: "service" },
  } as const;
  const WORKSPACES = {
    "tsconfig.json": TSCONFIG,
    "package.json": ROOT("packages/*", "apps/*"),
    "packages/orders/package.json": pkg("@example/orders", {
      imports: { "#repo/*": "./src/repo/*.ts" },
    }),
    "packages/stripe/package.json": pkg("@example/stripe"),
    "packages/device/package.json": pkg("@example/device"),
    "packages/db/package.json": pkg("@example/db", { exports: { "./*": "./src/*.ts" } }),
    "packages/testing/package.json": pkg("@example/testing", { exports: { "./*": "./src/*.ts" } }),
    "apps/api/package.json": pkg("@example/api"),
  };

  test(
    "adapter-imports lets only src/index.ts, src/live.ts, and the adapters of a domain or vendor package import src/repo/ or src/http/, types included, and passes contract tests and testkits",
    linted(
      {
        config: starshipConfig({
          workspaces: { packages: PACKAGES },
          packs: [{ pack: "core" }, { pack: "ioWalls" }],
        }),
        files: {
          ...WORKSPACES,
          "packages/orders/src/orders.ts": lines(
            'import { Context } from "effect";',
            "type Shape = { readonly count: number };",
            'export class Orders extends Context.Service<Orders, Shape>()("orders") {}',
          ),
          "packages/orders/src/repo/orders.ts": lines(
            'import { Pool } from "pg";',
            'import { Orders } from "../orders.ts";',
            'import { send } from "../http/send.ts";',
            "export const ordersLive = [Pool, Orders, send];",
          ),
          "packages/orders/src/http/send.ts": 'export const send = () => fetch("https://x");\n',
          "packages/orders/src/index.ts": lines(
            'export { Orders } from "./orders.ts";',
            'export { ordersLive } from "./repo/orders.ts";',
          ),
          "packages/orders/src/checkout.ts": lines(
            'import { ordersLive } from "./repo/orders.ts";',
            "export const checkout = ordersLive;",
          ),
          "packages/orders/src/alias.ts": 'export { ordersLive } from "#repo/orders";\n',
          "packages/orders/src/lazy.ts": 'export const load = () => import("./http/send.ts");\n',
          "packages/orders/src/nested/index.ts": 'export * from "../repo/orders.ts";\n',
          "packages/orders/src/typed.ts": lines(
            'import type { ordersLive } from "./repo/orders.ts";',
            'export { type send } from "./http/send.ts";',
            "export type Live = typeof ordersLive;",
          ),
          "packages/orders/src/ported.ts": 'export { Orders as Port } from "./orders.ts";\n',
          "packages/orders/src/orders.oracle.test.ts": lines(
            'import { send } from "./http/send.ts";',
            "void send;",
          ),
          "packages/orders/src/repo/orders.contract.test.ts": lines(
            'import { ordersLive } from "./orders.ts";',
            "void ordersLive;",
          ),
          "packages/orders/src/orders.testkit.ts": 'export * from "./repo/orders.ts";\n',
          "packages/stripe/src/http/client.ts": 'export const get = () => fetch("https://x");\n',
          "packages/stripe/src/charge.ts": 'export { get } from "./http/client.ts";\n',
          "apps/api/src/repo/orders.ts": "export const orders = 1;\n",
          "apps/api/src/main.ts": 'export { orders } from "./repo/orders.ts";\n',
        },
      },
      (diags) => {
        const code = "starship(adapter-imports)";
        expect(hitsFrom(diags, code)).toEqual({
          "packages/orders/src/alias.ts": 1,
          "packages/orders/src/checkout.ts": 1,
          "packages/orders/src/lazy.ts": 1,
          "packages/orders/src/nested/index.ts": 1,
          "packages/orders/src/orders.oracle.test.ts": 1,
          "packages/orders/src/typed.ts": 2,
          "packages/stripe/src/charge.ts": 1,
        });
        const message = messageOf(diags, code, "packages/orders/src/checkout.ts");
        expect(message).toContain(
          "packages/orders/src/checkout.ts imports the adapter packages/orders/src/repo/orders.ts; in @example/orders (domain) only src/index.ts, src/live.ts, and the adapters do, and a type counts too.",
        );
        expect(message).toContain("(run `starship explain starship/adapter-imports`)");
      },
    ),
  );

  test(
    "src/live.ts composes adapters and src/index.ts re-exports it, while core and oracle files reach adapters through neither",
    linted(
      {
        config: starshipConfig({
          workspaces: { packages: PACKAGES },
          packs: [{ pack: "core" }, { pack: "ioWalls" }],
        }),
        files: {
          ...WORKSPACES,
          "packages/orders/package.json": pkg("@example/orders", {
            exports: { ".": "./src/index.ts", "./live": "./src/live.ts" },
          }),
          "packages/orders/src/ports.ts": "export const Orders = 1;\n",
          "packages/orders/src/repo/orders.ts": lines(
            'import { Pool } from "pg";',
            "export const ordersLive = Pool;",
          ),
          "packages/orders/src/http/send.ts": 'export const send = () => fetch("https://x");\n',
          "packages/orders/src/live.ts": lines(
            'import { send } from "./http/send.ts";',
            'import { ordersLive } from "./repo/orders.ts";',
            'export { Port } from "./index.ts";',
            "export const OrdersLive = [ordersLive, send];",
          ),
          "packages/orders/src/index.ts": lines(
            'export { Orders as Port } from "./ports.ts";',
            'export { OrdersLive } from "./live.ts";',
          ),
          "packages/orders/src/through-live.ts": 'export { OrdersLive } from "./live.ts";\n',
          "packages/orders/src/through-index.ts": 'export { OrdersLive } from "./index.ts";\n',
          "packages/orders/src/through-name.ts":
            'export { OrdersLive } from "@example/orders/live";\n',
          "packages/orders/src/typed.ts":
            'import type { OrdersLive } from "./live.ts";\nexport type Live = typeof OrdersLive;\n',
          "packages/orders/src/nested/live.ts": 'export * from "../repo/orders.ts";\n',
          "packages/orders/src/live.oracle.test.ts":
            'import { OrdersLive } from "./live.ts";\nvoid OrdersLive;\n',
          "packages/orders/src/index.oracle.test.ts":
            'import { OrdersLive } from "./index.ts";\nvoid OrdersLive;\n',
          "packages/orders/src/repo/orders.contract.test.ts":
            'import { OrdersLive } from "../live.ts";\nvoid OrdersLive;\n',
          "packages/stripe/src/http/client.ts": 'export const get = () => fetch("https://x");\n',
          "packages/stripe/src/live.mts": 'export { get } from "./http/client.ts";\n',
          "packages/device/src/live.ts": lines(
            'import { Pool } from "pg";',
            'export const live = [Pool, fetch("https://x")];',
          ),
          "packages/device/src/core.ts": 'export { live } from "./live.ts";\n',
        },
      },
      (diags) => {
        const code = "starship(adapter-imports)";
        expect(hitsFrom(diags, code)).toEqual({
          "packages/orders/src/through-live.ts": 1,
          "packages/orders/src/through-index.ts": 1,
          "packages/orders/src/through-name.ts": 1,
          "packages/orders/src/typed.ts": 1,
          "packages/orders/src/nested/live.ts": 1,
          "packages/orders/src/live.oracle.test.ts": 1,
          "packages/orders/src/index.oracle.test.ts": 1,
        });
        expect(messageOf(diags, code, "packages/orders/src/through-live.ts")).toContain(
          "imports its own package's entry packages/orders/src/live.ts, which reaches the adapter packages/orders/src/http/send.ts;",
        );
        expect(messageOf(diags, code, "packages/orders/src/through-index.ts")).toContain(
          "imports its own package's entry packages/orders/src/index.ts, which reaches the adapter packages/orders/src/http/send.ts;",
        );
        expect(hitsFrom(diags, "starship(io-imports)")).toEqual({
          "packages/device/src/live.ts": 2,
        });
      },
    ),
  );

  const TYPE_ONLY_REACH = {
    "namespace.ts": lines(
      'import type * as Repo from "./repo/orders.ts";',
      "export type Live = typeof Repo.ordersLive;",
    ),
    "inline.ts": lines(
      'import { type ordersLive } from "./repo/orders.ts";',
      "export type Live = typeof ordersLive;",
    ),
    "named.ts": 'export { type send } from "./http/send.ts";\n',
    "star.ts": 'export type * from "./repo/orders.ts";\n',
    "query.ts": 'export type Live = Pick<typeof import("./repo/orders.ts"), "ordersLive">;\n',
    "member.ts": 'export type Send = import("./http/send.ts").Send;\n',
    "parameter.ts": 'export const run = (send: import("./http/send.ts").Send) => send;\n',
    "alias.ts": 'export type Row = import("#repo/orders").Row;\n',
    "equals.ts": 'import type Repo = require("./repo/orders.ts");\nexport type Row = Repo.Row;\n',
    "live-entry.ts": 'export type { OrdersLive } from "./live.ts";\n',
    "index-entry.ts": 'import type { Port } from "./index.ts";\nexport type Held = Port;\n',
    "inline-entry.ts": 'export type Held = import("./index.ts").Port;\n',
    "typed.oracle.test.ts": 'export type { Row } from "./repo/orders.ts";\n',
    "inline.oracle.test.ts": 'export type Row = import("./repo/orders.ts").Row;\n',
  };

  test(
    "adapter-imports fails every type-only form that reaches an adapter from core or oracle files, and passes core types, driver types, and wiring",
    linted(
      {
        config: starshipConfig({
          workspaces: { packages: PACKAGES },
          packs: [{ pack: "core" }, { pack: "ioWalls" }],
        }),
        files: {
          ...WORKSPACES,
          ...Record.fromEntries(
            Array.map(Record.toEntries(TYPE_ONLY_REACH), ([file, text]): [string, string] => [
              `packages/orders/src/${file}`,
              text,
            ]),
          ),
          "packages/orders/src/ports.ts": "export type Port = { readonly id: string };\n",
          "packages/orders/src/repo/orders.ts": lines(
            'import { Pool } from "pg";',
            'import type { Send } from "../http/send.ts";',
            "export type Row = { readonly id: string; readonly send: Send };",
            "export const ordersLive = Pool;",
          ),
          "packages/orders/src/http/send.ts": lines(
            'export type Row = import("../repo/orders.ts").Row;',
            'export const send = () => fetch("https://x");',
            "export type Send = typeof send;",
          ),
          "packages/orders/src/live.ts": 'export type * from "./repo/orders.ts";\n',
          "packages/orders/src/index.ts": lines(
            'export type { Port } from "./ports.ts";',
            'export type Send = import("./http/send.ts").Send;',
          ),
          "packages/orders/src/uses-port.ts": lines(
            'import type { Port } from "./ports.ts";',
            'export type Held = Port | import("./ports.ts").Port;',
          ),
          "packages/orders/src/uses-pool.ts": lines(
            'import type { Pool } from "pg";',
            'export type Held = Pool | import("pg").Pool | import("effect/http").HttpClient;',
          ),
          "packages/orders/src/typed.contract.test.ts":
            'export type Row = import("./repo/orders.ts").Row;\n',
          "packages/orders/src/typed.testkit.ts": 'export type { Row } from "./repo/orders.ts";\n',
          "packages/stripe/src/index.ts": 'export type { Port } from "./ports.ts";\n',
          "packages/stripe/src/ports.ts": "export type Port = { readonly id: string };\n",
          "packages/stripe/src/uses-index.ts": 'export type { Port } from "./index.ts";\n',
        },
      },
      (diags) => {
        const code = "starship(adapter-imports)";
        expect(hitsFrom(diags, code)).toEqual(
          Record.fromEntries(
            Array.map(Record.keys(TYPE_ONLY_REACH), (file): [string, number] => [
              `packages/orders/src/${file}`,
              1,
            ]),
          ),
        );
        expect(messageOf(diags, code, "packages/orders/src/index-entry.ts")).toContain(
          "imports its own package's entry packages/orders/src/index.ts, which reaches the adapter packages/orders/src/http/send.ts;",
        );
        expect(messageOf(diags, code, "packages/orders/src/live-entry.ts")).toContain(
          "which reaches the adapter packages/orders/src/repo/orders.ts;",
        );
        expect(hitsFrom(diags, "starship(io-imports)")).toEqual({});
      },
    ),
  );

  test(
    "oracle-purity finds a database engine, an ORM, a contract boundary, and an owned adapter from an oracle, through testkits, production modules, and workspace packages",
    linted(
      {
        config: starshipConfig({
          workspaces: { packages: PACKAGES },
          packs: [
            { pack: "core" },
            {
              pack: "oracle",
              contractBoundaries: ["@example/testing/postgres"],
              allowEmbeddedSqlite: ["@example/device"],
            },
          ],
        }),
        files: {
          ...WORKSPACES,
          "packages/db/src/runtime.ts": 'export { Pool } from "pg";\n',
          "packages/db/src/tables.ts": 'export { pgTable } from "drizzle-orm/pg-core";\n',
          "packages/testing/src/postgres.ts": "export const reset = 1;\n",
          "packages/orders/src/pure.ts": "export const total = 1;\n",
          "packages/orders/src/host.ts": 'export { Pool } from "@example/db/runtime";\n',
          "packages/orders/src/loop.ts": 'export { again } from "./again.ts";\n',
          "packages/orders/src/again.ts": lines(
            'import * as loop from "./loop.ts";',
            "export const again = [loop];",
          ),
          "packages/orders/src/world.testkit.ts": lines(
            'import { eq } from "drizzle-orm";',
            "export const world = eq;",
          ),
          "packages/orders/src/driver.oracle.test.ts": 'import "pg";\n',
          "packages/orders/src/pglite.oracle.test.ts": 'import "@electric-sql/pglite";\n',
          "packages/orders/src/host.oracle.test.ts": 'import "./host.ts";\n',
          "packages/orders/src/world.oracle.test.ts": 'import "./world.testkit.ts";\n',
          "packages/orders/src/harness.oracle.test.ts": 'import "@example/testing/postgres";\n',
          "packages/orders/src/starship.oracle.test.ts":
            'import "@stacbuild/starship/testing/postgres";\n',
          "packages/orders/src/global.oracle.test.ts": "void [Bun.redis, Bun.sql];\n",
          "packages/orders/src/sqlite.oracle.test.ts": 'import "bun:sqlite";\n',
          "packages/orders/src/owns.oracle.test.ts":
            'export const law = { owns: ["src/repo/orders.ts#find", "src/pure.ts"] };\n',
          "packages/orders/src/tables.oracle.test.ts": 'import "@example/db/tables";\n',
          "packages/orders/src/loop.oracle.test.ts": 'import "./loop.ts";\n',
          "packages/orders/src/typed.oracle.test.ts": lines(
            'import type { Pool } from "pg";',
            'import { total } from "./pure.ts";',
            "export type Used = Pool;",
            "void total;",
          ),
          "packages/orders/src/repo/orders.contract.test.ts": 'import "pg";\n',
          "packages/device/src/store.oracle.test.ts": 'import "bun:sqlite";\n',
          "packages/device/src/remote.oracle.test.ts": 'import "pg";\n',
        },
      },
      (diags) => {
        const code = "starship(oracle-purity)";
        const reached = (name: string): string =>
          messageOf(diags, code, `packages/orders/src/${name}.oracle.test.ts`) ?? "";
        expect(hitsFrom(diags, code)).toEqual({
          "packages/device/src/remote.oracle.test.ts": 1,
          "packages/orders/src/driver.oracle.test.ts": 1,
          "packages/orders/src/global.oracle.test.ts": 2,
          "packages/orders/src/harness.oracle.test.ts": 1,
          "packages/orders/src/host.oracle.test.ts": 1,
          "packages/orders/src/owns.oracle.test.ts": 1,
          "packages/orders/src/pglite.oracle.test.ts": 1,
          "packages/orders/src/sqlite.oracle.test.ts": 1,
          "packages/orders/src/starship.oracle.test.ts": 1,
          "packages/orders/src/world.oracle.test.ts": 1,
        });
        expect(reached("host")).toContain(
          'reaches a database engine ("pg") through packages/orders/src/host.ts -> packages/db/src/runtime.ts.',
        );
        expect(reached("world")).toContain(
          'reaches an ORM ("drizzle-orm") through packages/orders/src/world.testkit.ts.',
        );
        expect(reached("harness")).toContain(
          'reaches a contract boundary ("@example/testing/postgres").',
        );
        expect(reached("starship")).toContain(
          'reaches a contract boundary ("@stacbuild/starship/testing/postgres").',
        );
        expect(reached("sqlite")).toContain('reaches embedded SQLite ("bun:sqlite").');
        expect(reached("owns")).toContain('owns the adapter "src/repo/orders.ts#find"');
        expect(reached("driver")).toContain("(run `starship explain starship/oracle-purity`)");
      },
    ),
  );
});

describe("test kinds", () => {
  test(
    "no-vitest bans every import form of vitest, @vitest/*, @effect/vitest, and @fast-check/vitest in tests, testkits, configs, and production files, and names the Bun module to use",
    linted(
      {
        config: baseConfig(),
        files: {
          "tsconfig.json": TSCONFIG,
          "legacy.test.ts": lines(
            'import { expect, test } from "vitest";',
            'test("legacy", () => {',
            "  expect(1).toBe(1);",
            "});",
          ),
          "effect.test.ts": lines(
            'import { it } from "@effect/vitest";',
            'it("effect", () => undefined);',
          ),
          "props.test.ts": lines(
            'import { test } from "@fast-check/vitest";',
            'test("props", () => undefined);',
          ),
          "world.testkit.ts": 'export { vi } from "vitest";\n',
          "vitest.config.ts": lines(
            'import { defineConfig } from "vitest/config";',
            "export default defineConfig({});",
          ),
          "src/forms.ts": lines(
            'import type { Mock } from "vitest";',
            'import { type Assertion } from "vitest";',
            'import "@vitest/expect";',
            'import legacy = require("vitest");',
            'export * from "@vitest/spy/dist";',
            'export type { Vi } from "vitest";',
            'export const later = () => import("vitest");',
            'export const cjs = require("vitest");',
            'export type Inline = import("vitest").Mock;',
            "export const all = legacy;",
            "export type Both = Mock | Assertion;",
          ),
          "src/clean.ts": lines(
            'import { expect, test } from "bun:test";',
            'import { it } from "@stacbuild/starship/testing";',
            'import plugin from "eslint-plugin-vitest";',
            'import local from "./vitest";',
            'export type Inline = import("bun:test").Mock<() => void>;',
            "export const all = [expect, test, it, plugin, local];",
          ),
        },
      },
      (diags) => {
        const code = "starship(no-vitest)";
        expect(hitsFrom(diags, code)).toEqual({
          "effect.test.ts": 1,
          "legacy.test.ts": 1,
          "props.test.ts": 1,
          "src/forms.ts": 9,
          "vitest.config.ts": 1,
          "world.testkit.ts": 1,
        });
        expect(messageOf(diags, code, "legacy.test.ts")).toBe(
          'Tests run on Bun, so no file imports "vitest". [care] Import test, it, describe, expect, and the hooks from bun:test, and it.effect from @stacbuild/starship/testing instead of @effect/vitest. (run `starship explain starship/no-vitest`)',
        );
        expect(messageOf(diags, code, "props.test.ts")).toContain(
          "state its properties with oracleProperty and fc from @stacbuild/starship/oracle.",
        );
        expect(Array.filter(diags, (diag) => String.startsWith("vitest(")(diag.code))).toEqual([]);
        expect(hitsFrom(diags, "starship(no-real-timers-in-tests)")).toEqual({});
      },
    ),
  );

  test(
    "bun:test/valid-expect accepts a failure message as the second argument of expect and rejects expect without a value",
    linted(
      {
        config: baseConfig(),
        files: {
          "tsconfig.json": TSCONFIG,
          "message.test.ts": lines(
            'import { expect, test } from "bun:test";',
            'const label = "one";',
            'test("messages", () => {',
            '  expect(1, "must equal 1").toBe(1);',
            "  expect(1, label).toBe(1);",
            "  expect(1, `${label} must equal 1`).toBe(1);",
            "});",
          ),
          "empty.test.ts": lines(
            'import { expect, test } from "bun:test";',
            'test("no value", () => {',
            "  expect().toBe(1);",
            "});",
          ),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, "bun:test(valid-expect)")).toEqual({ "empty.test.ts": 1 });
      },
    ),
  );

  test(
    "no-test-doubles bans runner spies, mock functions, and call-recording matchers by import binding in tests and testkits, and lets Effect's Layer.mock and look-alike local imports pass",
    linted(
      {
        config: baseConfig(),
        files: {
          "tsconfig.json": TSCONFIG,
          "doubles.test.ts": lines(
            'import { expect, mock, spyOn, test } from "bun:test";',
            'test("doubles", () => {',
            "  const f = mock(() => 1);",
            '  spyOn(console, "log");',
            "  f();",
            "  expect(f).toHaveBeenCalled();",
            "  expect(f).toHaveBeenCalledTimes(1);",
            "});",
          ),
          "vitest.test.ts": lines(
            'import { expect, test, vi } from "vitest";',
            'test("vi", () => {',
            "  const f = vi.fn();",
            '  vi.spyOn(Math, "random");',
            "  f();",
            "  expect(f).toBeCalledWith();",
            "});",
          ),
          "global.test.ts": lines(
            'import { expect, test } from "bun:test";',
            'test("jest", () => {',
            "  const f = jest.fn();",
            "  f();",
            "  expect(f).not.toHaveReturned();",
            "});",
          ),
          "namespace.test.ts": lines(
            'import * as bun from "bun:test";',
            'bun.test("namespace", () => {',
            '  bun.spyOn(Math, "max");',
            "  bun.expect(1).toBe(1);",
            "});",
          ),
          "layer.test.ts": lines(
            'import { expect, test } from "bun:test";',
            'import { Layer } from "effect";',
            'import { fn, mock } from "./fakes.ts";',
            "declare const Mailer: never;",
            'test("layer mock", () => {',
            "  const layer = Layer.mock(Mailer, {});",
            "  expect([layer, fn(), mock()]).toBeDefined();",
            "});",
          ),
          "fakes.ts": "export const fn = () => 1;\nexport const mock = () => 2;\n",
          "world.testkit.ts": 'import { spyOn } from "bun:test";\nexport const spy = spyOn;\n',
          "prod.ts": 'import { spyOn } from "bun:test";\nexport const spy = spyOn;\n',
        },
      },
      (diags) => {
        expect(hitsFrom(diags, "starship(no-test-doubles)")).toEqual({
          "doubles.test.ts": 4,
          "vitest.test.ts": 3,
          "global.test.ts": 2,
          "namespace.test.ts": 1,
          "world.testkit.ts": 1,
        });
      },
    ),
  );

  test(
    "no-snapshot-tests bans every snapshot matcher and serializer, and no-module-mock now covers doMock and testkits",
    linted(
      {
        config: baseConfig(),
        files: {
          "tsconfig.json": TSCONFIG,
          "snapshot.test.ts": lines(
            'import { expect, test } from "bun:test";',
            'test("snapshots", () => {',
            "  expect.addSnapshotSerializer({});",
            "  expect({ a: 1 }).toMatchSnapshot();",
            '  expect("x").toMatchInlineSnapshot();',
            '  expect("x").toMatchFileSnapshot("./x.txt");',
            "  expect(() => 1).toThrowErrorMatchingSnapshot();",
            "  expect(() => 1).toThrowErrorMatchingInlineSnapshot();",
            "  expect(1).toBe(1);",
            "});",
          ),
          "mocks.test.ts": lines(
            'vi.doMock("./a.ts");',
            'jest.doMock("./b.ts");',
            'jest.mock("./c.ts");',
          ),
          "world.testkit.ts": lines(
            'import { mock } from "bun:test";',
            'mock.module("./a.ts", () => ({}));',
            "export const later = setTimeout;",
          ),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, "starship(no-snapshot-tests)")).toEqual({ "snapshot.test.ts": 6 });
        expect(hitsFrom(diags, "starship(no-module-mock)")).toEqual({
          "mocks.test.ts": 3,
          "world.testkit.ts": 1,
        });
        expect(hitsFrom(diags, "starship(no-real-timers-in-tests)")).toEqual({
          "world.testkit.ts": 1,
        });
      },
    ),
  );

  test(
    "no-dom-render-tests bans every DOM rendering module in tests and testkits",
    linted(
      {
        config: baseConfig(),
        files: {
          "tsconfig.json": TSCONFIG,
          "markup.test.tsx": lines(
            'import { expect, test } from "bun:test";',
            'import { renderToStaticMarkup } from "react-dom/server";',
            'import { renderToString } from "react-dom/server.edge";',
            'import { prerender } from "react-dom/static";',
            'import { prerenderToNodeStream } from "react-dom/static.node";',
            'import { act } from "react-dom/test-utils";',
            'import { render } from "@testing-library/react";',
            'import { JSDOM } from "jsdom";',
            'import { Window } from "happy-dom";',
            'import { GlobalRegistrator } from "@happy-dom/global-registrator";',
            'import { parseHTML } from "linkedom";',
            'import { createRoot } from "react-dom/client";',
            'test("markup", async () => {',
            '  const renderer = await import("react-test-renderer/shallow");',
            "  expect([renderToStaticMarkup, renderToString, prerender, prerenderToNodeStream, act, render, JSDOM, Window, GlobalRegistrator, parseHTML, createRoot, renderer]).toBeDefined();",
            "});",
          ),
          "view.testkit.ts": 'export { renderToStaticMarkup } from "react-dom/server";\n',
          "view.ts": 'export { renderToStaticMarkup } from "react-dom/server";\n',
        },
      },
      (diags) => {
        expect(hitsFrom(diags, "starship(no-dom-render-tests)")).toEqual({
          "markup.test.tsx": 11,
          "view.testkit.ts": 1,
        });
      },
    ),
  );

  test(
    "contract-boundary requires each contract test outside tooling to reach a real boundary directly or through one testkit hop",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              "@example/orders": { kind: "domain" },
              "@example/stripe": { kind: "vendor" },
              "@example/db": { kind: "platform" },
              "@example/api": { kind: "service" },
              "@example/tools": { kind: "tooling" },
            },
          },
          packs: [
            { pack: "core" },
            { pack: "database", package: "@example/db" },
            { pack: "oracle", contractBoundaries: ["@example/testing/postgres"] },
          ],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*", "apps/*", "tools/*"),
          "packages/orders/package.json": pkg("@example/orders"),
          "packages/orders/src/total.ts": PURE,
          "packages/orders/src/repo/db.contract.test.ts": DB_IMPORT,
          "packages/orders/src/repo/pure.contract.test.ts": lines(
            'import { total } from "../total.ts";',
            "export const t = total;",
          ),
          "packages/orders/src/repo/typed.contract.test.ts":
            'export type { Row } from "@example/db";\n',
          "packages/orders/src/repo/hop.contract.test.ts": lines(
            'import { world } from "./world.testkit.ts";',
            "export const w = world;",
          ),
          "packages/orders/src/repo/world.testkit.ts": lines(
            'import { Pool } from "pg";',
            "export const world = Pool;",
          ),
          "packages/orders/src/repo/far.contract.test.ts": lines(
            'import { near } from "./near.testkit";',
            "export const n = near;",
          ),
          "packages/orders/src/repo/near.testkit.ts": lines(
            'import { world } from "./world.testkit.ts";',
            "export const near = world;",
          ),
          "packages/orders/src/repo/harness.contract.test.ts": lines(
            'import { database } from "@example/testing/postgres/run";',
            "export const d = database;",
          ),
          "packages/orders/src/http/fetch.contract.test.ts":
            'export const go = () => fetch("http://localhost");\n',
          "packages/orders/src/http/spawn.contract.test.ts":
            'export const go = () => Bun.spawn(["ls"]);\n',
          "packages/orders/src/http/files.contract.test.ts": lines(
            'import { mkdtempSync } from "node:fs";',
            "export const temp = mkdtempSync;",
          ),
          "packages/orders/src/total.oracle.test.ts": PURE,
          "packages/orders/src/plain.test.ts": PURE,
          "packages/stripe/package.json": pkg("@example/stripe"),
          "packages/stripe/src/http/client.contract.test.ts": lines(
            'import { HttpApiGroup } from "effect/unstable/httpapi";',
            "export const group = HttpApiGroup;",
          ),
          "packages/stripe/src/http/api-client.contract.test.ts": lines(
            'import { HttpApiClient } from "effect/unstable/httpapi";',
            "export const client = HttpApiClient;",
          ),
          "packages/db/package.json": pkg("@example/db"),
          "packages/db/src/worker.contract.test.ts": lines(
            'import { Miniflare } from "miniflare";',
            "export const m = Miniflare;",
          ),
          "packages/db/src/sql.contract.test.ts": lines(
            'import { SqlClient } from "effect/unstable/sql";',
            "export const s = SqlClient;",
          ),
          "apps/api/package.json": pkg("@example/api"),
          "apps/api/src/pure.contract.test.ts": PURE,
          "tools/cli/package.json": pkg("@example/tools"),
          "tools/cli/src/run.contract.test.ts": PURE,
        },
      },
      (all) => {
        const diags = Array.filter(all, (diag) => diag.code === "starship(contract-boundary)");
        expect(hitsFrom(diags, "starship(contract-boundary)")).toEqual({
          "packages/orders/src/repo/pure.contract.test.ts": 1,
          "packages/orders/src/repo/typed.contract.test.ts": 1,
          "packages/orders/src/repo/far.contract.test.ts": 1,
          "packages/stripe/src/http/client.contract.test.ts": 1,
          "apps/api/src/pure.contract.test.ts": 1,
        });
        expect(diags[0]?.message).toContain("(run `starship explain starship/contract-boundary`)");
      },
    ),
  );

  const harness = lines(
    'import { database } from "@example/testing/postgres";',
    "export const d = database;",
  );

  test(
    "contract-boundary exempts platform and tooling contract tests and still fails domain, vendor, shared, service, and ui ones that reach no boundary",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              "@example/orders": { kind: "domain" },
              "@example/stripe": { kind: "vendor" },
              "@example/money": { kind: "shared" },
              "@example/runtime": { kind: "platform" },
              "@example/api": { kind: "service" },
              "@example/web": { kind: "ui", ui: { serverPaths: ["src/server"], allowServer: [] } },
              "@example/tools": { kind: "tooling" },
            },
          },
          packs: [{ pack: "core" }, { pack: "oracle", contractBoundaries: ["@example/testing/*"] }],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*", "apps/*", "tools/*"),
          "packages/orders/package.json": pkg("@example/orders"),
          "packages/orders/src/repo/pure.contract.test.ts": PURE,
          "packages/orders/src/repo/harness.contract.test.ts": harness,
          "packages/orders/src/repo/starship.contract.test.ts": lines(
            'import { database } from "@stacbuild/starship/testing/postgres";',
            "export const d = database;",
          ),
          "packages/orders/src/repo/clock.contract.test.ts": lines(
            'import { it } from "@stacbuild/starship/testing";',
            "export const i = it;",
          ),
          "packages/stripe/package.json": pkg("@example/stripe"),
          "packages/stripe/src/http/pure.contract.test.ts": PURE,
          "packages/stripe/src/http/harness.contract.test.ts": harness,
          "packages/money/package.json": pkg("@example/money"),
          "packages/money/src/pure.contract.test.ts": PURE,
          "packages/runtime/package.json": pkg("@example/runtime"),
          "packages/runtime/src/sdk.contract.test.ts": lines(
            'import { layer } from "@example/sdk";',
            "export const l = layer;",
          ),
          "packages/runtime/src/pure.contract.test.ts": PURE,
          "apps/api/package.json": pkg("@example/api"),
          "apps/api/src/pure.contract.test.ts": PURE,
          "apps/api/src/harness.contract.test.ts": harness,
          "apps/web/package.json": pkg("@example/web"),
          "apps/web/src/server/pure.contract.test.ts": PURE,
          "apps/web/src/server/harness.contract.test.ts": harness,
          "tools/cli/package.json": pkg("@example/tools"),
          "tools/cli/src/run.contract.test.ts": PURE,
        },
      },
      (diags) => {
        expect(hitsFrom(diags, "starship(contract-boundary)")).toEqual({
          "packages/orders/src/repo/clock.contract.test.ts": 1,
          "packages/orders/src/repo/pure.contract.test.ts": 1,
          "packages/stripe/src/http/pure.contract.test.ts": 1,
          "packages/money/src/pure.contract.test.ts": 1,
          "apps/api/src/pure.contract.test.ts": 1,
          "apps/web/src/server/pure.contract.test.ts": 1,
        });
      },
    ),
  );

  test(
    "no-test-imports keeps test files and testkits out of production code in every kind but tooling, also through a workspace package's exports",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              "@example/orders": { kind: "domain" },
              "@example/market": { kind: "domain" },
              "@example/model": { kind: "shared" },
              "@example/api": { kind: "service" },
              "@example/tools": { kind: "tooling" },
            },
          },
          packs: [{ pack: "core" }],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*", "apps/*", "tools/*"),
          "packages/orders/package.json": pkg("@example/orders"),
          "packages/orders/src/world.testkit.ts": "export const world = 1;\n",
          "packages/orders/src/orders.test.ts": "export const fixture = 1;\n",
          "packages/orders/src/helper.contract.test.ts": "export const helper = 1;\n",
          "packages/orders/src/orders.ts": lines(
            'import { world } from "./world.testkit.ts";',
            "export const orders = world;",
          ),
          "packages/orders/src/noext.ts": lines(
            'import { world } from "./world.testkit";',
            "export const value = world;",
          ),
          "packages/orders/src/dynamic.ts":
            'export const load = () => import("./orders.test.ts");\n',
          "packages/orders/src/reexport.ts":
            'export { helper } from "./helper.contract.test.ts";\n',
          "packages/orders/src/required.ts": 'export const w = require("./world.testkit.ts");\n',
          "packages/orders/src/clean.ts": 'export { orders } from "./orders.ts";\n',
          "packages/orders/src/uses.contract.test.ts":
            'export { world } from "./world.testkit.ts";\n',
          "packages/orders/src/chain.testkit.ts": 'export { world } from "./world.testkit.ts";\n',
          "packages/model/package.json": pkg("@example/model"),
          "packages/model/src/model.testkit.ts": "export const m = 1;\n",
          "packages/model/src/model.ts": 'export { m } from "./model.testkit.ts";\n',
          "packages/market/package.json": pkg("@example/market", {
            exports: {
              ".": "./src/index.ts",
              "./testing": { types: "./src/world.testkit.ts", default: "./src/world.testkit.ts" },
              "./fixtures/*": "./src/*.testkit.ts",
            },
          }),
          "packages/market/src/index.ts": "export const market = 1;\n",
          "packages/market/src/world.testkit.ts": "export const world = 1;\n",
          "packages/market/src/seed.testkit.ts": "export const seed = 1;\n",
          "apps/api/package.json": pkg("@example/api"),
          "apps/api/src/main.ts": 'export { world } from "@example/orders/world.testkit.ts";\n',
          "apps/api/src/exported.ts": lines(
            'import { world } from "@example/market/testing";',
            'import { seed } from "@example/market/fixtures/seed";',
            'import { market } from "@example/market";',
            "export const all = [world, seed, market];",
          ),
          "tools/cli/package.json": pkg("@example/tools"),
          "tools/cli/src/world.testkit.ts": "export const world = 1;\n",
          "tools/cli/src/run.ts": 'export { world } from "./world.testkit.ts";\n',
          "tools/cli/src/exported.ts": 'export { world } from "@example/market/testing";\n',
        },
      },
      (all) => {
        const diags = Array.filter(all, (diag) => diag.code === "starship(no-test-imports)");
        expect(hitsFrom(diags, "starship(no-test-imports)")).toEqual({
          "packages/orders/src/orders.ts": 1,
          "packages/orders/src/noext.ts": 1,
          "packages/orders/src/dynamic.ts": 1,
          "packages/orders/src/reexport.ts": 1,
          "packages/orders/src/required.ts": 1,
          "packages/model/src/model.ts": 1,
          "apps/api/src/main.ts": 1,
          "apps/api/src/exported.ts": 2,
        });
        const exported = Array.map(
          Array.filter(diags, (diag) => diag.filename === "apps/api/src/exported.ts"),
          (diag) => diag.message,
        );
        expect(exported[0]).toContain(
          'apps/api/src/exported.ts is production code in @example/api (service) and must not import the test support module "@example/market/testing" (it resolves to packages/market/src/world.testkit.ts).',
        );
        expect(exported[1]).toContain(
          'must not import the test support module "@example/market/fixtures/seed" (it resolves to packages/market/src/seed.testkit.ts).',
        );
      },
    ),
  );

  const branchy = lines(
    "export const two = (x: boolean, y: boolean): number => (x ? 1 : y ? 2 : 3);",
  );

  test(
    "testkits share the test-file exemptions of file-size, allowed-paths, thin-shell, and no-junk-drawer-files",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: { "@example/orders": { kind: "tooling", allowedPaths: ["src"] } },
          },
          packs: [
            { pack: "core" },
            { pack: "fileSize", budgets: [{ max: 3, paths: ["packages/*/src"] }] },
            { pack: "thinShell", budgets: [{ maxComplexity: 1, paths: ["packages/*/src/shell"] }] },
          ],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*"),
          "packages/orders/package.json": pkg("@example/orders"),
          "packages/orders/src/big.ts": sourceLines(4),
          "packages/orders/src/big.testkit.ts": sourceLines(4),
          "packages/orders/fixtures/world.testkit.ts": "export const world = 1;\n",
          "packages/orders/fixtures/stray.ts": "export const stray = 1;\n",
          "packages/orders/src/shell/run.ts": branchy,
          "packages/orders/src/shell/run.testkit.ts": branchy,
          "packages/orders/src/utils.ts": "export const u = 1;\n",
          "packages/orders/src/utils.testkit.ts": "export const u = 1;\n",
        },
      },
      (diags) => {
        expect(hitsFrom(diags, "starship(file-size)")).toEqual({ "packages/orders/src/big.ts": 1 });
        expect(hitsFrom(diags, "starship(allowed-paths)")).toEqual({
          "packages/orders/fixtures/stray.ts": 1,
        });
        expect(hitsFrom(diags, "starship(thin-shell)")).toEqual({
          "packages/orders/src/shell/run.ts": 1,
        });
        expect(hitsFrom(diags, "starship(no-junk-drawer-files)")).toEqual({
          "packages/orders/src/utils.ts": 1,
        });
      },
    ),
  );
});

describe("E2E workspaces", () => {
  test(
    "an E2E workspace bans retries, blind sleeps, internal imports, and test doubles, and leaves real timers to bounded waits",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              "@example/e2e": { kind: "tooling" },
              "@example/orders": { kind: "domain" },
              "@example/model": { kind: "shared" },
              "@example/db": { kind: "platform" },
              "@example/api": { kind: "service" },
            },
          },
          packs: [
            { pack: "core" },
            { pack: "database", package: "@example/db" },
            { pack: "e2e", workspaces: ["@example/e2e"], allowImports: ["@example/db/schema/*"] },
          ],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "package.json": ROOT("packages/*", "apps/*", "tooling/*"),
          "tooling/e2e/package.json": pkg("@example/e2e"),
          "tooling/e2e/e2e.config.ts": "export default { retries: 2, targets: [] };\n",
          "tooling/e2e/zero.ts":
            "export const config = { retries: 0, retry: 0 as const, repeats: 0, repeatEach: 1 };\n",
          "tooling/e2e/e2e.repeat.config.ts": lines(
            "export default {",
            "  targets: [{ name: 'a', repeatEach: 3 }, { name: 'b', repeatEach: 0 }],",
            "};",
          ),
          "tooling/e2e/src/effect.e2e.test.ts": lines(
            'import { delay as later, sleep } from "effect/Effect";',
            'import type { sleep as typed } from "effect/Effect";',
            'import { Effect, Schedule } from "effect";',
            "type Nap = typeof typed;",
            "export const waits = [",
            '  sleep("1 second"),',
            '  later("1 second"),',
            '  Effect.delay("1 second"),',
            '  Effect.retry(Effect.void, Schedule.spaced("1 second")),',
            "];",
            "export type { Nap };",
          ),
          "tooling/e2e/src/local.e2e.test.ts": lines(
            "const sleep = (ms: number): number => ms;",
            "export const waited = sleep(1);",
          ),
          "tooling/e2e/src/inside.testkit.ts": "export const inside = 1;\n",
          "tooling/e2e/src/checkout.e2e.test.ts": lines(
            'import { expect } from "e2e";',
            'import { test } from "@e2e-dev/web";',
            'import { test as legacyPw } from "@playwright/test";',
            'import { setTimeout as wait } from "node:timers/promises";',
            'import { Effect } from "effect";',
            'import { orders } from "@example/orders";',
            'import { api } from "@example/api";',
            'import { model } from "@example/model";',
            'import { tables } from "@example/db/schema/orders";',
            'import { pool } from "@example/db/runtime";',
            'import { outside } from "../../../packages/model/src/index.ts";',
            'import { inside } from "./inside.testkit.ts";',
            'test.describe.configure({ retries: 1, mode: "serial" });',
            'test("checkout", async ({ page }) => {',
            "  await page.waitForTimeout(500);",
            "  await Bun.sleep(10);",
            "  await new Promise((resolve) => setTimeout(resolve, 100));",
            '  await Effect.runPromise(Effect.sleep("1 second"));',
            "  await expect.poll(() => 1).toBe(1);",
            '  await page.locator("x").waitFor();',
            "  AbortSignal.timeout(100);",
            "  expect([legacyPw, wait, orders, api, model, tables, pool, outside, inside]).toBeDefined();",
            "});",
          ),
          "tooling/e2e/src/doubles.e2e.test.ts": lines(
            'import { expect, spyOn, test } from "bun:test";',
            'test("doubles", () => {',
            '  spyOn(Math, "max");',
            "  expect(1).toMatchSnapshot();",
            "});",
          ),
          "packages/orders/package.json": pkg("@example/orders"),
          "packages/orders/src/orders.test.ts": lines(
            "export const config = { retries: 3 };",
            "export const page = { waitForTimeout: 1 };",
            "export const later = setTimeout;",
          ),
          "packages/model/package.json": pkg("@example/model"),
          "packages/db/package.json": pkg("@example/db"),
          "apps/api/package.json": pkg("@example/api"),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, "starship(e2e-no-retries)")).toEqual({
          "tooling/e2e/e2e.config.ts": 1,
          "tooling/e2e/e2e.repeat.config.ts": 2,
          "tooling/e2e/src/checkout.e2e.test.ts": 1,
        });
        expect(
          Array.every(
            Array.filter(diags, (diag) => diag.filename === "tooling/e2e/e2e.repeat.config.ts"),
            (diag) => String.includes("`repeatEach` must be 1.")(diag.message),
          ),
        ).toBe(true);
        expect(hitsFrom(diags, "starship(e2e-no-playwright)")).toEqual({
          "tooling/e2e/src/checkout.e2e.test.ts": 1,
        });
        expect(hitsFrom(diags, "starship(e2e-no-blind-sleeps)")).toEqual({
          "tooling/e2e/src/checkout.e2e.test.ts": 5,
          "tooling/e2e/src/effect.e2e.test.ts": 3,
        });
        expect(hitsFrom(diags, "starship(e2e-no-internal-imports)")).toEqual({
          "tooling/e2e/src/checkout.e2e.test.ts": 4,
        });
        expect(hitsFrom(diags, "starship(no-real-timers-in-tests)")).toEqual({
          "packages/orders/src/orders.test.ts": 1,
        });
        expect(hitsFrom(diags, "starship(no-test-doubles)")).toEqual({
          "tooling/e2e/src/doubles.e2e.test.ts": 1,
        });
        expect(hitsFrom(diags, "starship(no-snapshot-tests)")).toEqual({
          "tooling/e2e/src/doubles.e2e.test.ts": 1,
        });
        const internal = Array.map(
          Array.filter(diags, (diag) => diag.code === "starship(e2e-no-internal-imports)"),
          (diag) => diag.message,
        );
        expect(
          Array.some(internal, (message) =>
            String.includes('"@example/orders" reaches into @example/orders (domain)')(message),
          ),
        ).toBe(true);
        expect(
          Array.some(internal, (message) =>
            String.includes(
              '"../../../packages/model/src/index.ts" leaves the E2E workspace @example/e2e',
            )(message),
          ),
        ).toBe(true);
      },
    ),
  );

  test("toOxlintConfig turns placement on, passes io-walls defaults and module sets, contract boundaries, and UI server paths, and scopes the E2E override to E2E workspace directories", () => {
    const dir = scratchProject({
      "package.json": ROOT("packages/*", "apps/*", "tooling/*"),
      "tooling/e2e/package.json": pkg("@example/e2e"),
      "packages/db/package.json": pkg("@example/db"),
      "apps/web/package.json": pkg("@example/web"),
    });
    const config = Starship.define({
      workspaces: {
        packages: {
          "@example/e2e": { kind: "tooling" },
          "@example/db": { kind: "platform" },
          "@example/web": {
            kind: "ui",
            ui: { serverPaths: ["src/server"], allowServer: [] },
          },
        },
      },
      packs: [
        Starship.core(),
        Starship.database({ package: "@example/db", banOrmInShells: ["orm"] }),
        Starship.oracle({
          testHarnesses: ["@example/testing"],
          contractBoundaries: ["@example/testing/postgres"],
          allowEmbeddedSqlite: ["@example/web"],
        }),
        Starship.ioWalls({ httpPackages: ["@example/http"], adapters: { maxFileBranches: 20 } }),
        Starship.e2e({ workspaces: ["@example/e2e"], allowImports: ["@example/db/schema/*"] }),
      ],
    });
    const built = toOxlintConfig(config, {
      root: dir,
      jsPlugins: [{ name: "oracle", specifier: "oracle-plugin" }],
    });
    const workspaces = [
      { name: "@example/web", dir: "apps/web", kind: "ui", uiServerPaths: ["src/server"] },
      { name: "@example/db", dir: "packages/db", kind: "platform" },
      { name: "@example/e2e", dir: "tooling/e2e", kind: "tooling" },
    ];
    const scope = { root: dir, workspaces };
    expect(optionsOf(built.rules?.["oracle/require-oracle-tests"])).toEqual({
      ...scope,
      e2e: ["@example/e2e"],
      harnesses: ["@example/testing"],
    });
    const ioWalls = {
      ...scope,
      databasePackage: "@example/db",
      ormPackages: ["orm"],
      httpPackages: ["@example/http"],
      maxBranches: 6,
      maxFileBranches: 20,
    };
    for (const rule of ["starship/io-imports", "starship/adapter-io"]) {
      expect(optionsOf(built.rules?.[rule]), rule).toEqual(ioWalls);
    }
    expect(optionsOf(built.rules?.["starship/adapter-branches"])).toEqual({
      ...ioWalls,
      guards: [
        { name: "@example/web", dir: "apps/web", kind: "ui", tests: false },
        { name: "@example/db", dir: "packages/db", kind: "platform", tests: false },
        { name: "@example/e2e", dir: "tooling/e2e", kind: "tooling", tests: false },
      ],
    });
    const packages = [
      { name: "@example/web", dir: "apps/web", exports: {} },
      { name: "@example/db", dir: "packages/db", exports: {} },
      { name: "@example/e2e", dir: "tooling/e2e", exports: {} },
    ];
    expect(optionsOf(built.rules?.["starship/contract-boundary"])).toEqual({
      ...scope,
      packages,
      databasePackage: "@example/db",
      ormPackages: ["orm"],
      httpPackages: ["@example/http"],
      contractBoundaries: ["@stacbuild/starship/testing/postgres", "@example/testing/postgres"],
    });
    for (const rule of ["starship/no-test-imports", "starship/adapter-imports"]) {
      expect(optionsOf(built.rules?.[rule]), rule).toEqual({ ...scope, packages });
    }
    expect(optionsOf(built.rules?.["starship/oracle-purity"])).toEqual({
      ...scope,
      packages,
      contractBoundaries: ["@stacbuild/starship/testing/postgres", "@example/testing/postgres"],
      allowEmbeddedSqlite: ["@example/web"],
    });
    const e2e = Option.getOrUndefined(
      Array.findFirst(built.overrides ?? [], (override) =>
        Record.has(override.rules ?? {}, "starship/e2e-no-retries"),
      ),
    );
    expect(e2e?.files).toEqual(["tooling/e2e/**"]);
    expect(e2e?.rules?.["starship/no-real-timers-in-tests"]).toBe("off");
    expect(optionsOf(e2e?.rules?.["starship/e2e-no-internal-imports"])).toEqual({
      ...scope,
      e2eWorkspaces: ["@example/e2e"],
      databasePackage: "@example/db",
      allowImports: ["@example/db/schema/*"],
    });

    const plain = toOxlintConfig(
      Starship.define({ workspaces: { packages: {} }, packs: [Starship.core()] }),
      { root: dir },
    );
    expect(optionsOf(plain.rules?.["starship/adapter-branches"])).toMatchObject({
      maxBranches: DEFAULT_ADAPTER_MAX_BRANCHES,
      maxFileBranches: DEFAULT_ADAPTER_MAX_FILE_BRANCHES,
      ormPackages: [],
      httpPackages: [],
    });
    expect(
      Array.some(plain.overrides ?? [], (override) =>
        Record.has(override.rules ?? {}, "starship/e2e-no-retries"),
      ),
    ).toBe(false);
  });
});

describe("refactoring steering", () => {
  test(
    "file-size names the split after the budget sentence: Context.Service classes, then I/O mixed with pure logic, then groups that never reference each other",
    linted(
      {
        config: starshipConfig({
          workspaces: { packages: { "@acme/orders": { kind: "domain" } } },
          packs: [
            { pack: "core" },
            { pack: "fileSize", budgets: [{ max: 3, paths: ["packages/*/src"] }] },
          ],
        }),
        files: {
          "package.json": ROOT("packages/*"),
          "packages/orders/package.json": pkg("@acme/orders"),
          "tsconfig.json": TSCONFIG,
          "packages/orders/src/services.ts": Array.join(
            [
              'import { Context } from "effect";',
              'export class Orders extends Context.Service<Orders, { readonly n: number }>()("acme/Orders") {}',
              'export class Refunds extends Context.Service<Refunds, { readonly n: number }>()("acme/Refunds") {}',
              'export class PayoutLedger extends Context.Service<PayoutLedger, { readonly n: number }>()("acme/PayoutLedger") {}',
              'export class HTTPClient extends Context.Service<HTTPClient, { readonly n: number }>()("acme/HTTPClient") {}',
              "",
            ],
            "\n",
          ),
          "packages/orders/src/mixed.ts": Array.join(
            [
              'import { sql } from "drizzle-orm";',
              "export const priceOf = (cents: number): number => cents * 2;",
              "export const applyDiscount = (cents: number): number => priceOf(cents) - 1;",
              "export const roundCents = (cents: number): number => Math.round(cents);",
              "export const taxOf = (cents: number): number => cents / 10;",
              "export const findOrder = (id: string) => sql`select ${id}`;",
              "export const saveOrder = (id: string) => sql`insert ${id}`;",
              'export const loadRates = () => fetch("https://rates.example");',
              "",
            ],
            "\n",
          ),
          "packages/orders/src/ledger.ts": Array.join(
            [
              'import type { Row } from "drizzle-orm";',
              'import { eq } from "drizzle-orm";',
              "export type Entry = { readonly id: string };",
              "export const balanceOf = (rows: ReadonlyArray<Row>): number => rows.length;",
              "export const findEntry = (id: string) => eq(id, id);",
              "",
            ],
            "\n",
          ),
          "packages/orders/src/repo/orders.ts": Array.join(
            [
              'import { eq } from "drizzle-orm";',
              "export const findOrder = (id: string) => eq(id, id);",
              "export const totalOf = (cents: number): number => cents * 2;",
              "export const taxOf = (cents: number): number => cents / 10;",
              "",
            ],
            "\n",
          ),
          "packages/orders/src/groups.ts": Array.join(
            [
              "export type Order = { readonly cents: number };",
              "export const orderTotal = (orders: ReadonlyArray<Order>): number => orders.length;",
              "export const roundCents = (cents: number): number => Math.round(cents);",
              "export const formatPrice = (cents: number): string => `${roundCents(cents)}`;",
              "export const backoffMs = 100;",
              "export const retryDelay = (attempt: number): number => attempt * backoffMs;",
              "export const lonely = 1;",
              "",
            ],
            "\n",
          ),
          "packages/orders/src/flat.ts": sourceLines(4),
        },
      },
      (diags) => {
        const sizeOf = (file: string): string | undefined =>
          messageOf(diags, "starship(file-size)", `packages/orders/src/${file}`);
        const way =
          " [care] In domain or vendor packages, move I/O out of the file: database queries to src/repo/, HTTP calls to src/http/, and each Context.Service into its own file, so pure logic sits where an oracle can own it. (run `starship explain starship/file-size`) Do not golf lines or rewrite branches to squeeze under the cap. Split or extract cleanly and re-run `starship check`.";
        expect(sizeOf("services.ts")).toBe(
          `packages/orders/src/services.ts has 5 lines of code, over its 3-line budget. It declares 4 Context.Service classes (Orders line 2, Refunds line 3, PayoutLedger line 4, and 1 more): move each into its own file: orders.ts, refunds.ts, payout-ledger.ts, and 1 more.${way}`,
        );
        expect(sizeOf("mixed.ts")).toBe(
          `packages/orders/src/mixed.ts has 8 lines of code, over its 3-line budget. It mixes database I/O (findOrder line 6, saveOrder line 7) and HTTP I/O (loadRates line 8) with pure logic (priceOf line 2, applyDiscount line 3, roundCents line 4, and 1 more): move the database I/O into packages/orders/src/repo/mixed.ts, the HTTP I/O into packages/orders/src/http/mixed.ts, and keep the pure functions where an oracle can own them.${way}`,
        );
        expect(sizeOf("ledger.ts")).toBe(
          `packages/orders/src/ledger.ts has 5 lines of code, over its 3-line budget. It mixes database I/O (findEntry line 5) with pure logic (balanceOf line 4): move the I/O into packages/orders/src/repo/ledger.ts and keep the pure functions where an oracle can own them.${way}`,
        );
        expect(sizeOf("repo/orders.ts")).toBe(
          `packages/orders/src/repo/orders.ts has 4 lines of code, over its 3-line budget. It mixes database I/O (findOrder line 2) with pure logic (totalOf line 3, taxOf line 4): move the pure functions out of this adapter into a module named after their concept, where an oracle can own them.${way}`,
        );
        expect(sizeOf("groups.ts")).toBe(
          `packages/orders/src/groups.ts has 7 lines of code, over its 3-line budget. It holds 3 groups that never reference each other: {Order, orderTotal}, {roundCents, formatPrice}, {backoffMs, retryDelay}: move each group into a module named after its concept.${way}`,
        );
        expect(sizeOf("flat.ts")).toBe(
          `packages/orders/src/flat.ts has 4 lines of code, over its 3-line budget.${way}`,
        );
      },
    ),
  );

  test(
    "adapter-branches lists each branch site by line and kind",
    linted(
      {
        config: starshipConfig({
          workspaces: { packages: { "@acme/orders": { kind: "domain" } } },
          packs: [
            { pack: "core" },
            { pack: "ioWalls", adapters: { maxBranches: 2, maxFileBranches: 50 } },
          ],
        }),
        files: {
          "package.json": ROOT("packages/*"),
          "packages/orders/package.json": pkg("@acme/orders"),
          "tsconfig.json": TSCONFIG,
          "packages/orders/src/repo/ledger.ts": lines(
            'import { eq } from "drizzle-orm";',
            "export function pick(id: string, flag: boolean): unknown {",
            "  if (flag) {",
            "    return eq(id, id);",
            "  }",
            "  return id.length > 0 && flag ? eq(id, id) : undefined;",
            "}",
          ),
        },
      },
      (diags) => {
        expect(
          messageOf(diags, "starship(adapter-branches)", "packages/orders/src/repo/ledger.ts"),
        ).toBe(
          "`pick` in adapter packages/orders/src/repo/ledger.ts has 3 branch points, over the 2-branch adapter budget. Branch points: line 3 (if), 6 (?:), 6 (&&). [care] Extract the decision into a pure function outside src/repo/ and src/http/, own it with an oracle, and call it from the adapter. (run `starship explain starship/adapter-branches`) Do not golf lines or rewrite branches to squeeze under the cap. Extract cleanly and re-run `starship check`.",
        );
      },
    ),
  );

  test(
    "boundary-imports puts the [care] move for the exact kind pair first, for kind-matrix, domain-vendor-isolation, and tooling-no-prod-import",
    linted(
      {
        config: starshipConfig(
          CORE_ONLY({
            "@acme/model": { kind: "shared" },
            "@acme/db": { kind: "platform" },
            "@acme/orders": { kind: "domain" },
            "@acme/billing": { kind: "domain" },
            "@acme/stripe": { kind: "vendor" },
            "@acme/paypal": { kind: "vendor" },
            "@acme/api": { kind: "service" },
            "@acme/worker": { kind: "service" },
            "@acme/web": { kind: "ui" },
            "@acme/kit": { kind: "tooling" },
          }),
        ),
        files: {
          "package.json": ROOT("packages/*", "apps/*", "tooling/*"),
          "packages/model/package.json": pkg("@acme/model"),
          "packages/db/package.json": pkg("@acme/db"),
          "packages/orders/package.json": pkg("@acme/orders"),
          "packages/billing/package.json": pkg("@acme/billing"),
          "packages/stripe/package.json": pkg("@acme/stripe"),
          "packages/paypal/package.json": pkg("@acme/paypal"),
          "apps/api/package.json": pkg("@acme/api"),
          "apps/worker/package.json": pkg("@acme/worker"),
          "tooling/kit/package.json": pkg("@acme/kit"),
          "tsconfig.json": TSCONFIG,
          "packages/model/src/index.ts": 'export { db } from "@acme/db";\n',
          "packages/db/src/index.ts": 'export { orders } from "@acme/orders";\n',
          "packages/orders/src/app.ts": 'export { api } from "@acme/api";\n',
          "packages/orders/src/vendor.ts": 'export { stripe } from "@acme/stripe";\n',
          "packages/orders/src/domain.ts": 'export { billing } from "@acme/billing";\n',
          "packages/orders/src/kit.ts": 'export { kit } from "@acme/kit";\n',
          "packages/stripe/src/domain.ts": 'export { orders } from "@acme/orders";\n',
          "packages/stripe/src/vendor.ts": 'export { paypal } from "@acme/paypal";\n',
          "apps/worker/src/index.ts": 'export { api } from "@acme/api";\n',
          "apps/web/package.json": pkg("@acme/web"),
          "apps/web/src/api.ts": 'export { api } from "@acme/api";\n',
          "tooling/kit/src/api.ts": 'export { api } from "@acme/api";\n',
        },
      },
      (diags) => {
        const firstWay = (file: string): string | undefined => {
          const message = messageOf(diags, "starship(boundary-imports)", file);
          return message === undefined
            ? undefined
            : Option.getOrUndefined(
                String.match(/ \[(?:safe|care|person)\] [^]*? \(run /)(message),
              )?.[0];
        };
        expect(firstWay("packages/model/src/index.ts")).toBe(
          " [care] Keep @acme/model (shared) pure: move the values it needs from @acme/db (platform) into @acme/model (shared), and make @acme/db (platform) depend on @acme/model (shared) instead. (run ",
        );
        expect(firstWay("packages/db/src/index.ts")).toBe(
          " [care] Invert the edge: @acme/db (platform) exposes a generic service or port, and @acme/orders (domain) or the service supplies the business-specific part. (run ",
        );
        expect(firstWay("packages/orders/src/app.ts")).toBe(
          " [care] Move what @acme/orders (domain) needs from @acme/api (service) down into @acme/orders (domain) or a shared package; @acme/api (service) keeps only wiring. (run ",
        );
        expect(firstWay("apps/worker/src/index.ts")).toBe(
          " [care] Move the code both services need into a domain package (rules) or a shared package (values), and have both services depend on it. (run ",
        );
        expect(firstWay("apps/web/src/api.ts")).toBe(
          " [care] Move the values both need into a shared package, and have @acme/web (ui) and @acme/api (service) depend on it. (run ",
        );
        expect(
          messageOf(diags, "starship(boundary-imports)", "tooling/kit/src/api.ts"),
        ).toBeUndefined();
        expect(firstWay("packages/orders/src/vendor.ts")).toBe(
          " [care] Declare a port (a Context.Service) in @acme/orders (domain) for what it needs from @acme/stripe (vendor), and let the service provide it with a Layer built on @acme/stripe (vendor). (run ",
        );
        expect(firstWay("packages/orders/src/domain.ts")).toBe(
          " [care] Declare a port in @acme/orders (domain) for the capability it needs from @acme/billing (domain), let the service wire @acme/billing (domain) into it, and move shared values into a shared package. (run ",
        );
        expect(firstWay("packages/stripe/src/domain.ts")).toBe(
          " [care] Move the types @acme/stripe (vendor) needs from @acme/orders (domain) into a shared package, or let @acme/orders (domain) declare the port @acme/stripe (vendor) implements and the service wire it. (run ",
        );
        expect(firstWay("packages/stripe/src/vendor.ts")).toBe(
          " [care] Move the values both vendors share into a shared or platform package, and let the service compose @acme/stripe (vendor) and @acme/paypal (vendor). (run ",
        );
        expect(firstWay("packages/orders/src/kit.ts")).toBe(
          " [safe] Move the dependency to devDependencies and use it only from tests. (run ",
        );
      },
    ),
  );

  const big = sourceLines(3);

  test(
    "the guard note names what guards the code: oracles and tests, oracles only, tests only, or nothing, by strict ownership of the file and the package's test files",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              "@acme/orders": { kind: "domain" },
              "@acme/pricing": { kind: "domain" },
              "@acme/crypto": { kind: "platform" },
              "@acme/api": { kind: "service" },
              "@acme/web": { kind: "service" },
              "@acme/web-plugin": { kind: "service" },
            },
          },
          packs: [
            { pack: "core" },
            {
              pack: "oracle",
              strict: [{ packages: ["@acme/crypto"], exclude: ["src/kms.ts"] }],
            },
            { pack: "fileSize", budgets: [{ max: 2, paths: ["packages/*/src", "apps/*/src"] }] },
            {
              pack: "thinShell",
              budgets: [
                { maxComplexity: 1, paths: ["apps/api/src/handlers", "packages/orders/src/shell"] },
              ],
            },
          ],
        }),
        files: {
          "package.json": ROOT("packages/*", "apps/*", "apps/web/plugin"),
          "packages/orders/package.json": pkg("@acme/orders"),
          "packages/pricing/package.json": pkg("@acme/pricing"),
          "packages/crypto/package.json": pkg("@acme/crypto"),
          "apps/api/package.json": pkg("@acme/api"),
          "apps/web/package.json": pkg("@acme/web"),
          "apps/web/plugin/package.json": pkg("@acme/web-plugin"),
          "tsconfig.json": TSCONFIG,
          "packages/orders/src/big.ts": big,
          "packages/orders/src/repo/big.ts": `import { eq } from "drizzle-orm";\nexport const find = eq;\n${big}`,
          "packages/orders/src/shell/run.ts":
            "export const run = (x: boolean, y: boolean): number => (x ? 1 : y ? 2 : 0);\n",
          "packages/orders/src/bad.ts": 'export { api } from "@acme/api";\n',
          "packages/orders/src/orders.oracle.test.ts": "export const law = 1;\n",
          "packages/pricing/src/big.ts": big,
          "packages/pricing/src/utils.ts": "export const value = 1;\n",
          "packages/crypto/src/hash.ts": big,
          "packages/crypto/src/kms.ts": big,
          "apps/api/src/big.ts": big,
          "apps/api/src/handlers/run.ts":
            "export const run = (x: boolean, y: boolean): number => (x ? 1 : y ? 2 : 0);\n",
          "apps/api/src/api.contract.test.ts": "export const contract = 1;\n",
          "apps/web/src/big.ts": big,
          "apps/web/node_modules/dep/dep.test.ts": "export const dep = 1;\n",
          "apps/web/plugin/src/plugin.contract.test.ts": "export const plugin = 1;\n",
        },
      },
      (diags) => {
        const fileSize = (file: string): string | undefined => {
          const message = messageOf(diags, "starship(file-size)", file);
          return message === undefined
            ? undefined
            : String.split(message, "(run `starship explain starship/file-size`)")[1];
        };
        const golf = " Do not golf lines or rewrite branches to squeeze under the cap.";
        expect(fileSize("packages/orders/src/big.ts")).toBe(
          `${golf} Oracles and tests guard this module: split or extract cleanly and re-run \`starship check\`.`,
        );
        expect(fileSize("packages/orders/src/repo/big.ts")).toBe(
          `${golf} Tests guard this package: split or extract cleanly and re-run \`starship check\`.`,
        );
        expect(fileSize("packages/pricing/src/big.ts")).toBe(
          `${golf} Oracles guard this module: split or extract cleanly and re-run \`starship check\`.`,
        );
        expect(fileSize("packages/crypto/src/hash.ts")).toBe(
          `${golf} Oracles guard this module: split or extract cleanly and re-run \`starship check\`.`,
        );
        expect(fileSize("packages/crypto/src/kms.ts")).toBe(
          `${golf} Split or extract cleanly and re-run \`starship check\`.`,
        );
        expect(fileSize("apps/api/src/big.ts")).toBe(
          `${golf} Tests guard this package: split or extract cleanly and re-run \`starship check\`.`,
        );
        expect(fileSize("apps/web/src/big.ts")).toBe(
          `${golf} Split or extract cleanly and re-run \`starship check\`.`,
        );

        const tail = (code: string, file: string): string | undefined => {
          const message = messageOf(diags, code, file);
          return message === undefined
            ? undefined
            : String.split(message, /\(run `starship explain [^`]+`\)/)[1];
        };
        expect(tail("starship(thin-shell)", "packages/orders/src/shell/run.ts")).toBe(
          `${golf} Oracles guard the code you extract to and tests guard this package: simplify or extract cleanly and re-run \`starship check\`.`,
        );
        expect(tail("starship(thin-shell)", "apps/api/src/handlers/run.ts")).toBe(
          `${golf} Tests guard this package: simplify or extract cleanly and re-run \`starship check\`.`,
        );
        expect(tail("starship(no-junk-drawer-files)", "packages/pricing/src/utils.ts")).toBe(
          " Do not rename the file to another vague name or move its exports into a new grab bag. Oracles guard this module: move each export cleanly and re-run `starship check`.",
        );
        expect(tail("starship(boundary-imports)", "packages/orders/src/bad.ts")).toBe(
          " Do not re-export, copy, or deep-import across the boundary to silence it. Oracles and tests guard this module: move the code cleanly and re-run `starship check`.",
        );
      },
    ),
  );

  test(
    "ignores .source/** by default, disables unicorn/prefer-top-level-await with Starship.effect(), and enforces wire-isolation in boundary-imports",
    linted(
      {
        config: starshipConfig(
          {
            workspaces: {
              packages: {
                "@acme/api": { kind: "service" },
                "@acme/web": { kind: "ui" },
                "@acme/orders": { kind: "domain" },
                "@acme/model": { kind: "shared" },
                "@acme/wire": { kind: "shared", wire: true },
                "@acme/e2e": { kind: "tooling" },
              },
            },
            packs: [{ pack: "core" }, { pack: "effect" }],
          },
          {
            jsPlugins: [
              {
                name: "starship-effect",
                specifier: new URL("../effect/plugin.ts", import.meta.url).pathname,
              },
            ],
          },
        ),
        files: {
          "package.json": ROOT("apps/*", "packages/*", "tooling/*"),
          "tsconfig.json": TSCONFIG,
          ".source/workflows/oracles.ts":
            'import { defineWorkflow } from "@tanstack-source/ci";\nexport default defineWorkflow("ci");\n',
          "apps/api/package.json": pkg("@acme/api"),
          "apps/api/src/index.ts": lines(
            'import { route } from "@acme/wire";',
            "declare const HttpRouter: { add(m: string, p: string, h: unknown): void };",
            "declare const Effect: { catch(fn: () => void): unknown };",
            "declare const media: { pipe(op: unknown): unknown };",
            'HttpRouter.add("GET", "/media/*", media.pipe(Effect.catch(() => undefined)));',
            "export const ok = route;",
          ),
          "apps/web/package.json": pkg("@acme/web"),
          "apps/web/src/index.ts":
            'import { route } from "@acme/wire";\nexport const ok = route;\n',
          "packages/orders/package.json": pkg("@acme/orders"),
          "packages/orders/src/index.ts":
            'import { route } from "@acme/wire";\nexport const bad = route;\n',
          "packages/model/package.json": pkg("@acme/model"),
          "packages/model/src/index.ts":
            'import { route } from "@acme/wire";\nexport const bad = route;\n',
          "packages/wire/package.json": pkg("@acme/wire"),
          "packages/wire/src/index.ts": 'export const route = "/ok";\n',
          "tooling/e2e/package.json": pkg("@acme/e2e"),
          "tooling/e2e/src/index.ts":
            'import { route } from "@acme/wire";\nexport const ok = route;\n',
        },
      },
      (diags) => {
        expect(Array.some(diags, (diag) => String.includes(".source/")(diag.filename))).toBe(false);
        expect(
          Array.some(
            diags,
            (diag) => diag.code === "eslint-plugin-unicorn(prefer-top-level-await)",
          ),
        ).toBe(false);
        expect(hitsFrom(diags, "starship(boundary-imports)")).toEqual({
          "packages/orders/src/index.ts": 1,
          "packages/model/src/index.ts": 1,
        });
        expect(
          messageOf(diags, "starship(boundary-imports)", "packages/model/src/index.ts"),
        ).toContain("starship/wire-isolation");
      },
    ),
  );
});
