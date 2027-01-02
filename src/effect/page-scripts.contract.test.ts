import { Array, Record } from "effect";
import { describe, expect, test } from "bun:test";
import { lintSource, miscounted } from "./domain-core.testkit.ts";
import { effectPlugin } from "./index.ts";
import { isPageScriptFile } from "./scope.ts";

const PAGE_SCRIPTS: ReadonlyArray<string> = [
  "packages/db/src/cart.page-script.ts",
  "packages/db/src/cart.page-script.mts",
  "packages/db/src/cart.page-script.cts",
  "packages/stripe/src/http/cart.page-script.ts",
  "packages/stripe/src/drivers/cart.page-script.ts",
];

const PRODUCTION_FILES: ReadonlyArray<string> = [
  "packages/db/src/cart.ts",
  "packages/db/src/page-script.ts",
  "packages/db/src/cart-page-script.ts",
  "packages/db/src/cart.page-script.tsx",
  "packages/stripe/src/http/cart.ts",
];

const BANNED: Readonly<Record<string, ReadonlyArray<string>>> = {
  "no-raw-fetch": ['export const cart = () => fetch("/cart.js");'],
  "no-ambient-time-or-random": [
    "export const now = () => Date.now();",
    "export const today = () => new Date();",
    "export const chance = () => Math.random();",
    "export const id = () => crypto.randomUUID();",
  ],
  "no-raw-crypto": [
    'export const digest = (data: Uint8Array<ArrayBuffer>) => crypto.subtle.digest("SHA-256", data);',
  ],
  "prefer-effect-stdlib": ['import { z } from "zod"; export const text = z.string();'],
  "no-manual-tag-comparison": [
    'export const isReady = (state: { _tag: string }) => state._tag === "Ready";',
  ],
  "no-manual-tagged-construction": [
    'export const ready = { _tag: "Ready" } as const;',
    'export const none = { _tag: "None" };',
  ],
  "prefer-effect-match": [
    'export const run = (x: { _tag: string }) => { switch (x._tag) { case "Ready": return 1; } };',
    'export const pick = (x: { _tag: string }) => { if (x._tag === "A") return 1; else if (x._tag === "B") return 2; };',
  ],
};

const REALISTIC = Array.join(
  [
    'import type { Page } from "playwright";',
    'import { readText } from "./text.page-script.ts";',
    "type Line = { readonly title: string; readonly price: number };",
    "export const readCart = async (url: string, timeout: number): Promise<ReadonlyArray<Line>> => {",
    "  const controller = new AbortController();",
    "  const timer = setTimeout(() => controller.abort(), timeout);",
    "  const started = Date.now();",
    "  const id = crypto.randomUUID() + Math.random().toString(36);",
    '  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));',
    "  const response = await fetch(url, { signal: controller.signal });",
    "  const body = JSON.parse(await response.text());",
    "  clearTimeout(timer);",
    "  await new Promise((resolve) => setTimeout(resolve, 10));",
    "  const lines: Array<Line> = [];",
    "  for (const key of Object.keys(body)) {",
    "    lines.push({ title: readText(key).trim(), price: Number(body[key]) });",
    "  }",
    "  console.log(started, Array.from(new Uint8Array(digest)));",
    "  return lines;",
    "};",
    "export type Reader = (page: Page) => Promise<ReadonlyArray<Line>>;",
  ],
  "\n",
);

describe("starship-effect rules on *.page-script.{ts,mts,cts} files", () => {
  test("pass browser fetch, time, randomness, crypto, and hand-written _tag values in platform and vendor page scripts only", () => {
    for (const [rule, sources] of Record.toEntries(BANNED)) {
      for (const file of PAGE_SCRIPTS) {
        expect(miscounted({ rule, count: 0, sources, file }), `${rule} ${file}`).toEqual([]);
      }
      for (const file of PRODUCTION_FILES) {
        expect(miscounted({ rule, count: 1, sources, file }), `${rule} ${file}`).toEqual([]);
      }
    }
  });

  test("no rule of the plugin misfires on a page script that uses native browser code throughout", () => {
    for (const rule of Record.keys(effectPlugin.rules)) {
      for (const file of PAGE_SCRIPTS) {
        expect(lintSource({ rule, source: REALISTIC, file }), `${rule} ${file}`).toEqual([]);
      }
    }
  });

  test("the purity rules still fail a page script placed in a domain core or in src/parsers/**", () => {
    for (const file of [
      "packages/orders/src/cart.page-script.ts",
      "packages/sellers/src/parsers/cart.page-script.ts",
    ]) {
      expect(
        lintSource({ rule: "domain-core-imports", source: REALISTIC, file }).length,
        file,
      ).toBeGreaterThan(0);
    }
  });

  test("isPageScriptFile takes the three module extensions in any case and no test file", () => {
    expect(Array.filter([...PAGE_SCRIPTS, ...PRODUCTION_FILES], isPageScriptFile)).toEqual([
      ...PAGE_SCRIPTS,
    ]);
    expect(isPageScriptFile("src/Cart.Page-Script.TS")).toBe(true);
    expect(isPageScriptFile("src/cart.page-script.test.ts")).toBe(false);
  });
});
