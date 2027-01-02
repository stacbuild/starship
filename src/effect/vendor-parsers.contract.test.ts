import { Array, Record } from "effect";
import { describe, expect, test } from "bun:test";
import { effectPlugin } from "./index.ts";
import { lintSource, miscounted } from "./domain-core.testkit.ts";

const PARSER = "packages/sellers/src/parsers/humanitix/catalog.ts";

const misjudged = (
  rule: string,
  count: number,
  sources: ReadonlyArray<string>,
): ReadonlyArray<string> => miscounted({ rule, count, sources, file: PARSER });

const CATALOG = Array.join(
  [
    'import * as cheerio from "cheerio";',
    'import { parseHTML } from "linkedom";',
    'import { extractText } from "unpdf";',
    'import { Effect, Schema } from "effect";',
    'import { SiteReaderPort } from "@example/db";',
    'import { price } from "../../_shared/price.ts";',
    "const Event = Schema.Struct({ title: Schema.String });",
    "export const titles = (html: string): ReadonlyArray<string> =>",
    '  cheerio.load(html)("h1").toArray().map(String);',
    "export const catalog = Effect.fn(function* (url: string) {",
    "  const reader = yield* SiteReaderPort;",
    "  const html = yield* reader.read(url);",
    "  const { document } = parseHTML(html);",
    "  return { title: document.title, titles: titles(html), price, extractText, Event };",
    "});",
  ],
  "\n",
);

describe("Effect rules in src/parsers/** of a vendor with parsers turned on", () => {
  test("every rule passes a parser that uses cheerio, linkedom, unpdf, and a platform port", () => {
    const rules = Record.keys(effectPlugin.rules);
    expect(rules).toContain("domain-core-imports");
    for (const rule of rules) {
      expect(lintSource({ rule, source: CATALOG, file: PARSER }), rule).toEqual([]);
    }
  });

  test("domain-core-imports allows third-party packages and text encodings, as values and as types", () => {
    expect(
      misjudged("domain-core-imports", 0, [
        'import type { CheerioAPI } from "cheerio";',
        'import * as htmlparser from "htmlparser2/WritableStream";',
        'export { parse } from "@acme/ical";',
        'import { Base64, Base64Url, Hex } from "effect/encoding";',
        'import { CaptchaSolverPort } from "@example/model"; export const solve = Effect.gen(function* () { return yield* CaptchaSolverPort; });',
      ]),
    ).toEqual([]);
  });

  test("domain-core-imports refuses Promises, waits, retries, forks, ambient reads, and runtime modules", () => {
    expect(
      misjudged("domain-core-imports", 1, [
        ...Array.map(
          [
            "promise",
            "tryPromise",
            "callback",
            "async",
            "sleep",
            "delay",
            "timeout",
            "timeoutOption",
            "retry",
            "repeat",
            "forkChild",
          ],
          (name) => `import { Effect } from "effect"; export const run = Effect.${name};`,
        ),
        "export const wait = () => new Promise(() => undefined);",
        "export const all = (jobs: ReadonlyArray<unknown>) => Promise.all(jobs);",
        "export const key = process.env.API_KEY;",
        'export const hash = (data: Uint8Array) => crypto.subtle.digest("SHA-256", data);',
        'import { readFileSync } from "node:fs";',
        'import fs from "fs";',
        'import { file } from "bun";',
        'import { NodeRuntime } from "@effect/platform-node";',
        'import { Stream } from "effect";',
        'import { HttpClient } from "effect/http";',
        "export const load = (name: string) => import(name);",
      ]),
    ).toEqual([]);
  });

  test("immutable-domain-signatures refuses Promises, mutable collections, and changed parameters", () => {
    expect(
      misjudged("immutable-domain-signatures", 1, [
        "export const parse = (html: string): Promise<string> => read(html);",
        "export type Reader = { readonly read: (url: string) => PromiseLike<string> };",
        "export const tags = (): Map<string, string> => build();",
        "export const seen = (ids: Set<string>) => ids.size;",
        "export const rows = (): Array<string> => build();",
        "export const rows = (): string[] => build();",
        "export const close = (event: Event) => { event.status = 'closed'; };",
      ]),
    ).toEqual([]);
  });

  test("no-domain-mutable-state refuses module-scope state", () => {
    expect(
      misjudged("no-domain-mutable-state", 1, [
        "const cache = new Map();",
        "export const seen = new Set<string>();",
        "let count = 0;",
        "export var count = 0;",
      ]),
    ).toEqual([]);
  });

  test("prefer-effect-stdlib refuses axios", () => {
    expect(misjudged("prefer-effect-stdlib", 1, ['import axios from "axios";'])).toEqual([]);
  });

  test("a finding names src/parsers/** and the package", () => {
    expect(
      lintSource({
        rule: "domain-core-imports",
        source: 'import { Effect } from "effect"; export const wait = Effect.sleep;',
        file: PARSER,
      })[0],
    ).toStartWith("src/parsers/** of @example/sellers (vendor) must not use `Effect.sleep`.");
  });
});
