import { Array, String } from "effect";
import { afterAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { parseSync } from "oxc-parser";
import {
  hitsFrom,
  lines,
  lintTogether,
  pkg,
  removeProjects,
  ROOT as ROOT_MANIFEST,
  scratchProject,
  starshipConfig,
  TSCONFIG,
} from "./project.testkit.ts";
import { evaluateAdapterLocks } from "./rules/io-walls.ts";
import { isAstNode, walkAst } from "./rules/branches.ts";
import {
  isPageScriptFile,
  PAGE_SCRIPT_RULE_META,
  pageScriptIsolation,
} from "./rules/page-scripts.ts";

const WORKSPACES = [
  { name: "@acme/orders", dir: "packages/orders", kind: "domain" },
  { name: "@acme/model", dir: "packages/model", kind: "shared" },
  { name: "@acme/browser", dir: "packages/browser", kind: "platform" },
  { name: "@acme/shop", dir: "packages/shop", kind: "vendor" },
  { name: "@acme/sellers", dir: "packages/sellers", kind: "vendor", vendorParsers: true },
  { name: "@acme/checkout", dir: "packages/checkout", kind: "vendor", vendorDrivers: true },
  { name: "@acme/manual", dir: "packages/manual", kind: "vendor", vendorDrivers: false },
  { name: "@acme/api", dir: "apps/api", kind: "service" },
  { name: "@acme/web", dir: "apps/web", kind: "ui" },
  { name: "@acme/tools", dir: "tooling/tools", kind: "tooling" },
];

const NATIVE = 'export const readCart = async () => (await fetch("/cart.js")).text();\n';

const ROOT = scratchProject({
  "packages/shop/src/http/cart.page-script.ts": NATIVE,
  "packages/shop/src/http/text.page-script.ts": NATIVE,
  "packages/shop/src/http/money.page-script.mts": NATIVE,
  "packages/shop/src/http/dates.page-script.cts": NATIVE,
  "packages/shop/src/http/client.ts": NATIVE,
  "packages/shop/src/http/folder.page-script/index.ts": NATIVE,
  "packages/shop/src/shared.page-script.ts": NATIVE,
});

afterAll(removeProjects);

const CART = "packages/shop/src/http/cart.page-script.ts";

function lint(
  file: string,
  source: string,
  workspaces: ReadonlyArray<object> = WORKSPACES,
): ReadonlyArray<string> {
  const { errors, program: parsed } = parseSync(file, source, { preserveParens: false });
  const program: unknown = parsed;
  if (errors.length > 0 || !isAstNode(program)) {
    return [`does not parse: ${source}`];
  }
  const messages: Array<string> = [];
  const listeners = pageScriptIsolation.create({
    filename: join(ROOT, file),
    cwd: ROOT,
    options: [{ root: ROOT, workspaces }],
    sourceCode: { getText: () => source, getAllComments: () => [] },
    report: ({ message }) => {
      messages.push(message);
    },
  });
  walkAst(program, (node) => listeners[node.type]?.(node));
  return messages;
}

const misjudged = (count: number, sources: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.flatMap(sources, (source) => {
    const found = lint(CART, source).length;
    return found === count ? [] : [`${found} finding(s): ${source}`];
  });

describe("page-script-isolation placement", () => {
  test("allows platform and tooling packages, src/http/** of a vendor, and src/drivers/** of one with drivers turned on", () => {
    for (const file of [
      "packages/browser/src/cart.page-script.ts",
      "packages/browser/src/deep/cart.page-script.mts",
      "tooling/tools/scripts/cart.page-script.cts",
      CART,
      "packages/shop/src/http/deep/cart.page-script.ts",
      "packages/checkout/src/http/cart.page-script.ts",
      "packages/checkout/src/drivers/cart.page-script.ts",
      "packages/checkout/src/drivers/deep/cart.page-script.mts",
      "packages/sellers/src/http/cart.page-script.ts",
    ]) {
      expect(lint(file, NATIVE), file).toEqual([]);
    }
  });

  test("rejects domain, shared, service, and ui packages, the core and parsers of a vendor, and src/drivers/** of one without drivers turned on", () => {
    for (const file of [
      "packages/orders/src/cart.page-script.ts",
      "packages/orders/src/http/cart.page-script.ts",
      "packages/model/src/cart.page-script.ts",
      "apps/api/src/cart.page-script.ts",
      "apps/api/src/http/cart.page-script.mts",
      "apps/web/src/cart.page-script.cts",
      "packages/shop/src/cart.page-script.ts",
      "packages/shop/src/httpx/cart.page-script.ts",
      "packages/shop/src/parsers/cart.page-script.ts",
      "packages/shop/src/parsers/http/cart.page-script.ts",
      "packages/shop/http/cart.page-script.ts",
      "packages/sellers/src/parsers/cart.page-script.ts",
      "packages/shop/src/drivers/cart.page-script.ts",
      "packages/sellers/src/drivers/cart.page-script.ts",
      "packages/manual/src/drivers/cart.page-script.ts",
      "packages/checkout/src/cart.page-script.ts",
      "packages/checkout/src/driversx/cart.page-script.ts",
      "packages/orders/src/drivers/cart.page-script.ts",
      "packages/shop/src/Cart.PAGE-SCRIPT.TS",
    ]) {
      expect(lint(file, NATIVE), file).toHaveLength(1);
    }
  });

  test("names the file, the workspace, and the allowed places", () => {
    const [message] = lint("packages/orders/src/cart.page-script.ts", NATIVE);
    expect(message).toContain(
      "packages/orders/src/cart.page-script.ts is a page script in @acme/orders (domain); page scripts belong in platform or tooling workspaces",
    );
    expect(message).toContain("[care] Move the page script to a platform or tooling package");
    expect(message).toContain("(run `starship explain starship/page-script-isolation`)");
  });

  test("judges a single-package repository at directory .", () => {
    const solo = [{ name: "@acme/solo", dir: ".", kind: "vendor" }];
    expect(lint("src/http/cart.page-script.ts", NATIVE, solo)).toEqual([]);
    expect(lint("src/cart.page-script.ts", NATIVE, solo)).toHaveLength(1);
  });

  test("ignores other files and files outside every workspace", () => {
    const effectful = 'import { Effect } from "effect"; export const run = Effect.void;\n';
    for (const file of [
      "packages/orders/src/cart.ts",
      "packages/orders/src/page-script.ts",
      "packages/orders/src/cart.page-script.tsx",
      "packages/orders/src/cart.page-script.test.ts",
      "packages/orders/src/cart.page-script.testkit.ts",
      "scripts/cart.page-script.ts",
    ]) {
      expect(lint(file, effectful), file).toEqual([]);
    }
  });
});

describe("page-script-isolation imports", () => {
  test("passes relative loads of page scripts, with any page-script extension or none", () => {
    expect(
      misjudged(0, [
        'import { readText } from "./text.page-script.ts"; export const text = readText;',
        'import { readText } from "./text.page-script"; export const text = readText;',
        'import { readText } from "./text.page-script.js"; export const text = readText;',
        'import * as money from "./money.page-script.mts"; export const read = money;',
        'import { shared } from "../shared.page-script.ts"; export const read = shared;',
        'export { readText } from "./text.page-script.ts";',
        'export * from "./dates.page-script.cts";',
        'export const later = () => import("./text.page-script.ts");',
        'export const now = () => require("./dates.page-script.cts");',
        'import dates = require("./dates.page-script.cts"); export const read = dates;',
      ]),
    ).toEqual([]);
  });

  test("passes every type-only import and re-export", () => {
    expect(
      misjudged(0, [
        'import type { Effect } from "effect"; export type Run = Effect.Effect<void>;',
        'import type { Page } from "playwright"; export type Reader = (page: Page) => void;',
        'import type { Cart } from "@acme/model"; export type Read = () => Cart;',
        'import { type Cart, type Line } from "@acme/model"; export type Read = () => Cart | Line;',
        'import type * as client from "./client.ts"; export type Client = typeof client;',
        'import type fs = require("node:fs"); export type Stats = fs.Stats;',
        'export type { Cart } from "@acme/model";',
        'export { type Cart } from "@acme/model";',
        'export type * from "./client.ts";',
        'export type Client = typeof import("./client.ts");',
      ]),
    ).toEqual([]);
  });

  test("fails every value load of effect, a builtin, a package, a workspace, or another module", () => {
    expect(
      misjudged(1, [
        'import { Effect } from "effect"; export const run = Effect.void;',
        'import { type Fiber, Effect } from "effect"; export const run: Fiber = Effect.void;',
        'import * as Effect from "effect/Effect"; export const run = Effect.void;',
        'import { readFileSync } from "node:fs"; export const read = readFileSync;',
        'import fs from "fs"; export const read = fs;',
        'import { $ } from "bun"; export const shell = $;',
        'import { chromium } from "playwright"; export const browser = chromium;',
        'import { total } from "@acme/model"; export const sum = total;',
        'import { client } from "./client.ts"; export const call = client;',
        'import { client } from "./client"; export const call = client;',
        'import "./client.ts";',
        'import {} from "effect";',
        'import fs = require("node:fs"); export const read = fs;',
        'export { Effect } from "effect";',
        'export { type Fiber, Effect } from "effect";',
        'export * from "effect";',
        'export * as client from "./client.ts";',
        'export const later = () => import("effect");',
        'export const later = () => import("./client.ts");',
        'export const later = () => import("https://cdn.example/x.page-script.ts");',
        'export const now = () => require("node:fs");',
        'export const now = () => require("./client.ts");',
      ]),
    ).toEqual([]);
  });

  test("fails a load that only looks like a page script, or that no reader can resolve", () => {
    expect(
      misjudged(1, [
        'export { x } from "@acme/browser/cart.page-script.ts";',
        'export { x } from "#cart.page-script.ts";',
        'export { x } from "/srv/cart.page-script.ts";',
        'export { x } from "./client.ts?as=.page-script.ts";',
        'export { x } from "./text.page-script.ts/../client.ts";',
        'export { x } from "./folder.page-script";',
        "export const later = (name: string) => import(name);",
        "export const later = (name: string) => import(`./${name}.page-script.ts`);",
        "export const now = (name: string) => require(name);",
      ]),
    ).toEqual([]);
  });

  test("reports each load once, beside a misplaced file, and names what it loads", () => {
    const source = 'export { a } from "effect";\nexport { b } from "node:fs";\n';
    const messages = lint("packages/shop/src/cart.page-script.ts", source);
    expect(messages).toHaveLength(3);
    expect(messages[1]).toContain('must not load "effect"');
    expect(messages[2]).toContain('must not load "node:fs"');
  });
});

test("the rule metadata shows an import the rule fails and a page script it passes", () => {
  const { finding = "", fixed = "" } = PAGE_SCRIPT_RULE_META.example ?? {};
  const prefix = `${CART}: `;
  expect(Array.map([finding, fixed], String.startsWith(prefix))).toEqual([true, true]);
  const judged = Array.map([finding, fixed], (example) =>
    lint(CART, String.slice(prefix.length)(example)),
  );
  expect(Array.map(judged, (messages) => messages.length)).toEqual([1, 0]);
});

test("isPageScriptFile takes .ts, .mts, and .cts in any case", () => {
  expect(
    Array.filter(
      [
        "a.page-script.ts",
        "a.page-script.mts",
        "a.page-script.cts",
        "src/A.Page-Script.TS",
        "a.page-script.tsx",
        "a.page-script.js",
        "a.page-script.d.ts",
        "a.page-script.test.ts",
        "page-script.ts",
      ],
      isPageScriptFile,
    ),
  ).toEqual(["a.page-script.ts", "a.page-script.mts", "a.page-script.cts", "src/A.Page-Script.TS"]);
});

const linted = lintTogether();

const ISOLATION = "starship(page-script-isolation)";
const SCOPING = "unicorn(consistent-function-scoping)";

const HOISTABLE = lines(
  "export const readTitles = (titles: ReadonlyArray<string>) => {",
  "  const clean = (text: string) => text.trim();",
  "  return titles.map((title) => clean(title));",
  "};",
);

const DOM_ONLY = lines(
  "export const readCart = (kind: number) => {",
  ...Array.map(Array.range(1, 14), (index) => `  if (kind === ${index}) return ${index * 2};`),
  '  return document.querySelectorAll("[data-line]").length;',
  "};",
);

const NETWORK = lines(
  "export const load = (url: string) => {",
  "  const request = new XMLHttpRequest();",
  '  request.open("GET", url);',
  "  return fetch(url);",
  "};",
);

test(
  "the core layer places page scripts, frees them from the I/O walls and from function hoisting, and holds every other file",
  linted(
    {
      config: starshipConfig({
        workspaces: {
          packages: {
            "@acme/shop": { kind: "vendor" },
            "@acme/checkout": { kind: "vendor", vendor: { drivers: true } },
          },
        },
        packs: [{ pack: "core" }],
      }),
      files: {
        "tsconfig.json": TSCONFIG,
        "package.json": ROOT_MANIFEST("packages/*"),
        "packages/shop/package.json": pkg("@acme/shop"),
        "packages/checkout/package.json": pkg("@acme/checkout"),
        "packages/shop/src/http/dom.page-script.ts": DOM_ONLY,
        "packages/shop/src/http/network.page-script.mts": NETWORK,
        "packages/shop/src/http/titles.page-script.cts": HOISTABLE,
        "packages/shop/src/http/titles.page-script.mts": HOISTABLE,
        "packages/shop/src/http/titles.page-script.ts": HOISTABLE,
        "packages/shop/src/http/effectful.page-script.ts": 'export { Effect } from "effect";\n',
        "packages/shop/src/drivers/network.page-script.ts": NETWORK,
        "packages/checkout/src/drivers/network.page-script.ts": NETWORK,
        "packages/shop/src/http/dom.ts": DOM_ONLY,
        "packages/shop/src/network.ts": NETWORK,
        "packages/shop/src/titles.ts": HOISTABLE,
      },
    },
    (diags) => {
      expect(hitsFrom(diags, ISOLATION)).toEqual({
        "packages/shop/src/drivers/network.page-script.ts": 1,
        "packages/shop/src/http/effectful.page-script.ts": 1,
      });
      expect(hitsFrom(diags, "starship(io-imports)")).toEqual({
        "packages/shop/src/network.ts": 2,
      });
      expect(hitsFrom(diags, "starship(adapter-io)")).toEqual({
        "packages/shop/src/http/dom.ts": 1,
      });
      expect(hitsFrom(diags, "starship(adapter-branches)")).toEqual({
        "packages/shop/src/http/dom.ts": 2,
      });
      expect(hitsFrom(diags, SCOPING)).toEqual({ "packages/shop/src/titles.ts": 1 });
    },
  ),
);

test("evaluateAdapterLocks passes a page script in src/http/ alone, whatever it reaches or branches on", () => {
  for (const source of [DOM_ONLY, NETWORK, HOISTABLE]) {
    for (const extension of ["ts", "mts", "cts"]) {
      expect(evaluateAdapterLocks(source, `src/http/cart.page-script.${extension}`, {})).toEqual({
        adapter: "http",
        passesB1: true,
        passesB2: true,
        passes: true,
      });
    }
  }
  expect(
    Array.map(
      [
        "src/http/cart.ts",
        "src/repo/cart.page-script.ts",
        "src/cart.page-script.ts",
        "src/drivers/cart.page-script.ts",
      ],
      (path) => evaluateAdapterLocks(DOM_ONLY, path, {}).passes,
    ),
  ).toEqual([false, false, false, false]);
  expect(evaluateAdapterLocks("export const = ;", "src/http/cart.page-script.ts", {}).passes).toBe(
    false,
  );
});
