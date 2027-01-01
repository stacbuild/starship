import { Array, Option, Order, Record, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSync } from "oxc-parser";
import { DEFAULT_MAX_STATEMENT_CHARS } from "../core/index.ts";
import { nodeEntries } from "./ast.ts";
import type { OracleWorkspaceOption } from "./lint.ts";
import { ORACLE_PLUGIN_NAME, ORACLE_RULE_META, ORACLE_RULES, oracleRules } from "./lint.ts";
import type { AstNode, RuleReport } from "./plugin.ts";
import { clearOraclePluginCaches, oraclePlugin } from "./plugin.ts";

const dirs: Array<string> = [];

afterEach(() => {
  clearOraclePluginCaches();
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function isNode(value: unknown): value is AstNode {
  return (
    typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"
  );
}

function linkParents(node: AstNode, parent: AstNode | null): void {
  Object.defineProperty(node, "parent", { value: parent, enumerable: false, configurable: true });
  for (const [key, value] of nodeEntries(node)) {
    if (key === "parent") {
      continue;
    }
    if (isNode(value)) {
      linkParents(value, node);
    } else if (Array.isArray(value)) {
      const items: ReadonlyArray<unknown> = value;
      for (const item of items) {
        if (isNode(item)) {
          linkParents(item, node);
        }
      }
    }
  }
}

function visit(node: AstNode, listeners: Readonly<Record<string, (node: AstNode) => void>>): void {
  listeners[node.type]?.(node);
  for (const [key, value] of nodeEntries(node)) {
    if (key === "parent") {
      continue;
    }
    if (isNode(value)) {
      visit(value, listeners);
    } else if (Array.isArray(value)) {
      const items: ReadonlyArray<unknown> = value;
      for (const item of items) {
        if (isNode(item)) {
          visit(item, listeners);
        }
      }
    }
  }
}

function lint(
  rule: string,
  filename: string,
  source: string,
  options: ReadonlyArray<unknown> = [],
): ReadonlyArray<string> {
  const definition = oraclePlugin.rules[rule];
  if (definition === undefined) {
    throw new Error(`no rule ${rule}`);
  }
  const parsed = parseSync(filename, source, { preserveParens: false });
  if (parsed.errors.length > 0) {
    throw new Error(
      `fixture does not parse: ${Array.join(
        Array.map(parsed.errors, (error) => error.message),
        "; ",
      )}`,
    );
  }
  const program: unknown = parsed.program;
  if (!isNode(program)) {
    throw new Error("oxc-parser returned no program");
  }
  linkParents(program, null);
  const messages: Array<string> = [];
  const listeners = definition.create({
    filename,
    options,
    report: (descriptor: RuleReport) => {
      messages.push(descriptor.message);
    },
  });
  visit(program, listeners);
  return messages;
}

type FixtureManifest = {
  readonly name: string;
};

function packageDir(manifest: FixtureManifest): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-oracle-plugin-"));
  dirs.push(dir);
  writeFileSync(
    join(dir, "package.json"),
    Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: manifest.name }),
    ),
  );
  mkdirSync(join(dir, "src"), { recursive: true });
  return dir;
}

const lines = (...parts: ReadonlyArray<string>): string => `${Array.join(parts, "\n")}\n`;

const ORACLE_FILE = "/repo/src/clamp.oracle.test.ts";

const statementOf = (length: number): string =>
  `For every order ${String.repeat(length - 16)("x")}`;

function oracleKeys(names: ReadonlyArray<string>): ReadonlyArray<string> {
  return Array.sort(
    Array.filter(names, (name) => String.startsWith(`${ORACLE_PLUGIN_NAME}/`)(name)),
    Order.make<string>((a, b) => String.localeCompare(b)(a)),
  );
}

type Placed = (file: string, source?: string) => ReadonlyArray<string>;

function placed(
  root: string,
  workspaces: ReadonlyArray<OracleWorkspaceOption>,
  e2e: ReadonlyArray<string> = [],
  browserBan: { readonly checkUiBrowserPureModules?: boolean } = {},
): Placed {
  return (file, source = "export {};\n") =>
    lint("require-oracle-tests", join(root, file), source, [
      { root, workspaces, e2e, harnesses: ["@acme/testing"], ...browserBan },
    ]);
}

const readability = (
  statement: string,
  options: ReadonlyArray<unknown> = [],
  file = ORACLE_FILE,
): ReadonlyArray<string> =>
  lint(
    "law-readability",
    file,
    lines(
      'import { oracleProperty } from "@stacbuild/starship/oracle";',
      `oracleProperty({ id: "law", law: { statement: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(statement))} } });`,
    ),
    options,
  );

const readmeAuthority = (text: string, file = ORACLE_FILE): ReadonlyArray<string> =>
  lint(
    "no-readme-authority",
    file,
    lines(
      'import { oracleProperty } from "@stacbuild/starship/oracle";',
      `const SOURCE = ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(text))};`,
      "oracleProperty({ id: 'law', law: { statement: 's', authority: `${SOURCE}` } });",
    ),
  );

describe("oracle Oxlint plugin", () => {
  test("ORACLE_RULES and oracleRules name exactly the rules the plugin defines, and allow the probe's short circuit", () => {
    const defined = Array.sort(
      Array.map(Record.keys(oraclePlugin.rules), (name) => `${ORACLE_PLUGIN_NAME}/${name}`),
      Order.make<string>((a, b) => String.localeCompare(b)(a)),
    );
    expect(oracleKeys(Record.keys(ORACLE_RULES))).toEqual(defined);
    expect(oracleKeys(Record.keys(oracleRules()))).toEqual(defined);
    expect(oracleKeys(Record.keys(ORACLE_RULE_META))).toEqual(defined);
    for (const [id, meta] of Record.toEntries(ORACLE_RULE_META)) {
      expect(meta.id).toBe(id);
    }
    expect(ORACLE_RULES["no-unused-expressions"]).toEqual(["error", { allowShortCircuit: true }]);
  });

  test("require-oracle-tests is on by default, and requireOracleTests passes the workspace table, E2E workspaces, and harnesses", () => {
    expect(ORACLE_RULES["oracle/require-oracle-tests"]).toBe("error");
    expect(oracleRules()["oracle/require-oracle-tests"]).toBe("error");
    const workspaces: ReadonlyArray<OracleWorkspaceOption> = [
      { name: "@a/web", dir: "apps/web", kind: "ui", uiServerPaths: ["src/server"] },
      { name: "@a/orders", dir: "packages/orders", kind: "domain", db: "orders" },
      { name: "@a/e2e", dir: "tooling/e2e", kind: "tooling" },
    ];
    expect(
      oracleRules({ requireOracleTests: { root: "/repo", workspaces, e2e: ["@a/e2e"] } })[
        "oracle/require-oracle-tests"
      ],
    ).toEqual(["error", { root: "/repo", workspaces, e2e: ["@a/e2e"] }]);
    for (const checkUiBrowserPureModules of [true, false]) {
      expect(
        oracleRules({ requireOracleTests: { checkUiBrowserPureModules } })[
          "oracle/require-oracle-tests"
        ],
      ).toEqual(["error", { checkUiBrowserPureModules }]);
    }
    expect(oracleRules({ maxWords: 24 })["oracle/law-readability"]).toEqual([
      "error",
      { maxWords: 24 },
    ]);
    expect(oracleRules({ allowTerms: ["rEUR"] })["oracle/law-readability"]).toEqual([
      "error",
      { allowTerms: ["rEUR"] },
    ]);
    for (const [maxStatementChars, maxCombinedChars] of [
      [1100, 1050],
      [2000, 1950],
      [750, 700],
      [40, 0],
    ] as const) {
      expect(oracleRules({ maxStatementChars })["oracle/no-sibling-law-sprawl"]).toEqual([
        "error",
        { maxCombinedChars },
      ]);
    }
    expect(oracleRules({ envPrefix: "APP" })["oracle/replayable-seed"]).toEqual([
      "error",
      { envPrefix: "APP" },
    ]);
    const harnessed = oracleRules({ testHarnesses: ["@acme/testing"], requireOracleTests: {} });
    expect(harnessed["oracle/no-unit-test"]).toEqual(["error", { harnesses: ["@acme/testing"] }]);
    expect(harnessed["oracle/require-oracle-tests"]).toEqual([
      "error",
      { harnesses: ["@acme/testing"] },
    ]);
    expect(
      oracleRules({
        testHarnesses: ["@acme/testing"],
        requireOracleTests: { harnesses: ["@acme/other"] },
      })["oracle/require-oracle-tests"],
    ).toEqual(["error", { harnesses: ["@acme/other"] }]);
  });

  describe("oracle/no-direct-tanstack", () => {
    test("blocks every direct import form of the oracle runtime and fast-check outside @stacbuild/starship/oracle", () => {
      const dir = packageDir({ name: "@example/orders" });
      const messages = lint(
        "no-direct-tanstack",
        join(dir, "src/orders.oracle.test.ts"),
        lines(
          'import { oracleProperty } from "@tanstack/oracles";',
          'import { oracleRoute } from "@tanstack/oracles/route";',
          'import fc from "fast-check";',
          'import type { Arbitrary } from "fast-check";',
          'import { test } from "@fast-check/vitest";',
          'export * from "@tanstack/oracles";',
          'export const later = () => import("fast-check");',
          'const cjs = require("@tanstack/oracles");',
          'const viaModule = module.require("fast-check");',
          'const viaGlobal = globalThis.require("@tanstack/oracles");',
          'const wrapped = require("fast-check" as string);',
          'import legacy = require("fast-check");',
          'export type Gen = import("fast-check").Arbitrary<number>;',
          "void [oracleProperty, oracleRoute, fc, test, cjs, viaModule, viaGlobal, wrapped, legacy];",
          "export type Other = Arbitrary<number>;",
        ),
      );
      expect(messages).toHaveLength(13);
      expect(messages[0]).toContain("@stacbuild/starship/oracle");
    });

    test("leaves Vitest, which @stacbuild/starship/oracle does not re-export, to starship/no-vitest", () => {
      const dir = packageDir({ name: "@example/orders" });
      expect(
        lint(
          "no-direct-tanstack",
          join(dir, "src/orders.contract.test.ts"),
          lines(
            'import { describe } from "vitest";',
            'import { defineConfig } from "vitest/config";',
            'import { it } from "@effect/vitest";',
            "void [describe, defineConfig, it];",
          ),
        ),
      ).toEqual([]);
    });

    test("allows @stacbuild/starship/oracle imports, a local require, and direct imports inside the facade's src/oracle directory", () => {
      const host = packageDir({ name: "@example/orders" });
      expect(
        lint(
          "no-direct-tanstack",
          join(host, "src/orders.oracle.test.ts"),
          lines(
            'import { fc, oracleProperty } from "@stacbuild/starship/oracle";',
            'import { oracleRoute } from "@stacbuild/starship/oracle/route";',
            "const require = (name: string): string => name;",
            'void [fc, oracleProperty, oracleRoute, require("fast-check")];',
          ),
        ),
      ).toEqual([]);
      const facade = packageDir({ name: "@stacbuild/starship" });
      expect(
        lint(
          "no-direct-tanstack",
          join(facade, "src/oracle/index.ts"),
          lines(
            'export { oracleProperty } from "@tanstack/oracles";',
            'export * as fc from "fast-check";',
          ),
        ),
      ).toEqual([]);
      expect(
        lint(
          "no-direct-tanstack",
          join(facade, "src/core/policy.oracle.test.ts"),
          lines('import fc from "fast-check";', "void fc;"),
        ),
      ).toHaveLength(1);
    });
  });

  describe("oracle/no-unit-test", () => {
    test("reports each it/test registration in an oracle file, once per chained registration", () => {
      const messages = lint(
        "no-unit-test",
        ORACLE_FILE,
        lines(
          'import { expect, it, test } from "vitest";',
          'it("clamps", () => { expect(1).toBe(1); });',
          'test("clamps too", () => { expect(1).toBe(1); });',
          'test.skip("skipped", () => undefined);',
          'it.each([1, 2])("each %i", () => undefined);',
          'test.only("focused", () => undefined);',
        ),
      );
      expect(messages).toHaveLength(5);
      expect(messages[0]).toContain("oracleProperty");
    });

    test("follows aliased, namespace, default, global, harness, local alias, and wrapped registrars", () => {
      const messages = lint(
        "no-unit-test",
        ORACLE_FILE,
        lines(
          'import { it as check } from "vitest";',
          'import * as V from "vitest";',
          'import nodeTest from "node:test";',
          'import { it as effectIt } from "@acme/testing";',
          'import { test as bunTest } from "bun:test";',
          'check("aliased", () => undefined);',
          'V.it("namespace", () => undefined);',
          'V.test.skip("namespace modifier", () => undefined);',
          'nodeTest("node default", () => undefined);',
          'effectIt.effect("harness", () => undefined);',
          'globalThis.it("global object", () => undefined);',
          'globalThis.test.each([1])("global each %i", () => undefined);',
          "const local = bunTest;",
          'local("local alias", () => undefined);',
          'it.concurrent("unimported global", () => undefined);',
          '(check as typeof check)("wrapped", () => undefined);',
          'check!("non-null", () => undefined);',
        ),
        [{ harnesses: ["@acme/testing"] }],
      );
      expect(messages).toHaveLength(11);
    });

    test("always knows Starship's own harness, @effect/vitest by default, and other test harnesses only when configured", () => {
      const own = lines(
        'import { it } from "@stacbuild/starship/testing";',
        'it.effect("own harness", () => undefined);',
      );
      expect(lint("no-unit-test", ORACLE_FILE, own)).toHaveLength(1);
      expect(
        lint("no-unit-test", ORACLE_FILE, own, [{ harnesses: ["@acme/testing"] }]),
      ).toHaveLength(1);
      const source = lines(
        'import { it as effect } from "@effect/vitest";',
        'import { it } from "@acme/testing";',
        'effect.effect("default harness", () => undefined);',
        'it.effect("configured harness", () => undefined);',
      );
      expect(lint("no-unit-test", ORACLE_FILE, source)).toHaveLength(1);
      expect(
        lint("no-unit-test", ORACLE_FILE, source, [{ harnesses: ["@acme/testing"] }]),
      ).toHaveLength(1);
      expect(
        lint("no-unit-test", ORACLE_FILE, source, [
          { harnesses: ["@acme/testing", "@effect/vitest"] },
        ]),
      ).toHaveLength(2);
    });

    test("allows oracleProperty, describe, it.todo, shadowed names, non-registrar members, and plain tests outside oracle files", () => {
      expect(
        lint(
          "no-unit-test",
          "/repo/src/clamp.oracle.property.test.ts",
          lines(
            'import { oracleProperty } from "@stacbuild/starship/oracle";',
            'import { describe, it } from "vitest";',
            'it.todo("a law for negative bounds");',
            'describe("clamp", () => { oracleProperty({ id: "x", check: () => undefined }); });',
            "export const trimmed = [' a '].map((it) => it.trim());",
            "const test = /a/;",
            'export const matched = test.test("a");',
            "export const named = it.name;",
            "function local(test: (name: string) => void): void { test('param'); }",
            "void local;",
          ),
        ),
      ).toEqual([]);
      expect(
        lint("no-unit-test", "/repo/src/clamp.test.ts", 'it("plain", () => undefined);\n'),
      ).toEqual([]);
    });
  });

  describe("oracle/oracle-property-only", () => {
    test("reports raw campaigns through fc from @stacbuild/starship/oracle and from fast-check, .prop, and legacy APIs", () => {
      const messages = lint(
        "oracle-property-only",
        ORACLE_FILE,
        lines(
          'import { fc, fc as gen, createOracleReach } from "@stacbuild/starship/oracle";',
          'import * as raw from "fast-check";',
          'import fastCheck, { assert } from "fast-check";',
          'import { test } from "@fast-check/vitest";',
          'import { runOracleCampaign } from "@tanstack/oracles";',
          "fc.assert(fc.property(fc.integer(), () => true));",
          "gen.check(gen.property(gen.integer(), () => true));",
          "raw.assert(raw.property(raw.nat(), () => true));",
          "fastCheck.check(fastCheck.property(fastCheck.nat(), () => true));",
          "assert(fc.property(fc.nat(), () => true));",
          'test.prop([fc.nat()])("prop", () => true);',
          "void [createOracleReach, runOracleCampaign];",
        ),
      );
      expect(
        Array.filter(messages, (message) => String.includes("raw campaign")(message)),
      ).toHaveLength(6);
      expect(
        Array.filter(messages, (message) => String.includes("retired campaign API")(message)),
      ).toHaveLength(2);
    });

    test("follows destructuring, local aliases, call/apply/bind, wrappers, and namespace access", () => {
      const messages = lint(
        "oracle-property-only",
        ORACLE_FILE,
        lines(
          'import * as O from "@stacbuild/starship/oracle";',
          'import { fc } from "@stacbuild/starship/oracle";',
          "const { assert: run } = fc;",
          "const f = fc;",
          "const property = fc.property(fc.nat(), () => true);",
          "run(property);",
          "f.assert(property);",
          "fc.assert.call(undefined, property);",
          "fc.check.apply(undefined, [property]);",
          "fc.assert.bind(undefined, property)();",
          "(fc as typeof fc).assert(property);",
          "fc!.check(property);",
          "O.fc.assert(property);",
          "O.createOracleReach();",
          "O.runOracleCampaign();",
        ),
      );
      expect(
        Array.filter(messages, (message) => String.includes("raw campaign")(message)),
      ).toHaveLength(8);
      expect(
        Array.filter(messages, (message) => String.includes("retired campaign API")(message)),
      ).toHaveLength(2);
    });

    test("allows generators, unrelated assert methods, and raw campaigns outside oracle files", () => {
      expect(
        lint(
          "oracle-property-only",
          ORACLE_FILE,
          lines(
            'import { fc } from "@stacbuild/starship/oracle";',
            "const runner = { assert: (value: unknown) => value, check: () => true };",
            "export const arbitrary = fc.record({ value: fc.integer(), low: fc.nat() });",
            "runner.assert(arbitrary);",
            "runner.check();",
            "runner.assert.call(undefined, arbitrary);",
          ),
        ),
      ).toEqual([]);
      expect(
        lint(
          "oracle-property-only",
          "/repo/src/clamp.property.test.ts",
          lines(
            'import { fc } from "@stacbuild/starship/oracle";',
            "fc.assert(fc.property(fc.nat(), () => true));",
          ),
        ),
      ).toEqual([]);
    });
  });

  describe("oracle/pure-model", () => {
    test("reports ambient time, randomness, and scheduling in model, check, reached, and predict, through same-file helpers", () => {
      const messages = lint(
        "pure-model",
        "/repo/src/queue.oracle.test.ts",
        lines(
          'import { oracleProperty, pass } from "@stacbuild/starship/oracle";',
          'import { oracleProperty as upstream } from "@tanstack/oracles";',
          "function stamp(): number { return performance.now(); }",
          "const delayed = (): number => { setTimeout(() => undefined, 1); return 0; };",
          "function nested(): number { return delayed(); }",
          "function expected(): number { return Math.random(); }",
          "oracleProperty({",
          "  id: 'queue',",
          "  model: (plan: number) => plan + Date.now(),",
          "  check: () => (Math.random() > 2 ? pass : pass),",
          "  reached: () => [String(new Date())],",
          "  predict() { return { id: crypto.randomUUID() === '' }; },",
          "  driver: () => undefined,",
          "});",
          "upstream({ id: 'helpers', model: () => stamp() + nested(), check: () => pass });",
          "const options = { id: 'named', model: expected, check: () => (queueMicrotask(() => undefined), pass) };",
          "oracleProperty(options);",
        ),
      );
      expect(messages).toHaveLength(8);
      expect(Array.some(messages, (message) => String.includes("`Date.now()`")(message))).toBe(
        true,
      );
      expect(
        Array.some(messages, (message) =>
          String.includes("`stamp()`, which reaches `performance.now()`")(message),
        ),
      ).toBe(true);
      expect(
        Array.some(messages, (message) =>
          String.includes("`nested()`, which reaches `setTimeout()`")(message),
        ),
      ).toBe(true);
      expect(
        Array.filter(messages, (message) => String.includes("calls `Math.random()`")(message)),
      ).toHaveLength(2);
    });

    test("follows globals through globalThis and global, node:crypto, process timers, aliases, wrappers, and nested declarations", () => {
      const messages = lint(
        "pure-model",
        "/repo/src/queue.oracle.test.ts",
        lines(
          'import * as O from "@stacbuild/starship/oracle";',
          'import { randomUUID } from "node:crypto";',
          'import nodeCrypto from "crypto";',
          "const now = Date.now;",
          "const { random } = Math;",
          'describe("queue", () => {',
          "  function helper(): number { return process.uptime(); }",
          "  const options = { id: 'nested', model: () => helper(), check: () => O.pass };",
          "  O.oracleProperty(options);",
          "});",
          "O.oracleProperty({",
          "  id: 'globals',",
          "  model: () => new globalThis.Date(),",
          "  check: () => (globalThis.Date(), O.pass),",
          "  reached: () => [global.Date.now(), global.setTimeout(() => undefined, 1)],",
          "  predict: () => ({ a: randomUUID(), b: nodeCrypto.randomBytes(4), c: process.hrtime(), d: process.hrtime.bigint() }),",
          "});",
          "O.oracleProperty({",
          "  id: 'aliases',",
          "  model: () => now() + random(),",
          "  check: () => ((Date as DateConstructor).now(), O.pass),",
          "  reached: Date.now,",
          "} satisfies Record<string, unknown>);",
        ),
      );
      expect(messages).toHaveLength(13);
      expect(
        Array.some(messages, (message) =>
          String.includes("`helper()`, which reaches `process.uptime()`")(message),
        ),
      ).toBe(true);
      expect(
        Array.some(messages, (message) => String.includes("`crypto.randomBytes()`")(message)),
      ).toBe(true);
    });

    test("reports a helper on a cycle wherever it is called, once the cycle's other branch proves it impure", () => {
      const messages = lint(
        "pure-model",
        "/repo/src/queue.oracle.test.ts",
        lines(
          'import { oracleProperty, pass } from "@stacbuild/starship/oracle";',
          "function a(): number { return b() + c(); }",
          "function b(): number { return a(); }",
          "function c(): number { return Date.now(); }",
          "oracleProperty({ id: 'cycle', model: () => a(), check: () => (b(), pass) });",
        ),
      );
      expect(messages).toHaveLength(2);
      expect(
        Array.some(messages, (message) => String.includes("`b()`, which reaches")(message)),
      ).toBe(true);
    });

    test("allows an ambient driver, dated constants, pure helpers, computed keys, and an unrelated oracleProperty", () => {
      expect(
        lint(
          "pure-model",
          "/repo/src/queue.oracle.test.ts",
          lines(
            'import { differs, oracleProperty, pass } from "@stacbuild/starship/oracle";',
            "const epoch = (): number => new Date(0).getTime();",
            "const model = 'driver';",
            "function even(n: number): boolean { return n === 0 ? true : odd(n - 1); }",
            "function odd(n: number): boolean { return n === 0 ? false : even(n - 1); }",
            "oracleProperty({",
            "  id: 'queue',",
            "  model: (plan: number) => plan + epoch() + Number(even(plan)),",
            "  check: (_plan: number, trace: ReadonlyArray<{ value: unknown }>, expected: number) =>",
            "    differs('size', 'queue', trace[0]?.value, expected) ?? pass,",
            "  [model]: () => Date.now(),",
            "  driver: (_plan: number, observe: (checkpoint: string, value: unknown) => void) => {",
            "    observe('size', Date.now());",
            "  },",
            "});",
          ),
        ),
      ).toEqual([]);
      expect(
        lint(
          "pure-model",
          "/repo/src/queue.oracle.test.ts",
          lines(
            "function oracleProperty(options: { model: () => number }): number { return options.model(); }",
            "oracleProperty({ model: () => Date.now() });",
          ),
        ),
      ).toEqual([]);
    });
  });

  describe("oracle/replayable-seed", () => {
    test("reports ambient and hardcoded seeds, global fast-check configuration, and replay variables", () => {
      const messages = lint(
        "replayable-seed",
        ORACLE_FILE,
        lines(
          'import { fc, oracleFixedSeed } from "@stacbuild/starship/oracle";',
          "export const histories = { fixedSeeds: [1, Date.now()], runs: 10 };",
          "export const sampled = fc.sample(fc.nat(), { seed: 42, numRuns: 1 });",
          "fc.configureGlobal({ numRuns: 1000 });",
          "process.env.ORACLE_SEED = '7';",
          "export const path = process.env['ORACLE_PATH'];",
          "export const parameters = oracleFixedSeed(Math.random());",
          "export const ambient = { seed: performance.now() };",
        ),
      );
      expect(messages).toHaveLength(7);
      expect(Array.every(messages, (message) => String.includes("ORACLE_SEED")(message))).toBe(
        true,
      );
    });

    test("follows destructured and global replay variables, namespaces, aliases, and seeds held in locals", () => {
      const messages = lint(
        "replayable-seed",
        ORACLE_FILE,
        lines(
          'import * as O from "@stacbuild/starship/oracle";',
          'import { fc, oracleFixedSeed as fixed } from "@stacbuild/starship/oracle";',
          "const { ORACLE_SEED } = process.env;",
          "export const unit = globalThis.process.env.ORACLE_UNIT;",
          "export const sampled = O.fc.sample(fc.nat(), { seed: 42 });",
          "export const parameters = O.oracleFixedSeed(Math.random());",
          "export const aliased = fixed(Date.now());",
          "const seedFromRandom = Math.random();",
          "export const histories = { fixedSeeds: [seedFromRandom] };",
          "const options = { seed: 42 };",
          "export const held = fc.sample(fc.nat(), options);",
          "const SEED = 7;",
          "export const constant = fc.statistics(fc.nat(), () => '', { seed: SEED });",
          "export const wrapped = fc.sample(fc.nat(), { seed: 42 } satisfies object);",
          "void ORACLE_SEED;",
        ),
      );
      expect(messages).toHaveLength(9);
    });

    test("allows declared fixed seeds, domain seed fields, shadowed process objects, and unrelated environment variables", () => {
      expect(
        lint(
          "replayable-seed",
          ORACLE_FILE,
          lines(
            'import { fc, oracleFixedSeed } from "@stacbuild/starship/oracle";',
            "export const histories = { fixedSeeds: [1, 2, -3], runs: 10 };",
            "export const parameters = oracleFixedSeed(7, { numRuns: 5 });",
            "export const bracket = fc.record({ seed: fc.nat(), team: fc.string() });",
            "export const team = fc.constant({ seed: 1, team: 'blue' });",
            "export const entry = { seed: 3, team: 'blue' };",
            "export const database = process.env.DATABASE_PATH;",
            "function local(process: { env: Record<string, string> }): string | undefined {",
            "  return process.env.ORACLE_SEED;",
            "}",
            "void local;",
          ),
        ),
      ).toEqual([]);
    });

    test("follows a configured environment prefix", () => {
      const source = lines(
        "export const a = process.env.APP_SEED;",
        "export const b = process.env.ORACLE_SEED;",
      );
      const messages = lint("replayable-seed", ORACLE_FILE, source, [{ envPrefix: "APP" }]);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain("APP_SEED");
    });
  });

  describe("oracle/probe-form", () => {
    const guard =
      "  const probing = typeof process === 'undefined' ? false : process.env.NODE_ENV !== 'production';";

    test("accepts the exact strippable probe form, with or without one cast, in nested blocks, and type-level declarations", () => {
      expect(
        lint(
          "probe-form",
          "/repo/src/queue.ts",
          lines(
            "declare global { var __oracleProbe: ((name: string, condition: unknown) => void) | undefined; }",
            "export function take(queue: Array<number>): number | undefined {",
            guard,
            "  probing && globalThis.__oracleProbe?.('queue#empty', queue.length === 0);",
            "  probing && (globalThis as { __oracleProbe?: (name: string, condition: unknown) => void }).__oracleProbe?.('queue#full', queue.length > 9);",
            "  if (queue.length > 0) {",
            "    probing && globalThis.__oracleProbe?.('queue#nonEmpty.head', queue[0] === 0);",
            "  }",
            "  switch (queue.length) {",
            "    case 1: {",
            "      probing && globalThis.__oracleProbe?.('queue#single', true);",
            "      break;",
            "    }",
            "  }",
            "  return queue.shift();",
            "}",
          ),
        ),
      ).toEqual([]);
    });

    test("reports every other probe shape in production source", () => {
      const messages = lint(
        "probe-form",
        "/repo/src/queue.ts",
        lines(
          "const probing = typeof process === 'undefined' ? false : process.env.NODE_ENV !== 'production';",
          "probing && globalThis.__oracleProbe?.('queue#module', true);",
          "export function unguarded(count: number): void {",
          "  globalThis.__oracleProbe?.('queue#bare', count > 0);",
          "}",
          "export function wrong(count: number): number {",
          guard,
          "  probing && globalThis.__oracleProbe('queue#required', count > 0);",
          "  probing && globalThis.__oracleProbe?.('empty', count > 0);",
          "  probing && globalThis.__oracleProbe?.('queue#effect', count++);",
          "  probing && globalThis['__oracleProbe']?.('queue#computed', count > 0);",
          "  probing && globalThis[`__oracleProbe`]?.('queue#template', count > 0);",
          "  if (probing) globalThis.__oracleProbe?.('queue#if', count > 0);",
          "  return count;",
          "}",
          "export function lets(count: number): void {",
          "  let probing = typeof process === 'undefined' ? false : process.env.NODE_ENV !== 'production';",
          "  probing && globalThis.__oracleProbe?.('queue#let', count > 0);",
          "  probing = false;",
          "}",
        ),
      );
      expect(messages).toHaveLength(9);
      expect(messages[0]).toContain("probing && globalThis.__oracleProbe?.(");
    });

    test("rejects a guard that is not a lexical const binding before the probe, a computed or optional NODE_ENV, and a destructured hook", () => {
      const messages = lint(
        "probe-form",
        "/repo/src/queue.ts",
        lines(
          "export function parameter(probing: boolean): void {",
          "  probing && globalThis.__oracleProbe?.('queue#parameter', true);",
          "}",
          "export function sibling(): void {",
          "  {",
          guard,
          "  }",
          "  probing && globalThis.__oracleProbe?.('queue#sibling', true);",
          "}",
          "export function after(): void {",
          "  probing && globalThis.__oracleProbe?.('queue#after', true);",
          guard,
          "}",
          "export function shadowed(): void {",
          guard,
          "  {",
          "    let probing = true;",
          "    probing && globalThis.__oracleProbe?.('queue#shadowed', true);",
          "  }",
          "}",
          "export function pair(): void {",
          "  const probing = typeof process === 'undefined' ? false : process.env.NODE_ENV !== 'production', other = 1;",
          "  probing && globalThis.__oracleProbe?.('queue#pair', other > 0);",
          "}",
          "export function computed(): void {",
          "  const probing = typeof process === 'undefined' ? false : process.env['NODE_ENV'] !== 'production';",
          "  probing && globalThis.__oracleProbe?.('queue#computed', true);",
          "}",
          "export function optional(): void {",
          "  const probing = typeof process === 'undefined' ? false : process.env?.NODE_ENV !== 'production';",
          "  probing && globalThis.__oracleProbe?.('queue#optional', true);",
          "}",
          "export function destructured(): void {",
          "  const { __oracleProbe: hook } = globalThis;",
          "  hook?.('queue#destructured', true);",
          "}",
        ),
      );
      expect(messages).toHaveLength(8);
    });

    test("leaves test files and testkits alone", () => {
      const source = "globalThis.__oracleProbe?.('queue#bare', true);\n";
      for (const file of [
        "/repo/src/queue.test.ts",
        "/repo/src/queue.oracle.test.ts",
        "/repo/src/queue.contract.test.ts",
        "/repo/src/queue.e2e.test.ts",
        "/repo/src/queue.testkit.ts",
        "/repo/src/Queue.TestKit.TSX",
      ]) {
        expect(lint("probe-form", file, source), file).toEqual([]);
      }
      expect(lint("probe-form", "/repo/src/queue.ts", source)).toHaveLength(1);
    });
  });

  describe("oracle/require-oracle-tests", () => {
    const WORKSPACES: ReadonlyArray<OracleWorkspaceOption> = [
      { name: "@example/web", dir: "apps/web", kind: "ui", uiServerPaths: ["src/server"] },
      { name: "@example/spa", dir: "apps/spa", kind: "ui" },
      { name: "@example/kit", dir: "packages/kit", kind: "ui" },
      { name: "@example/api", dir: "apps/api", kind: "service" },
      { name: "@example/orders", dir: "packages/orders", kind: "domain", db: "orders" },
      { name: "@example/rain", dir: "packages/rain", kind: "vendor" },
      { name: "@example/sellers", dir: "packages/sellers", kind: "vendor", vendorParsers: true },
      { name: "@example/browser", dir: "packages/browser", kind: "vendor", vendorDrivers: true },
      { name: "@example/billing", dir: "packages/billing", kind: "domain", domainReads: true },
      { name: "@example/wire", dir: "packages/wire", kind: "shared", sharedSchemas: true },
      { name: "@example/db", dir: "packages/db", kind: "platform" },
      { name: "@example/model", dir: "packages/model", kind: "shared" },
      { name: "@example/ci", dir: "tooling/ci", kind: "tooling" },
      { name: "@example/e2e", dir: "tooling/e2e", kind: "tooling" },
      { name: "@acme/testing", dir: "packages/testing", kind: "platform" },
    ];

    const NON_E2E = Array.filter(WORKSPACES, (workspace) => workspace.name !== "@example/e2e");

    const repo = (): Placed =>
      placed(packageDir({ name: "@example/repo" }), WORKSPACES, ["@example/e2e"]);

    const strictRepo = (): Placed =>
      placed(packageDir({ name: "@example/repo" }), WORKSPACES, ["@example/e2e"], {
        checkUiBrowserPureModules: true,
      });

    const EXPLAIN = "(run `starship explain oracle/require-oracle-tests`)";

    const HIDDEN_TESTS = {
      "src/bun-import.ts": lines(
        'import { expect, test } from "bun:test";',
        "export const runner = [expect, test];",
      ),
      "src/vitest-import.ts": lines('import * as V from "vitest";', "export const runner = V;"),
      "src/dynamic.ts": 'export const runner = import("node:test");\n',
      "src/required.ts": 'export const runner: unknown = require("@jest/globals");\n',
      "src/global.ts": 'test("hidden", () => undefined);\n',
      "src/global-describe.ts": 'describe.skip("hidden", () => undefined);\n',
      "src/harness.ts": lines(
        'import { it } from "@acme/testing";',
        'it.effect("hidden", () => undefined);',
      ),
    };

    const HELPERS = {
      "src/types-only.ts": lines(
        'import type { Mock } from "bun:test";',
        'import { type Assertion } from "vitest";',
        "export type Helper = Mock<() => void> | Assertion<number>;",
      ),
      "src/fixtures.ts": lines(
        'import { database } from "@acme/testing";',
        "export const fixture = database;",
      ),
      "src/shadowed.ts": lines(
        "const test = (name: string): number => name.length;",
        'export const length = test("a");',
        "export const trimmed = [' a '].map((it) => it.trim());",
      ),
    };

    test("rejects every test file that names no test kind, in every workspace kind", () => {
      const check = repo();
      const generic = [
        "src/a.test.ts",
        "src/a.spec.ts",
        "src/a_test.ts",
        "src/a.smoke.test.ts",
        "src/a.oracle.smoke.test.ts",
        "src/a.oracle-x.test.ts",
        "src/a.oracle.property.test.ts",
        "src/A.Test.TSX",
      ];
      for (const workspace of NON_E2E) {
        for (const name of generic) {
          const file = `${workspace.dir}/${name}`;
          const messages = check(file);
          expect(messages, file).toHaveLength(1);
          expect(messages[0], file).toContain(name);
          expect(messages[0], file).toContain(EXPLAIN);
        }
      }
    });

    test("allows oracle tests anywhere but in service and ui workspaces, and e2e tests nowhere outside a declared E2E workspace", () => {
      const check = repo();
      for (const workspace of NON_E2E) {
        const shell = workspace.kind === "service" || workspace.kind === "ui";
        for (const name of [
          "src/a.oracle.test.ts",
          "src/deep/A.Oracle.Test.TSX",
          "a.oracle.test.mjs",
        ]) {
          const messages = check(`${workspace.dir}/${name}`);
          expect(messages, `${workspace.name} ${name}`).toHaveLength(shell ? 1 : 0);
        }
        const e2e = `${workspace.dir}/src/a.e2e.test.ts`;
        expect(check(e2e), e2e).toHaveLength(1);
      }
      expect(check("apps/api/src/a.oracle.test.ts")[0]).toContain(
        "src/a.oracle.test.ts is an oracle test, and a service workspace holds none: move the pure logic and its laws into a domain, vendor, platform, or shared package.",
      );
    });

    test("a generic test name gets the rename its workspace kind allows", () => {
      const check = repo();
      const hint = (dir: string): string | undefined => check(`${dir}/src/a.test.ts`)[0];
      for (const dir of ["apps/api", "apps/web", "apps/spa", "packages/kit"]) {
        expect(hint(dir), dir).toContain("rename it to <name>.contract.test.<ext>, or move pure");
        expect(hint(dir), dir).not.toContain(".oracle.test.");
        expect(hint(dir), dir).not.toContain("ui.serverPaths");
      }
      expect(hint("packages/model")).toContain("rename it to <name>.oracle.test.<ext>.");
      expect(hint("packages/wire")).toContain(
        "rename it to <name>.oracle.test.<ext> or <name>.contract.test.<ext>.",
      );
      expect(hint("packages/orders")).toContain(
        "rename it to <name>.oracle.test.<ext> or <name>.contract.test.<ext>.",
      );
    });

    test("places contract tests by workspace kind: anywhere in service, platform, and tooling, anywhere in a ui workspace, under src/repo or src/http in domain and vendor, under src/parsers, src/drivers, or src/reads too where the workspace turns them on, in shared only under src/schemas when it turns that on", () => {
      const check = repo();
      const allowed = [
        "apps/api/src/a.contract.test.ts",
        "apps/api/a.contract.test.ts",
        "apps/web/src/server/a.contract.test.ts",
        "apps/web/src/server/api/a.contract.test.ts",
        "apps/web/src/a.contract.test.ts",
        "apps/web/src/features/a.contract.test.ts",
        "apps/web/src/serverless/a.contract.test.ts",
        "apps/spa/src/server/a.contract.test.ts",
        "packages/kit/src/a.contract.test.ts",
        "packages/db/src/a.contract.test.ts",
        "packages/testing/src/postgres/a.contract.test.ts",
        "tooling/ci/src/a.contract.test.ts",
        "packages/orders/src/repo/a.contract.test.ts",
        "packages/orders/src/repo/deep/a.contract.test.ts",
        "packages/orders/src/http/a.contract.test.ts",
        "packages/rain/src/http/a.contract.test.ts",
        "packages/rain/src/repo/a.contract.test.ts",
        "packages/sellers/src/http/a.contract.test.ts",
        "packages/sellers/src/parsers/a.contract.test.ts",
        "packages/sellers/src/parsers/shopify/a.contract.test.ts",
        "packages/browser/src/http/a.contract.test.ts",
        "packages/browser/src/drivers/a.contract.test.ts",
        "packages/browser/src/drivers/shopify/a.contract.test.ts",
        "packages/billing/src/repo/a.contract.test.ts",
        "packages/billing/src/reads/a.contract.test.ts",
        "packages/billing/src/reads/orders/a.contract.test.ts",
        "packages/wire/src/schemas/a.contract.test.ts",
        "packages/wire/src/schemas/orders/a.contract.test.ts",
      ];
      const refused = [
        "packages/orders/src/a.contract.test.ts",
        "packages/orders/src/shell/a.contract.test.ts",
        "packages/orders/src/repository/a.contract.test.ts",
        "packages/orders/lib/src/repo/a.contract.test.ts",
        "packages/rain/src/a.contract.test.ts",
        "packages/rain/src/httpd/a.contract.test.ts",
        "packages/rain/src/parsers/a.contract.test.ts",
        "packages/sellers/src/a.contract.test.ts",
        "packages/sellers/src/_shared/a.contract.test.ts",
        "packages/sellers/src/parsersx/a.contract.test.ts",
        "packages/sellers/src/drivers/a.contract.test.ts",
        "packages/rain/src/drivers/a.contract.test.ts",
        "packages/browser/src/a.contract.test.ts",
        "packages/browser/src/parsers/a.contract.test.ts",
        "packages/browser/src/driversx/a.contract.test.ts",
        "packages/model/src/a.contract.test.ts",
        "packages/model/src/repo/a.contract.test.ts",
        "packages/model/src/http/a.contract.test.ts",
        "packages/model/src/schemas/a.contract.test.ts",
        "packages/orders/src/reads/a.contract.test.ts",
        "packages/billing/src/a.contract.test.ts",
        "packages/billing/src/readsx/a.contract.test.ts",
        "packages/billing/src/schemas/a.contract.test.ts",
        "packages/wire/src/a.contract.test.ts",
        "packages/wire/src/schemasx/a.contract.test.ts",
        "packages/wire/src/reads/a.contract.test.ts",
      ];
      for (const file of allowed) {
        expect(check(file), file).toEqual([]);
      }
      for (const file of refused) {
        const messages = check(file);
        expect(messages, file).toHaveLength(1);
        expect(messages[0], file).toContain("contract");
        expect(messages[0], file).toContain(EXPLAIN);
      }
      expect(check("packages/orders/src/a.contract.test.ts")[0]).toContain("src/repo");
      expect(check("packages/browser/src/a.contract.test.ts")[0]).toContain("src/drivers");
      expect(check("packages/sellers/src/a.contract.test.ts")[0]).not.toContain("src/drivers");
    });

    test("checkUiBrowserPureModules: false places ui tests like the default", () => {
      const check = placed(packageDir({ name: "@example/repo" }), WORKSPACES, [], {
        checkUiBrowserPureModules: false,
      });
      for (const dir of ["apps/web", "apps/spa", "packages/kit"]) {
        expect(check(`${dir}/src/a.contract.test.ts`), dir).toEqual([]);
        expect(check(`${dir}/src/a.oracle.test.ts`), dir).toHaveLength(1);
        expect(check(`${dir}/src/a.test.ts`), dir).toHaveLength(1);
      }
    });

    test("checkUiBrowserPureModules: true keeps ui contract tests under ui.serverPaths, allows none without them, and leaves every other kind alone", () => {
      const check = strictRepo();
      for (const file of [
        "apps/web/src/server/a.contract.test.ts",
        "apps/web/src/server/api/a.contract.test.ts",
        "apps/api/src/a.contract.test.ts",
        "packages/db/src/a.contract.test.ts",
        "packages/orders/src/repo/a.contract.test.ts",
      ]) {
        expect(check(file), file).toEqual([]);
      }
      for (const file of [
        "apps/web/src/a.contract.test.ts",
        "apps/web/src/serverless/a.contract.test.ts",
      ]) {
        expect(check(file), file).toHaveLength(1);
        expect(check(file)[0], file).toContain("outside src/server, where a ui workspace keeps");
      }
      for (const dir of ["apps/spa", "packages/kit"]) {
        expect(check(`${dir}/src/server/a.contract.test.ts`)[0], dir).toContain(
          "is a contract test, and this ui workspace allows none",
        );
        const generic = check(`${dir}/src/a.test.ts`)[0];
        expect(generic, dir).toContain(
          "this ui workspace has no ui.serverPaths and holds no tests, so move pure logic into a shared package that owns oracle tests, or drive the page from an E2E workspace",
        );
        expect(generic, dir).not.toContain(".contract.test.<ext>");
      }
      expect(check("apps/web/src/a.test.ts")[0]).toContain(
        "rename it to <name>.contract.test.<ext> under ui.serverPaths, or move pure logic into a package that owns oracle tests",
      );
      for (const dir of ["apps/web", "apps/spa"]) {
        expect(check(`${dir}/src/a.oracle.test.ts`), dir).toHaveLength(1);
      }
    });

    test("an E2E workspace holds e2e tests only, and an undeclared tooling workspace holds none", () => {
      const check = repo();
      expect(check("tooling/e2e/tests/checkout.e2e.test.ts")).toEqual([]);
      expect(check("tooling/e2e/src/Checkout.E2E.Test.TS")).toEqual([]);
      for (const name of ["src/a.oracle.test.ts", "src/a.contract.test.ts", "src/a.test.ts"]) {
        const file = `tooling/e2e/${name}`;
        expect(check(file), file).toHaveLength(1);
      }
      expect(check("tooling/ci/tests/checkout.e2e.test.ts")).toHaveLength(1);
      const unlisted = placed(packageDir({ name: "@example/repo" }), WORKSPACES);
      expect(unlisted("tooling/e2e/tests/checkout.e2e.test.ts")).toHaveLength(1);
    });

    test("judges a file by its longest owning workspace, relative to that workspace, and skips files no workspace owns", () => {
      const root = packageDir({ name: "@example/solo" });
      const nested = placed(root, [
        { name: "@example/root", dir: ".", kind: "tooling" },
        { name: "@example/orders", dir: "packages/orders", kind: "domain" },
      ]);
      expect(nested("scripts/a.contract.test.ts")).toEqual([]);
      expect(nested("packages/orders/src/a.contract.test.ts")).toHaveLength(1);
      expect(nested("packages/orders/src/repo/a.contract.test.ts")).toEqual([]);
      expect(nested("packages/orders-extra/src/a.contract.test.ts")).toEqual([]);

      const solo = placed(root, [{ name: "@example/solo", dir: ".", kind: "domain" }]);
      expect(solo("src/orders.test.ts")).toHaveLength(1);
      expect(solo("src/repo/orders.contract.test.ts")).toEqual([]);
      expect(solo("src/orders.contract.test.ts")).toHaveLength(1);

      const scoped = repo();
      expect(scoped("scripts/a.test.ts")).toEqual([]);
      expect(scoped("scripts/hidden.ts", HIDDEN_TESTS["src/global.ts"])).toEqual([]);
      expect(scoped("packages/orders/src/types.d.ts", HIDDEN_TESTS["src/bun-import.ts"])).toEqual(
        [],
      );
      expect(
        scoped("packages/orders/src/types.ts", HIDDEN_TESTS["src/bun-import.ts"]),
      ).toHaveLength(1);
    });

    test("a testkit may import test runners and expect, but registers no test", () => {
      const check = repo();
      const support = lines(
        'import { expect, test as base } from "bun:test";',
        'import { describe } from "vitest";',
        'import { it } from "@acme/testing";',
        "export const same = (a: number, b: number): void => expect(a).toBe(b);",
        "export const runners = [base, describe, it];",
        "const test = (name: string): number => name.length;",
        'export const length = test("a");',
      );
      for (const workspace of WORKSPACES) {
        const file = `${workspace.dir}/src/orders.testkit.ts`;
        expect(check(file, support), file).toEqual([]);
      }
      const registering = lines(
        'import { describe, expect, it } from "bun:test";',
        'import { it as effectIt } from "@acme/testing";',
        'import { oracleProperty } from "@stacbuild/starship/oracle";',
        'it("a", () => expect(1).toBe(1));',
        'describe.skip("b", () => undefined);',
        'test.each([1])("c", () => undefined);',
        'effectIt.effect("d", () => undefined);',
        'oracleProperty({ id: "e" });',
      );
      for (const workspace of WORKSPACES) {
        const file = `${workspace.dir}/src/World.TestKit.TSX`;
        const messages = check(file, registering);
        expect(messages, file).toHaveLength(5);
        expect(
          Array.map(messages, (message) =>
            String.slice(
              0,
              String.indexOf("`")(String.slice(1)(message)).pipe(
                Option.map((index) => index + 2),
                Option.getOrElse(() => 0),
              ),
            )(message),
          ),
        ).toEqual(["`it`", "`describe.skip`", "`test.each`", "`it.effect`", "`oracleProperty`"]);
        expect(messages[0], file).toContain("testkit");
        expect(messages[0], file).toContain(EXPLAIN);
      }
    });

    test("a production file outside tooling and test-harness workspaces holds no test code", () => {
      const check = repo();
      const checked = Array.filter(
        NON_E2E,
        (workspace) => workspace.kind !== "tooling" && workspace.name !== "@acme/testing",
      );
      expect(Array.map(checked, (workspace) => workspace.kind)).toEqual([
        "ui",
        "ui",
        "ui",
        "service",
        "domain",
        "vendor",
        "vendor",
        "vendor",
        "domain",
        "shared",
        "platform",
        "shared",
      ]);
      for (const workspace of checked) {
        for (const [name, source] of Record.toEntries(HIDDEN_TESTS)) {
          const file = `${workspace.dir}/${name}`;
          const messages = check(file, source);
          expect(messages, file).toHaveLength(1);
          expect(messages[0], file).toContain(`${file} is production code`);
          expect(messages[0], file).toContain(`\`kind: "${workspace.kind}"\``);
        }
        for (const [name, source] of Record.toEntries(HELPERS)) {
          expect(check(`${workspace.dir}/${name}`, source), `${workspace.dir}/${name}`).toEqual([]);
        }
      }
      for (const dir of ["tooling/ci", "tooling/e2e", "packages/testing"]) {
        for (const [name, source] of Record.toEntries(HIDDEN_TESTS)) {
          expect(check(`${dir}/${name}`, source), `${dir}/${name}`).toEqual([]);
        }
      }
    });
  });

  describe("oracle/law-concise", () => {
    test("reports a statement over maxChars after collapsing whitespace, following consts, templates, and joins", () => {
      const messages = lint(
        "law-concise",
        ORACLE_FILE,
        lines(
          'import { oracleProperty } from "@stacbuild/starship/oracle";',
          'import { oracleProperty as upstream } from "@tanstack/oracles";',
          `const LONG = "${statementOf(40)}";`,
          "const LAW = { statement: `${LONG} and more`, authority: 'ADR 1' };",
          "oracleProperty({ id: 'long', law: LAW });",
          `upstream({ id: 'joined', law: { statement: ["${statementOf(20)}", "${statementOf(20)}"].join(" ") } });`,
          `oracleProperty({ id: 'spaced', law: { statement: "${statementOf(30)}      \\n      tail" } });`,
          `oracleProperty({ id: 'fits', law: { statement: "${statementOf(30)}" } });`,
          "oracleProperty({ id: 'opaque', law: { statement: makeStatement() } });",
          `notOracle({ law: { statement: "${statementOf(80)}" } });`,
        ),
        [{ maxChars: 30 }],
      );
      expect(messages).toEqual([
        expect.stringContaining(
          "This law.statement has 49 characters, over the 30-character limit.",
        ),
        expect.stringContaining(
          "This law.statement has 41 characters, over the 30-character limit.",
        ),
        expect.stringContaining(
          "This law.statement has 35 characters, over the 30-character limit.",
        ),
      ]);
      expect(messages[0]).toContain("(run `starship explain oracle/law-concise`)");
    });

    test("defaults to DEFAULT_MAX_STATEMENT_CHARS and ignores files that are not oracle files", () => {
      const source = lines(
        'import { oracleProperty } from "@stacbuild/starship/oracle";',
        `oracleProperty({ id: 'at-limit', law: { statement: "${statementOf(DEFAULT_MAX_STATEMENT_CHARS)}" } });`,
        `oracleProperty({ id: 'over', law: { statement: "${statementOf(DEFAULT_MAX_STATEMENT_CHARS + 1)}" } });`,
      );
      expect(lint("law-concise", ORACLE_FILE, source)).toEqual([
        expect.stringContaining(
          `has ${DEFAULT_MAX_STATEMENT_CHARS + 1} characters, over the ${DEFAULT_MAX_STATEMENT_CHARS}-character limit`,
        ),
      ]);
      expect(lint("law-concise", "/repo/src/clamp.test.ts", source)).toEqual([]);
    });
  });

  describe("oracle/law-readability", () => {
    test("is on by default and accepts short active sentences, bullets, templates, URLs, and protocol names", () => {
      expect(ORACLE_RULES["oracle/law-readability"]).toBe("error");
      expect(
        readability(
          Array.join(
            [
              "A ticket link opens /event/<slug> on iOS, macOS, iPhone, and iCloud.",
              "Clients talk over gRPC with mTLS to https://example.com/a?x=1&&fooBar=2.",
              'The seat is left of the aisle. "It works." The check ends (every time.) Next step runs.',
              "Callers get read access. Buyers get released tickets. Sellers get named errors.",
              "",
              "* A star bullet stands on its own line",
              "* So two star bullets never merge into one long sentence",
              "- The token has the form v1.<iv>.<tag>.<ciphertext> in base64url.",
              "- A buyer pays in rUSD. The seller signs with ed25519.",
              `- ${String.repeat(19)("word ")}end.`,
            ],
            "\n",
          ),
        ),
      ).toEqual([]);
    });

    test("counts words per sentence and per line, without the bullet mark, against maxWords, including wrapped lines", () => {
      const twentyOne = `${String.repeat(20)("word ")}end.`;
      expect(readability(`A refund pays once. ${twentyOne}\n- ${twentyOne}`)).toEqual([
        expect.stringContaining("has 21 words, over the 20-word limit"),
        expect.stringContaining("has 21 words, over the 20-word limit"),
      ]);
      expect(
        readability(
          `${String.trim(String.repeat(10)("word "))}\n${String.repeat(10)("word ")}end.`,
        ),
      ).toEqual([expect.stringContaining("has 21 words, over the 20-word limit")]);
      expect(readability("- One two three.\n- One two three four.", [{ maxWords: 3 }])).toEqual([
        expect.stringContaining('"One two three four." has 4 words, over the 3-word limit'),
      ]);
    });

    test("reports semicolons, proof preambles, passive verbs, formulas, and internal identifiers, each once per sentence", () => {
      expect(readability("The refund pays once; the ledger balances.")).toEqual([
        expect.stringContaining("joins clauses with a semicolon"),
      ]);
      for (const word of ["For every", "for each", "FOR ALL", "For any"]) {
        expect(readability(`Refunds pay. ${word} order, it ships.`), word).toEqual([
          expect.stringContaining("opens like a formal proof"),
        ]);
      }
      expect(readability("It ships for every order.")).toEqual([]);
      expect(
        readability(
          "A fee is deducted and orders Were  Refused. Keys are never ignored, a row isn't stored, items are being fetched, and data is no longer stored.",
        ),
      ).toEqual([
        expect.stringContaining("uses the passive voice (`is deducted`, `Were Refused`)"),
        expect.stringContaining(
          "uses the passive voice (`are never ignored`, `isn't stored`, `are being fetched`, `is no longer stored`)",
        ),
      ]);
      expect(readability("The order is late and the seller was asleep.")).toEqual([]);
      for (const formula of [
        "a = b",
        "a && b",
        "a || b",
        "a <= b",
        "a >= b",
        "a === b",
        "a !== b",
        "a == b",
        "a != b",
        "a => b",
      ]) {
        expect(readability(`The total holds ${formula}.`), formula).toEqual([
          expect.stringContaining("holds a code formula"),
        ]);
      }
      const named = readability(
        "The offer copies priceMinor, sameSecret, settle(), and priceMinor.",
      );
      expect(named).toEqual([
        expect.stringContaining(
          "names internal identifiers (`priceMinor`, `sameSecret`, `settle()`)",
        ),
      ]);
      expect(named[0]).toEndWith("(run `starship explain oracle/law-readability`)");
    });

    test("reports the passive of an action that hides who acts", () => {
      for (const action of Array.map(
        String.split(
          "approved revoked sent reported logged created saved refused accepted declined skipped ignored dropped returned cleared written charged billed dispatched emitted published notified retried queued cancelled canceled read",
          " ",
        ),
        (participle) => `is ${participle}`,
      )) {
        expect(readability(`The request ${action} once.`), action).toEqual([
          expect.stringContaining(`uses the passive voice (\`${action}\`); name who acts`),
        ]);
      }
      for (const phrase of [
        "must be sent",
        "will be charged",
        "may be read",
        "should not be sent",
        "could have been sent",
      ]) {
        expect(readability(`The email ${phrase} once.`), phrase).toHaveLength(1);
      }
    });

    test("accepts a state and an ability in plain English", () => {
      for (const phrase of [
        ...Array.map(
          String.split(
            "deleted expired verified blocked found known set held paid reached closed open locked signed linked matched",
            " ",
          ),
          (state) => `is ${state}`,
        ),
        "is not found",
        "was never paid",
        "is no longer blocked",
        "must be verified",
        "cannot be read",
        "can be read",
        "can not be read",
        "can't be read",
        "can only be read",
        "cannot be decoded",
        "cannot be reached",
        "cannot be parsed",
        "could not be read",
        "couldn't be read",
      ]) {
        expect(readability(`The bio ${phrase} today.`), phrase).toEqual([]);
      }
      expect(
        readability(
          Array.join(
            [
              "A check approves a Membership Request when a linked bio holds its code.",
              "- Acme reads the bios in turn and stops at the first with the code.",
              "- An expired code approves nothing.",
              "- A request that Acme already approved or denied is closed to the check.",
              "- Acme withdraws the request when its account is deleted, and reads no bio.",
              "- The request stays pending while Stripe or Instagram cannot be reached.",
            ],
            "\n",
          ),
        ),
      ).toEqual([]);
    });

    test("adds allowTerms to the built-in terms, ignores other files, and fails closed when law, law.statement, or law.limits is imported or non-static", () => {
      const options = [{ allowTerms: ["priceMinor"] }];
      expect(readability("The offer copies priceMinor in base64url.", options)).toEqual([]);
      expect(readability("The offer copies feeMinor.", options)).toHaveLength(1);
      expect(readability("a = b;", [], "/repo/src/clamp.test.ts")).toEqual([]);
      expect(
        lint(
          "law-readability",
          ORACLE_FILE,
          lines(
            'import { oracleProperty } from "@stacbuild/starship/oracle";',
            'import { IMPORTED_LAW, IMPORTED_LIMITS, IMPORTED_SPEC, IMPORTED_STATEMENT } from "./shared.testkit.ts";',
            globalThis.String
              .raw`const RULES = ["Orders ship once", "Fees are sent"].join("\n- ");`,
            "oracleProperty({ id: 'const', law: { statement: RULES } });",
            "oracleProperty({ id: 'imported-law', law: IMPORTED_LAW });",
            "oracleProperty({ id: 'imported-statement', law: { statement: IMPORTED_STATEMENT } });",
            "oracleProperty({ id: 'imported-limits', law: { statement: 'Orders ship once.', limits: IMPORTED_LIMITS } });",
            "oracleProperty({ id: 'opaque', law: { statement: make('a = b;') } });",
            "oracleProperty({ id: 'lawless' });",
            "oracleProperty(IMPORTED_SPEC);",
            "function register() { const LOCAL = { statement: 'Orders ship once.' }; oracleProperty({ id: 'local', law: LOCAL }); }",
            "void register;",
            "notOracle({ law: { statement: 'a = b;' } });",
          ),
        ),
      ).toEqual([
        expect.stringContaining('"Fees are sent" uses the passive voice (`are sent`)'),
        expect.stringContaining(
          'oracleProperty "imported-law" has no statically resolvable `law`.',
        ),
        expect.stringContaining(
          'oracleProperty "imported-statement" has no statically resolvable `law.statement`.',
        ),
        expect.stringContaining(
          'oracleProperty "imported-limits" has a `law.limits` that is not statically resolvable.',
        ),
        expect.stringContaining(
          'oracleProperty "opaque" has no statically resolvable `law.statement`.',
        ),
        expect.stringContaining('oracleProperty "lawless" has no statically resolvable `law`.'),
        expect.stringContaining("oracleProperty has no statically resolvable `law`."),
        expect.stringContaining('oracleProperty "local" has no statically resolvable `law`.'),
      ]);
    });
  });

  describe("oracle/no-fake-attribution", () => {
    test("reports a person or GitHub approval stamp in law.authority and allows a documented source", () => {
      const messages = lint(
        "no-fake-attribution",
        ORACLE_FILE,
        lines(
          'import { oracleProperty } from "@stacbuild/starship/oracle";',
          "const WHO = 'Ada Lovelace (GitHub ada)';",
          "const STAMPED = { statement: 'For every a, a.', authority: `Decision by ${WHO}, 2026-01-02: refunds cap.` };",
          "oracleProperty({ id: 'stamped', law: STAMPED });",
          "oracleProperty({ id: 'login', law: { statement: 's', authority: 'Approved (github ada) on review' } });",
          "oracleProperty({ id: 'documented', law: { statement: 's', authority: 'packages/orders/GLOSSARY.md, Refund' } });",
          "oracleProperty({ id: 'github-word', law: { statement: 's', authority: 'GitHub webhooks spec, section 2' } });",
          "oracleProperty({ id: 'none', law: { statement: 's' } });",
        ),
      );
      expect(messages).toEqual([
        expect.stringContaining("This law.authority carries a person's approval stamp"),
        expect.stringContaining("This law.authority carries a person's approval stamp"),
      ]);
      expect(messages[0]).toContain("(run `starship explain oracle/no-fake-attribution`)");
    });
  });

  describe("oracle/no-readme-authority", () => {
    test("is on by default and reports a repository README.md as the authority", () => {
      expect(ORACLE_RULES["oracle/no-readme-authority"]).toBe("error");
      for (const text of [
        "README.md",
        "./README.md",
        "readme.md",
        "packages/domains/profile/README.md#rules",
        "packages/domains/profile/README.md:12",
        globalThis.String.raw`packages\domains\profile\Readme.MD`,
        "packages/domains/membership/README.md, A check of the bios",
        "The rule is in README.md.",
        "RFC 9110 and (packages/orders/README.md)",
      ]) {
        expect(readmeAuthority(text), text).toEqual([
          expect.stringContaining("This law.authority points at a README.md."),
        ]);
      }
      expect(readmeAuthority("README.md")[0]).toContain(
        "Do NOT create a new ADR or Markdown doc to restate behavioral rules that oracles.lock already owns.",
      );
      expect(readmeAuthority("README.md")[0]).toEndWith(
        "(run `starship explain oracle/no-readme-authority`)",
      );
    });

    test("allows other sources, an upstream README, a missing or computed authority, and other files", () => {
      for (const text of [
        "docs/adr/0012-bio-verification.md, Decision",
        "GLOSSARY.md, Membership Request",
        "RFC 9110, section 15.5.5",
        "https://github.com/ulid/spec/blob/master/README.md",
        "node_modules/@standard-schema/spec/README.md",
        "docs/NOT-README.md",
        "docs/OLDREADME.md",
        "docs/README.mdx",
        "README.md.txt",
        "The README names no rule",
      ]) {
        expect(readmeAuthority(text), text).toEqual([]);
      }
      expect(readmeAuthority("README.md", "/repo/src/clamp.contract.test.ts")).toEqual([]);
      expect(
        lint(
          "no-readme-authority",
          ORACLE_FILE,
          lines(
            'import { oracleProperty } from "@stacbuild/starship/oracle";',
            "oracleProperty({ id: 'none', law: { statement: 's' } });",
            "oracleProperty({ id: 'computed', law: { statement: 's', authority: make('README.md') } });",
            "notOracle({ law: { statement: 's', authority: 'README.md' } });",
          ),
        ),
      ).toEqual([]);
    });
  });
});
