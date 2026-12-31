import { Array, Record } from "effect";
import { afterAll, describe, expect, test } from "bun:test";
import type { StarshipConfigInput } from "../core/index.ts";
import { Starship } from "../core/index.ts";
import { toOxlintConfig } from "./config.ts";
import {
  CORE_ONLY,
  hitsFrom,
  lines,
  lintTogether,
  messageOf,
  pkg,
  removeProjects,
  ROOT,
  scratchProject,
  starshipConfig,
  TSCONFIG,
} from "./project.testkit.ts";

const COVERAGE = "starship(require-parser-tests)";
const BOUNDARY = "starship(contract-boundary)";
const IO = "starship(io-imports)";
const ADAPTERS = "starship(adapter-imports)";
const PURITY = "starship(oracle-purity)";
const ZONE = "starship(import-zone)";
const CROSSING = "starship(boundary-imports)";

afterAll(removeProjects);

const linted = lintTogether();

const SELLERS = "packages/sellers";
const PLAIN = "packages/plain";

const PACKAGES: StarshipConfigInput["workspaces"]["packages"] = {
  "@acme/sellers": { kind: "vendor", vendor: { parsers: true } },
  "@acme/plain": { kind: "vendor" },
};

const BASE = {
  "tsconfig.json": TSCONFIG,
  "package.json": ROOT("packages/*", "apps/*"),
  [`${SELLERS}/package.json`]: pkg("@acme/sellers", { exports: { ".": "./src/index.ts" } }),
  [`${PLAIN}/package.json`]: pkg("@acme/plain"),
};

const PARSE = "export const parse = (html: string): string => html;\n";

const within = (
  dir: string,
  files: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.map(Record.toEntries(files), ([file, text]) => [`${dir}/${file}`, text]),
  );

const SHOPIFY = {
  "src/parsers/shopify/html.ts": lines(
    'import type { Page } from "./page.ts";',
    "export const title = (page: Page): string => page.html;",
  ),
  "src/parsers/shopify/json-ld.ts": PARSE,
  "src/parsers/shopify/page.ts": "export type Page = { readonly html: string };\n",
  "src/parsers/shopify/index.ts": lines(
    'export { title } from "./html.ts";',
    'export { parse } from "./json-ld.ts";',
  ),
  "src/parsers/shopify/shopify.contract.test.ts": lines(
    'import { parse } from "./index.ts";',
    "export const parsed = parse;",
  ),
};

describe("require-parser-tests", () => {
  test(
    "passes files a parser contract test reaches and files with types only, and fails the rest of src/parsers/**",
    linted(
      {
        config: starshipConfig(CORE_ONLY(PACKAGES)),
        files: {
          ...BASE,
          ...within(SELLERS, {
            ...SHOPIFY,
            "src/parsers/orphan.ts": PARSE,
            "src/parsers/typed-only-use.ts": "export const limit = 1;\n",
            "src/parsers/outside.ts": PARSE,
            "src/parsers/effects.ts": 'import "./effects-target.ts";\n',
            "src/parsers/effects-target.ts": "globalThis.name = 'x';\n",
            "src/parsers/kit.ts": PARSE,
            "src/parsers/kit.testkit.ts": lines(
              'import { parse } from "./kit.ts";',
              "export const page = parse;",
            ),
            "src/parsers/kit.contract.test.ts": lines(
              'import { page } from "./kit.testkit.ts";',
              'import type { limit } from "./typed-only-use.ts";',
              "export const parsed = page;",
              "export type Limit = typeof limit;",
            ),
            "src/http/client.contract.test.ts": lines(
              'import { parse } from "../parsers/outside.ts";',
              "export const loaded = [parse, fetch];",
            ),
            "src/_shared/price.ts": PARSE,
          }),
          ...within(PLAIN, { "src/parsers/orphan.ts": PARSE }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, COVERAGE)).toEqual({
          [`${SELLERS}/src/parsers/orphan.ts`]: 1,
          [`${SELLERS}/src/parsers/typed-only-use.ts`]: 1,
          [`${SELLERS}/src/parsers/outside.ts`]: 1,
          [`${SELLERS}/src/parsers/effects.ts`]: 1,
          [`${SELLERS}/src/parsers/effects-target.ts`]: 1,
        });
        const message = messageOf(diags, COVERAGE, `${SELLERS}/src/parsers/orphan.ts`);
        expect(message).toContain("vendor: { parsers: true }");
        expect(message).toContain("(run `starship explain starship/require-parser-tests`)");
      },
    ),
  );
});

describe("contract-boundary under src/parsers/**", () => {
  test(
    "accepts a fixture test that runs a parser, and fails one that loads no parser or goes live",
    linted(
      {
        config: starshipConfig(CORE_ONLY(PACKAGES)),
        files: {
          ...BASE,
          ...within(SELLERS, {
            ...SHOPIFY,
            "src/_shared/price.ts": PARSE,
            "src/parsers/kit.testkit.ts": 'export { parse } from "./shopify/index.ts";\n',
            "src/parsers/kit.contract.test.ts": 'export { parse } from "./kit.testkit.ts";\n',
            "src/parsers/saved.contract.test.ts": lines(
              'import { readFileSync } from "node:fs";',
              'import { parse } from "./shopify/index.ts";',
              "export const saved = [readFileSync, parse];",
            ),
            "src/parsers/unread.contract.test.ts": lines(
              'import { readFileSync } from "node:fs";',
              'import { parse } from "../_shared/price.ts";',
              'export type { Page } from "./shopify/page.ts";',
              "export const saved = [readFileSync, parse];",
            ),
            "src/parsers/live.contract.test.ts": lines(
              'import { parse } from "./shopify/index.ts";',
              'export const live = [parse, fetch("https://shop.example")];',
            ),
            "src/_shared/price.contract.test.ts": 'export { parse } from "./price.ts";\n',
          }),
          ...within(PLAIN, SHOPIFY),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, BOUNDARY)).toEqual({
          [`${SELLERS}/src/parsers/unread.contract.test.ts`]: 1,
          [`${SELLERS}/src/parsers/live.contract.test.ts`]: 1,
          [`${SELLERS}/src/_shared/price.contract.test.ts`]: 1,
          [`${PLAIN}/src/parsers/shopify/shopify.contract.test.ts`]: 1,
        });
        expect(
          messageOf(diags, BOUNDARY, `${SELLERS}/src/parsers/live.contract.test.ts`),
        ).toContain("reaches HTTP (`fetch`)");
        expect(
          messageOf(diags, BOUNDARY, `${SELLERS}/src/parsers/unread.contract.test.ts`),
        ).toContain("loads a production file under src/parsers/**");
      },
    ),
  );
});

const IMPURE: Readonly<Record<string, string>> = {
  "src/parsers/shopify/html.ts": 'export const page = () => fetch("https://shop.example");\n',
  "src/parsers/fs.ts": 'export { readFileSync } from "node:fs";\n',
  "src/parsers/net.ts": 'export { connect } from "node:net";\n',
  "src/parsers/shell.ts": 'export { spawn } from "node:child_process";\n',
  "src/parsers/bun.ts": 'export const page = () => Bun.file("page.html");\n',
  "src/parsers/http.ts": 'export { request } from "node:http";\n',
  "src/parsers/sdk.ts": 'export { client } from "@acme/sdk";\n',
  "src/parsers/db.ts": 'export { Pool } from "pg";\n',
};

describe("I/O walls around src/parsers/**", () => {
  test(
    "io-imports fails every kind of I/O there, and adapter-imports fails src/http/** and src/repo/**",
    linted(
      {
        config: starshipConfig({
          workspaces: { packages: PACKAGES },
          packs: [Starship.core(), Starship.ioWalls({ httpPackages: ["@acme/sdk"] })],
        }),
        files: {
          ...BASE,
          ...within(SELLERS, {
            ...IMPURE,
            "src/fs.ts": 'export { readFileSync } from "node:fs";\n',
            "src/parsers/types.ts": 'export type { Stats } from "node:fs";\n',
            "src/parsers/cheerio.ts": 'export { load } from "cheerio";\n',
            "src/parsers/client.ts": 'export { client } from "../http/client.ts";\n',
            "src/parsers/rows.ts": 'export { rows } from "../repo/rows.ts";\n',
            "src/http/client.ts": 'export { request as client } from "node:http";\n',
            "src/repo/rows.ts": 'export { Pool as rows } from "pg";\n',
          }),
          ...within(PLAIN, { "src/parsers/fs.ts": IMPURE["src/parsers/fs.ts"] ?? "" }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, IO)).toEqual(
          Record.fromEntries(
            Array.map(Record.keys(IMPURE), (file): [string, number] => [`${SELLERS}/${file}`, 1]),
          ),
        );
        expect(messageOf(diags, IO, `${SELLERS}/src/parsers/fs.ts`)).toContain(
          "src/parsers/** stays free of I/O",
        );
        expect(hitsFrom(diags, ADAPTERS)).toEqual({
          [`${SELLERS}/src/parsers/client.ts`]: 1,
          [`${SELLERS}/src/parsers/rows.ts`]: 1,
        });
      },
    ),
  );
});

describe("oracle-purity and src/parsers/**", () => {
  const owns = {
    "src/sellers.oracle.test.ts": lines(
      "export const law = {",
      '  owns: ["src/parsers/shopify.ts", "./src/parsers/shopify/html.ts#parse", "src/_shared/price.ts"],',
      "};",
    ),
  };
  test(
    "an oracle owns no parser of a vendor with parsers turned on, and owns those of another vendor",
    linted(
      {
        config: starshipConfig(CORE_ONLY(PACKAGES)),
        files: { ...BASE, ...within(SELLERS, owns), ...within(PLAIN, owns) },
      },
      (diags) => {
        expect(hitsFrom(diags, PURITY)).toEqual({ [`${SELLERS}/src/sellers.oracle.test.ts`]: 2 });
        expect(messageOf(diags, PURITY, `${SELLERS}/src/sellers.oracle.test.ts`)).toContain(
          "deterministic contract tests on fixtures check src/parsers/**, not oracle laws",
        );
      },
    ),
  );
});

describe("zones beside vendor: { parsers: true }", () => {
  test(
    "keep sellers apart, let them share src/_shared, and keep other packages out of src/parsers/**",
    linted(
      {
        config: starshipConfig(
          CORE_ONLY({
            "@acme/sellers": {
              kind: "vendor",
              vendor: { parsers: true },
              zones: [
                { name: "humanitix", paths: ["src/parsers/humanitix"], allowZones: ["common"] },
                { name: "shopify", paths: ["src/parsers/shopify"], allowZones: ["common"] },
                { name: "common", paths: ["src/_shared"], allowZones: [] },
              ],
            },
            "@acme/plain": { kind: "vendor" },
            "@acme/api": { kind: "service" },
          }),
        ),
        files: {
          ...BASE,
          "apps/api/package.json": pkg("@acme/api"),
          "apps/api/src/named.ts": 'export { parse } from "@acme/sellers";\n',
          "apps/api/src/deep.ts":
            'export { parse } from "../../../packages/sellers/src/parsers/shopify/index.ts";\n',
          ...within(SELLERS, {
            ...SHOPIFY,
            "src/_shared/price.ts": PARSE,
            "src/index.ts": 'export { parse } from "./parsers/shopify/index.ts";\n',
            "src/parsers/shopify/price.ts": 'export { parse } from "../../_shared/price.ts";\n',
            "src/parsers/humanitix/catalog.ts": 'export { parse } from "../../_shared/price.ts";\n',
            "src/parsers/humanitix/copied.ts": 'export { parse } from "../shopify/index.ts";\n',
            "src/parsers/humanitix/humanitix.contract.test.ts": lines(
              'export * from "./catalog.ts";',
              'export { parse as copied } from "./copied.ts";',
            ),
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, ZONE)).toEqual({
          [`${SELLERS}/src/parsers/humanitix/copied.ts`]: 1,
        });
        expect(hitsFrom(diags, CROSSING)).toEqual({ "apps/api/src/deep.ts": 1 });
        expect(hitsFrom(diags, COVERAGE)).toEqual({
          [`${SELLERS}/src/parsers/shopify/price.ts`]: 1,
        });
        expect(hitsFrom(diags, BOUNDARY)).toEqual({});
      },
    ),
  );
});

test("toOxlintConfig marks a vendor with parsers turned on for the lint, Effect, and oracle rules", () => {
  const root = scratchProject(BASE);
  const { rules } = toOxlintConfig(
    Starship.define({
      workspaces: { packages: PACKAGES },
      packs: [Starship.core(), Starship.effect(), Starship.oracle()],
    }),
    {
      root,
      jsPlugins: Array.map(["starship-effect", "oracle"], (name) => ({ name, specifier: name })),
    },
  );
  const workspaces = [
    { name: "@acme/plain", dir: PLAIN, kind: "vendor" },
    { name: "@acme/sellers", dir: SELLERS, kind: "vendor", vendorParsers: true },
  ];
  for (const rule of [
    "starship/require-parser-tests",
    "starship/contract-boundary",
    "starship/io-imports",
    "starship/oracle-purity",
    "starship-effect/domain-core-imports",
    "starship-effect/no-domain-mutable-state",
    "starship-effect/immutable-domain-signatures",
    "oracle/require-oracle-tests",
  ]) {
    expect(rules?.[rule], rule).toMatchObject(["error", { workspaces }]);
  }
});
