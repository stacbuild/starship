import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseSync } from "oxc-parser";
import { ORACLE_PLUGIN_NAME, ORACLE_RULE_META, ORACLE_RULES, oracleRules } from "./lint.ts";
import type { AstNode, RuleReport } from "./plugin.ts";
import { clearOraclePluginCaches, oraclePlugin } from "./plugin.ts";

const dirs: Array<string> = [];

afterEach(() => {
  clearOraclePluginCaches();
  kinds.clear();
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
  for (const [key, value] of Object.entries(node)) {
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
  for (const [key, value] of Object.entries(node)) {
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
      `fixture does not parse: ${parsed.errors.map((error) => error.message).join("; ")}`,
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
  readonly kind?: string;
};

const kinds = new Map<string, string>();

function packageDir(manifest: FixtureManifest): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-oracle-plugin-"));
  dirs.push(dir);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: manifest.name }));
  mkdirSync(join(dir, "src"), { recursive: true });
  if (manifest.kind !== undefined) {
    kinds.set(dir, manifest.kind);
  }
  return dir;
}

const lines = (...parts: ReadonlyArray<string>): string => `${parts.join("\n")}\n`;

const ORACLE_FILE = "/repo/src/clamp.oracle.test.ts";

const statementOf = (length: number): string => `For every order ${"x".repeat(length - 16)}`;

function oracleKeys(names: ReadonlyArray<string>): ReadonlyArray<string> {
  return names
    .filter((name) => name.startsWith(`${ORACLE_PLUGIN_NAME}/`))
    .toSorted((a, b) => a.localeCompare(b));
}

type RequireOptions = {
  readonly frozen?: ReadonlyArray<string>;
  readonly oracleOnlyKinds?: ReadonlyArray<string>;
  readonly oracleOrSmokeKinds?: ReadonlyArray<string>;
};

function checkRequired(
  dir: string,
  file: string,
  source = "export {};\n",
  options: RequireOptions = {},
): ReadonlyArray<string> {
  const kind = kinds.get(dir);
  const workspaces = kind === undefined ? [] : [{ name: "@example/fixture", dir: "src", kind }];
  return lint("require-oracle-tests", join(dir, file), source, [
    { root: dir, workspaces, harnesses: ["@acme/testing"], ...options },
  ]);
}

describe("oracle Oxlint plugin", () => {
  test("ORACLE_RULES and oracleRules name exactly the rules the plugin defines, and allow the probe's short circuit", () => {
    const defined = Object.keys(oraclePlugin.rules)
      .map((name) => `${ORACLE_PLUGIN_NAME}/${name}`)
      .toSorted((a, b) => a.localeCompare(b));
    expect(oracleKeys(Object.keys(ORACLE_RULES))).toEqual(defined);
    expect(oracleKeys(Object.keys(oracleRules()))).toEqual(defined);
    expect(oracleKeys(Object.keys(ORACLE_RULE_META))).toEqual(defined);
    for (const [id, meta] of Object.entries(ORACLE_RULE_META)) {
      expect(meta.id).toBe(id);
    }
    expect(ORACLE_RULES["no-unused-expressions"]).toEqual(["error", { allowShortCircuit: true }]);
  });

  test("require-oracle-tests stays off until requireOracleTests is configured", () => {
    expect(oracleRules()["oracle/require-oracle-tests"]).toBe("off");
    expect(
      oracleRules({
        requireOracleTests: {
          root: "/repo",
          oracleOnlyKinds: ["domain"],
          oracleOrSmokeKinds: ["app"],
          frozen: ["packages/a/src/x.test.ts"],
        },
      })["oracle/require-oracle-tests"],
    ).toEqual([
      "error",
      {
        root: "/repo",
        oracleOnlyKinds: ["domain"],
        oracleOrSmokeKinds: ["app"],
        frozen: ["packages/a/src/x.test.ts"],
      },
    ]);
    expect(oracleRules({ envPrefix: "APP" })["oracle/replayable-seed"]).toEqual([
      "error",
      { envPrefix: "APP" },
    ]);
    const harnessed = oracleRules({
      testHarnesses: ["@acme/testing"],
      requireOracleTests: { frozen: [] },
    });
    expect(harnessed["oracle/no-unit-test"]).toEqual(["error", { harnesses: ["@acme/testing"] }]);
    expect(harnessed["oracle/require-oracle-tests"]).toEqual([
      "error",
      { frozen: [], harnesses: ["@acme/testing"] },
    ]);
  });

  describe("oracle/no-direct-tanstack", () => {
    test("blocks every direct import form of the oracle runtime, fast-check, and Vitest outside @stacbuild/starship/oracle", () => {
      const dir = packageDir({ name: "@example/orders", kind: "domain" });
      const messages = lint(
        "no-direct-tanstack",
        join(dir, "src/orders.oracle.test.ts"),
        lines(
          'import { oracleProperty } from "@tanstack/oracles";',
          'import { oracleRoute } from "@tanstack/oracles/route";',
          'import fc from "fast-check";',
          'import type { Arbitrary } from "fast-check";',
          'import { test } from "@fast-check/vitest";',
          'import { describe } from "vitest";',
          'import { defineConfig } from "vitest/config";',
          'export * from "@tanstack/oracles";',
          'export const later = () => import("fast-check");',
          'const cjs = require("@tanstack/oracles");',
          'const viaModule = module.require("fast-check");',
          'const viaGlobal = globalThis.require("@tanstack/oracles");',
          'const wrapped = require("fast-check" as string);',
          'import legacy = require("fast-check");',
          'export type Gen = import("fast-check").Arbitrary<number>;',
          "void [oracleProperty, oracleRoute, fc, test, describe, defineConfig, cjs, viaModule, viaGlobal, wrapped, legacy];",
          "export type Other = Arbitrary<number>;",
        ),
      );
      expect(messages).toHaveLength(15);
      expect(messages[0]).toContain("@stacbuild/starship/oracle");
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

    test("knows @effect/vitest by default, and other test harnesses only when configured", () => {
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
      expect(messages.filter((message) => message.includes("raw campaign"))).toHaveLength(6);
      expect(messages.filter((message) => message.includes("retired campaign API"))).toHaveLength(
        2,
      );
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
      expect(messages.filter((message) => message.includes("raw campaign"))).toHaveLength(8);
      expect(messages.filter((message) => message.includes("retired campaign API"))).toHaveLength(
        2,
      );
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
      expect(messages.some((message) => message.includes("`Date.now()`"))).toBe(true);
      expect(
        messages.some((message) =>
          message.includes("`stamp()`, which reaches `performance.now()`"),
        ),
      ).toBe(true);
      expect(
        messages.some((message) => message.includes("`nested()`, which reaches `setTimeout()`")),
      ).toBe(true);
      expect(messages.filter((message) => message.includes("calls `Math.random()`"))).toHaveLength(
        2,
      );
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
        messages.some((message) =>
          message.includes("`helper()`, which reaches `process.uptime()`"),
        ),
      ).toBe(true);
      expect(messages.some((message) => message.includes("`crypto.randomBytes()`"))).toBe(true);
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
      expect(messages.some((message) => message.includes("`b()`, which reaches"))).toBe(true);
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
      expect(messages.every((message) => message.includes("ORACLE_SEED"))).toBe(true);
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

    test("leaves test and oracle files alone", () => {
      const source = "globalThis.__oracleProbe?.('queue#bare', true);\n";
      expect(lint("probe-form", "/repo/src/queue.test.ts", source)).toEqual([]);
      expect(lint("probe-form", "/repo/src/queue.oracle.test.ts", source)).toEqual([]);
    });
  });

  describe("oracle/require-oracle-tests", () => {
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

    const check = checkRequired;

    test("a single-package repository's root workspace at '.' owns every file under the root", () => {
      const dir = packageDir({ name: "@example/solo" });
      const solo = (kind: string): ReadonlyArray<unknown> => [
        {
          root: dir,
          workspaces: [{ name: "@example/solo", dir: ".", kind }],
          harnesses: ["@acme/testing"],
          frozen: [],
        },
      ];
      const findings = (kind: string): ReadonlyArray<string> =>
        lint("require-oracle-tests", join(dir, "src/orders.test.ts"), "export {};\n", solo(kind));
      expect(findings("domain")).toHaveLength(1);
      expect(findings("tooling")).toEqual([]);
    });

    test("oracle-only kinds allow only oracle files and frozen legacy tests, and find test code in any file", () => {
      for (const kind of ["domain", "shared", "vendor"]) {
        const dir = packageDir({ name: `@example/${kind}`, kind });
        const frozen = { frozen: ["./src/legacy.test.ts"] };
        expect(check(dir, "src/orders.test.ts", undefined, frozen), kind).toHaveLength(1);
        expect(check(dir, "src/orders.spec.ts", undefined, frozen)[0]).toContain(
          `\`kind: "${kind}"\``,
        );
        expect(check(dir, "src/orders.smoke.test.ts")[0]).toContain("a smoke test file");
        expect(check(dir, "src/orders.smoke.test.ts")[0]).toContain(
          "(run `starship explain oracle/require-oracle-tests`)",
        );
        expect(check(dir, "src/orders.oracle.smoke.test.ts")).toHaveLength(1);
        expect(check(dir, "src/orders.oracle.test.ts")).toEqual([]);
        expect(check(dir, "src/orders.oracle.property.test.ts")).toEqual([]);
        expect(check(dir, "src/legacy.test.ts", undefined, frozen)).toEqual([]);
        expect(check(dir, "src/orders.ts")).toEqual([]);
        for (const [file, source] of Object.entries(HIDDEN_TESTS)) {
          const messages = check(dir, file, source);
          expect(messages, `${kind} ${file}`).toHaveLength(1);
          expect(messages[0]).toContain("holds test code");
        }
        for (const [file, source] of Object.entries(HELPERS)) {
          expect(check(dir, file, source), `${kind} ${file}`).toEqual([]);
        }
      }
    });

    test("oracle-or-smoke kinds also allow smoke tests, and still reject ordinary tests and hidden test code", () => {
      for (const kind of ["platform", "app"]) {
        const dir = packageDir({ name: `@example/${kind}`, kind });
        expect(check(dir, "src/orders.smoke.test.ts"), kind).toEqual([]);
        expect(check(dir, "src/orders.oracle.smoke.test.ts")).toEqual([]);
        expect(check(dir, "src/orders.oracle.test.ts")).toEqual([]);
        expect(check(dir, "src/orders.test.ts")[0]).toContain("an ordinary test file");
        expect(check(dir, "src/orders.spec.ts")).toHaveLength(1);
        expect(check(dir, "src/global.ts", HIDDEN_TESTS["src/global.ts"])).toHaveLength(1);
        expect(check(dir, "src/fixtures.ts", HELPERS["src/fixtures.ts"])).toEqual([]);
      }
    });

    test("exempts other kinds, and follows configured kind lists", () => {
      const tooling = packageDir({ name: "@example/tooling", kind: "tooling" });
      const undeclared = packageDir({ name: "@example/undeclared" });
      expect(check(tooling, "src/runner.test.ts")).toEqual([]);
      expect(check(tooling, "src/global.ts", HIDDEN_TESTS["src/global.ts"])).toEqual([]);
      expect(check(undeclared, "src/flow.test.ts")).toEqual([]);
      expect(
        check(tooling, "src/runner.test.ts", undefined, { oracleOnlyKinds: ["tooling"] }),
      ).toHaveLength(1);
      expect(
        check(tooling, "src/runner.smoke.test.ts", undefined, {
          oracleOnlyKinds: [],
          oracleOrSmokeKinds: ["tooling"],
        }),
      ).toEqual([]);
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

    test("defaults to 750 characters and ignores files that are not oracle files", () => {
      const source = lines(
        'import { oracleProperty } from "@stacbuild/starship/oracle";',
        `oracleProperty({ id: 'at-limit', law: { statement: "${statementOf(750)}" } });`,
        `oracleProperty({ id: 'over', law: { statement: "${statementOf(751)}" } });`,
      );
      expect(lint("law-concise", ORACLE_FILE, source)).toEqual([
        expect.stringContaining("has 751 characters, over the 750-character limit"),
      ]);
      expect(lint("law-concise", "/repo/src/clamp.test.ts", source)).toEqual([]);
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
          "oracleProperty({ id: 'documented', law: { statement: 's', authority: 'packages/orders/CONTEXT.md, Refunds' } });",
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
});
