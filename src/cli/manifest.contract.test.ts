import { Array, Option, Order, Record, Result, Schema, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { RuleMeta } from "../core/index.ts";
import { formatOxlintMessage, Starship } from "../core/index.ts";
import {
  createEffectJsPlugin,
  EFFECT_PLUGIN_NAME,
  EFFECT_RULE_META,
  EFFECT_RULES,
  effectPlugin,
  formatEffectMessage,
} from "../effect/index.ts";
import type { RuleEntry } from "../lint/index.ts";
import { toOxlintConfig } from "../lint/index.ts";
import {
  createOracleJsPlugin,
  ORACLE_PLUGIN_NAME,
  ORACLE_RULE_META,
  ORACLE_RULES,
  formatOracleMessage,
} from "../oracle/lint.ts";
import { oraclePlugin } from "../oracle/plugin.ts";
import type { AstNode as EffectNode } from "../effect/plugin.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function repo(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-parity-"));
  dirs.push(dir);
  for (const [rel, content] of Record.toEntries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}

const CONFIG = Starship.define({
  workspaces: {
    packages: {
      "@x/orders": { kind: "domain", db: "orders" },
      "@x/ledger": { kind: "vendor", db: "ledger" },
      "@x/stripe": { kind: "vendor" },
      "@x/db": { kind: "platform" },
      "@x/http": { kind: "platform" },
      "@x/api": { kind: "service" },
    },
  },
  packs: [
    Starship.core(),
    Starship.database({ package: "@x/db" }),
    Starship.effect({ hosts: ["@x/db"] }),
    Starship.oracle({ testHarnesses: ["@x/testing"] }),
  ],
});

const FILES = {
  "package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      name: "root",
      workspaces: ["packages/*", "apps/*"],
    }),
  ),
  "packages/orders/package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/orders" }),
  ),
  "packages/ledger/package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/ledger" }),
  ),
  "packages/stripe/package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/stripe" }),
  ),
  "packages/db/package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/db" }),
  ),
  "packages/http/package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/http" }),
  ),
  "apps/api/package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@x/api" }),
  ),
};

function optionsOf(entry: RuleEntry | undefined): ReadonlyArray<unknown> {
  return typeof entry === "object" ? entry.slice(1) : [];
}

const effectMember = (object: string, property: string): EffectNode => ({
  type: "MemberExpression",
  object: { type: "Identifier", name: object },
  property: { type: "Identifier", name: property },
  computed: false,
});

const effectCall = (object: string, property: string): EffectNode => ({
  type: "CallExpression",
  callee: effectMember(object, property),
  arguments: [],
});

function effectHits(
  rule: string,
  entry: RuleEntry | undefined,
  filename: string,
  node: EffectNode,
): ReadonlyArray<string> {
  const messages: Array<string> = [];
  const listeners =
    effectPlugin.rules[rule]?.create({
      filename,
      options: optionsOf(entry),
      report: (descriptor) => {
        messages.push(descriptor.message);
      },
    }) ?? {};
  listeners[node.type]?.(node);
  return messages;
}

function oracleHits(entry: RuleEntry | undefined, filename: string): ReadonlyArray<string> {
  const messages: Array<string> = [];
  const listeners =
    oraclePlugin.rules["require-oracle-tests"]?.create({
      filename,
      options: optionsOf(entry),
      report: (descriptor) => {
        messages.push(descriptor.message);
      },
    }) ?? {};
  listeners.Program?.({ type: "Program", body: [] });
  return messages;
}

const sorted = (names: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.sort(
    names,
    Order.make<string>((a, b) => String.localeCompare(b)(a)),
  );

describe("starship.config.ts to Oxlint option parity", () => {
  test("toOxlintConfig configures exactly the effect and oracle rules their plugins define, and only when the host loads the plugin", () => {
    const root = repo(FILES);
    const bare = toOxlintConfig(CONFIG, { root }).rules ?? {};
    expect(
      Array.filter(Record.keys(bare), (name) => String.startsWith(`${EFFECT_PLUGIN_NAME}/`)(name)),
    ).toEqual([]);
    expect(
      Array.filter(Record.keys(bare), (name) => String.startsWith(`${ORACLE_PLUGIN_NAME}/`)(name)),
    ).toEqual([]);

    const rules =
      toOxlintConfig(CONFIG, {
        root,
        jsPlugins: [createEffectJsPlugin(), createOracleJsPlugin()],
      }).rules ?? {};
    expect(
      sorted(
        Array.filter(Record.keys(rules), (name) =>
          String.startsWith(`${EFFECT_PLUGIN_NAME}/`)(name),
        ),
      ),
    ).toEqual(sorted(Record.keys(EFFECT_RULES)));
    expect(
      sorted(
        Array.filter(Record.keys(rules), (name) =>
          String.startsWith(`${ORACLE_PLUGIN_NAME}/`)(name),
        ),
      ),
    ).toEqual(
      sorted(
        Array.filter(Record.keys(ORACLE_RULES), (name) =>
          String.startsWith(`${ORACLE_PLUGIN_NAME}/`)(name),
        ),
      ),
    );
    expect(rules["oracle/no-unit-test"]).toEqual(["error", { harnesses: ["@x/testing"] }]);
    expect(rules["oracle/law-concise"]).toEqual(["error", { maxChars: 1600 }]);
    expect(rules["oracle/law-readability"]).toBe("error");
    expect(rules["oracle/no-fake-attribution"]).toBe("error");
    expect(rules["starship-effect/no-vendor-transport"]).toMatchObject(["error", { root }]);

    const optedOut = Starship.define({
      workspaces: { packages: {} },
      packs: [
        Starship.core(),
        Starship.effect({ banVendorTransport: false }),
        Starship.oracle({ maxStatementChars: false, banFakeAttribution: false }),
      ],
    });
    const quiet =
      toOxlintConfig(optedOut, {
        root,
        jsPlugins: [createEffectJsPlugin(), createOracleJsPlugin()],
      }).rules ?? {};
    expect(quiet["oracle/law-concise"]).toBe("off");
    expect(quiet["oracle/no-fake-attribution"]).toBe("off");
    expect(quiet["starship-effect/no-vendor-transport"]).toBe("off");

    const strict = Starship.define({
      workspaces: { packages: {} },
      packs: [
        Starship.core(),
        Starship.oracle({
          maxStatementChars: 600,
          maxWords: 24,
          allowTerms: ["rEUR"],
        }),
      ],
    });
    const laws = toOxlintConfig(strict, { root, jsPlugins: [createOracleJsPlugin()] }).rules ?? {};
    expect(laws["oracle/law-concise"]).toEqual(["error", { maxChars: 600 }]);
    expect(laws["oracle/law-readability"]).toEqual([
      "error",
      { maxWords: 24, allowTerms: ["rEUR"] },
    ]);
    expect(laws["oracle/no-fake-attribution"]).toBe("error");
  });

  test("the workspace table toOxlintConfig passes drives the effect rules: domains, vendors, and non-host platforms stay deterministic, hosts may run Effects and read the clock", () => {
    const root = repo(FILES);
    const rules = toOxlintConfig(CONFIG, { root, jsPlugins: [createEffectJsPlugin()] }).rules ?? {};
    const time = rules["starship-effect/no-ambient-time-or-random"];
    const run = rules["starship-effect/no-effect-run"];
    const at = (dir: string): string => join(root, dir, "src/index.ts");
    const now = effectMember("Date", "now");
    const runPromise = effectCall("Effect", "runPromise");
    const timeRule = "no-ambient-time-or-random";

    expect(effectHits(timeRule, time, at("packages/orders"), now)).toHaveLength(1);
    expect(effectHits(timeRule, time, at("packages/ledger"), now)).toHaveLength(1);
    expect(effectHits(timeRule, time, at("packages/stripe"), now)).toHaveLength(1);
    expect(effectHits(timeRule, time, at("packages/http"), now)).toHaveLength(1);
    expect(effectHits(timeRule, time, at("packages/db"), now)).toEqual([]);
    expect(effectHits(timeRule, time, at("apps/api"), now)).toEqual([]);
    expect(effectHits("no-effect-run", run, at("packages/stripe"), runPromise)).toHaveLength(1);
    expect(effectHits("no-effect-run", run, at("packages/db"), runPromise)).toEqual([]);
    expect(effectHits("no-effect-run", run, at("apps/api"), runPromise)).toEqual([]);
  });

  test("a kind-aware rule the host enables through extraRules receives the workspace table, so require-oracle-tests places contract and oracle tests by each workspace's kind", () => {
    const root = repo(FILES);
    const rules =
      toOxlintConfig(CONFIG, {
        root,
        jsPlugins: [createOracleJsPlugin()],
        extraRules: { "oracle/require-oracle-tests": ["error", { harnesses: ["@x/testing"] }] },
      }).rules ?? {};
    const entry = rules["oracle/require-oracle-tests"];
    expect(optionsOf(entry)[0]).toMatchObject({ harnesses: ["@x/testing"], root });

    const hits = (file: string): number => oracleHits(entry, join(root, file)).length;
    expect(hits("packages/orders/src/a.test.ts")).toBe(1);
    expect(hits("packages/orders/src/a.contract.test.ts")).toBe(1);
    expect(hits("packages/orders/src/repo/a.contract.test.ts")).toBe(0);
    expect(hits("packages/orders/src/a.oracle.test.ts")).toBe(0);
    expect(hits("apps/api/src/a.contract.test.ts")).toBe(0);
    expect(hits("apps/api/src/a.oracle.test.ts")).toBe(1);
    expect(hits("apps/api/src/a.test.ts")).toBe(1);
  });

  test("effect and oracle format messages like @stacbuild/starship/core, so every Oxlint message names its explain command", () => {
    for (const meta of Record.values(EFFECT_RULE_META)) {
      const rule: RuleMeta = meta;
      expect(formatEffectMessage("Detail.", meta)).toBe(formatOxlintMessage("Detail.", rule));
    }
    for (const meta of Record.values(ORACLE_RULE_META)) {
      const rule: RuleMeta = meta;
      const suffix = String.slice(
        Option.getOrElse(String.indexOf(" (run `")(formatOxlintMessage("Detail.", rule)), () => -1),
      )(formatOxlintMessage("Detail.", rule));
      expect(formatOracleMessage("Detail.", meta)).toBe(`Detail.${suffix}`);
    }
  });
});
