import { Array, Record } from "effect";
import { afterAll, describe, expect, test } from "bun:test";
import { parseSync } from "oxc-parser";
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
import { isAstNode } from "./rules/branches.ts";
import { fileAnatomy } from "./rules/file-anatomy.ts";
import { BROWSER_DRIVER_PACKAGES } from "./rules/io-modules.ts";

const DRIVER_IO = "starship(driver-io)";
const BOUNDARY = "starship(contract-boundary)";
const IO = "starship(io-imports)";
const ADAPTERS = "starship(adapter-imports)";
const ADAPTER_IO = "starship(adapter-io)";
const BRANCHES = "starship(adapter-branches)";
const PURITY = "starship(oracle-purity)";
const PURE_MODULES = "starship(no-pure-modules-in-shell)";

afterAll(removeProjects);

const linted = lintTogether();

const SELLERS = "packages/sellers";
const PLAIN = "packages/plain";
const BROWSER = "packages/browser";

const PACKAGES: StarshipConfigInput["workspaces"]["packages"] = {
  "@acme/sellers": { kind: "vendor", vendor: { parsers: true, drivers: true } },
  "@acme/plain": { kind: "vendor" },
  "@acme/checkout-browser": { kind: "vendor" },
};

const BASE = {
  "tsconfig.json": TSCONFIG,
  "package.json": ROOT("packages/*"),
  [`${SELLERS}/package.json`]: pkg("@acme/sellers", {
    exports: { ".": "./src/index.ts", "./catalog": "./src/drivers/catalog.ts" },
  }),
  [`${PLAIN}/package.json`]: pkg("@acme/plain"),
  [`${BROWSER}/package.json`]: pkg("@acme/checkout-browser"),
};

const CONFIG = starshipConfig({
  workspaces: { packages: PACKAGES },
  packs: [Starship.core(), Starship.ioWalls({ httpPackages: ["@acme/sdk"] })],
});

const PURE = "export const double = (value: number): number => value * 2;\n";

const PAGE = lines(
  'import type { Page } from "playwright";',
  "export const open = (page: Page) => page;",
);

const within = (
  dir: string,
  files: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.map(Record.toEntries(files), ([file, text]) => [`${dir}/${file}`, text]),
  );

const hits = (dir: string, files: ReadonlyArray<string>): Readonly<Record<string, number>> =>
  Record.fromEntries(Array.map(files, (file): [string, number] => [`${dir}/${file}`, 1]));

const DIRECT = {
  "src/drivers/http.ts": 'export { request } from "node:http";\n',
  "src/drivers/sdk.ts": 'export { client } from "@acme/sdk";\n',
  "src/drivers/fetch.ts": 'export const load = () => fetch("https://shop.example");\n',
  "src/drivers/xhr.ts": "export const make = () => new XMLHttpRequest();\n",
  "src/drivers/socket.ts": 'export const dial = () => new WebSocket("wss://shop.example");\n',
  "src/drivers/catalog.ts": 'export { launch } from "@acme/checkout-browser";\n',
  "src/drivers/inject.ts": lines(
    'import { readCart } from "./cart.page-script.ts";',
    "export const script = readCart;",
  ),
  "src/drivers/inject-bare.ts": 'export { readCart } from "./cart.page-script";\n',
  "src/drivers/cart.page-script.ts": "export const readCart = () => document.title;\n",
  "src/drivers/page.ts": PAGE,
  "src/drivers/inline-page.ts": 'export const open = (page: import("playwright").Page) => page;\n',
  "src/drivers/inline-module.ts": lines(
    'type Driver = typeof import("patchright");',
    "export const open = (driver: Driver) => driver;",
  ),
  "src/drivers/launch.ts": 'export { chromium } from "playwright-core";\n',
  "src/drivers/nested/frame.mts": lines(
    'import type { Frame } from "patchright";',
    "export const frame = (value: Frame) => value;",
  ),
  "src/drivers/puppet.ts": lines(
    'import type { Browser } from "puppeteer-core";',
    "export const pages = (browser: Browser) => browser;",
  ),
};

const TRANSITIVE = {
  "src/http/client.ts": 'export { request } from "node:http";\n',
  "src/drivers/driver.ts": lines(
    'import { launch } from "./catalog.ts";',
    "export const run = launch;",
  ),
  "src/drivers/session.ts": lines('import { open } from "./page.ts";', "export const run = open;"),
  "src/drivers/deep.ts": 'export { run } from "./driver.ts";\n',
  "src/drivers/over-http.ts": 'export { request } from "../http/client.ts";\n',
  "src/drivers/by-name.ts": 'export { launch } from "@acme/sellers/catalog";\n',
  "src/drivers/loop-a.ts": 'export { b } from "./loop-b.ts";\nexport const a = 1;\n',
  "src/drivers/loop-b.ts": 'import { a } from "./loop-a.ts";\nexport const b = [a, fetch];\n',
};

const TYPES_ONLY = {
  "src/drivers/types.ts": lines(
    'import type { Row } from "../rows.ts";',
    "export type Cart = { readonly rows: ReadonlyArray<Row> };",
    "export interface Seat { readonly row: string }",
    "type Hidden = Cart;",
    "export type { Hidden };",
    'export type * from "../rows.ts";',
  ),
  "src/drivers/empty.ts": "",
};

const HIDING = {
  "src/drivers/pure.ts": PURE,
  "src/drivers/parser.ts": lines(
    'import { parse } from "../parsers/cart.ts";',
    "export const cart = parse;",
  ),
  "src/drivers/core.ts": 'export { double } from "../price.ts";\n',
  "src/drivers/barrel.ts": 'export { double } from "./pure.ts";\n',
  "src/drivers/typed-target.ts": lines(
    'import type { open } from "./page.ts";',
    "export const typed = (value: typeof open) => value;",
  ),
  "src/drivers/self.ts": 'export { double } from "@acme/sellers";\n',
  "src/drivers/typed-vendor.ts": lines(
    'import type { launch } from "@acme/checkout-browser";',
    "export const typed = (value: typeof launch) => value;",
  ),
  "src/drivers/typed-http.ts": lines(
    'import type { IncomingMessage } from "node:http";',
    "export const typed = (value: IncomingMessage) => value;",
  ),
  "src/drivers/inline-http.ts":
    'export const typed = (value: import("node:http").IncomingMessage) => value;\n',
  "src/drivers/inline-target.ts":
    'export const typed = (value: typeof import("./page.ts")) => value;\n',
  "src/drivers/typed-script.ts": lines(
    'import type { readCart } from "./cart.page-script.ts";',
    "export const typed = (value: typeof readCart) => value;",
  ),
  "src/drivers/disk.ts": 'export { readFileSync } from "node:fs";\n',
  "src/drivers/lookalike.ts": lines(
    'import type { Page } from "playwright-extra";',
    "export const open = (page: Page) => page;",
  ),
  "src/drivers/outside.ts": 'export { open } from "../wrapped.ts";\n',
};

const CORE = {
  "src/index.ts": 'export { double } from "./price.ts";\n',
  "src/price.ts": PURE,
  "src/rows.ts": "export type Row = { readonly id: string };\n",
  "src/wrapped.ts": PAGE,
  "src/parsers/cart.ts": "export const parse = (html: string): string => html;\n",
};

describe("driver-io", () => {
  test(
    "passes files that reach driver I/O or declare only types, and fails pure code under src/drivers/**",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(SELLERS, { ...CORE, ...DIRECT, ...TRANSITIVE, ...TYPES_ONLY, ...HIDING }),
          ...within(SELLERS, {
            "src/drivers/kit.testkit.ts": PURE,
            "src/driversx/pure.ts": PURE,
          }),
          ...within(PLAIN, { "src/drivers/pure.ts": PURE }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, DRIVER_IO)).toEqual(hits(SELLERS, Record.keys(HIDING)));
        expect(hitsFrom(diags, IO)).toEqual({});
        expect(hitsFrom(diags, ADAPTER_IO)).toEqual({});
        expect(hitsFrom(diags, ADAPTERS)).toEqual({});
        const message = messageOf(diags, DRIVER_IO, `${SELLERS}/src/drivers/parser.ts`);
        expect(message).toContain("reaches no browser or HTTP I/O");
        expect(message).toContain("src/parsers/**");
        expect(message).toContain("where an oracle owns it");
        expect(message).toContain("(run `starship explain starship/driver-io`)");
      },
    ),
  );

  test(
    "type-only imports of every browser-driver package count as driver I/O, and stay free of I/O for the other rules",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(SELLERS, {
            ...Record.fromEntries(
              Array.map(BROWSER_DRIVER_PACKAGES, (name): [string, string] => [
                `src/drivers/${name}.ts`,
                `export type { Page } from "${name}";\nexport const name = "${name}";\n`,
              ]),
            ),
            "src/page.ts": PAGE,
            "src/http/page.ts": PAGE,
          }),
        },
      },
      (diags) => {
        expect(BROWSER_DRIVER_PACKAGES).toEqual([
          "playwright",
          "playwright-core",
          "patchright",
          "patchright-core",
          "puppeteer",
          "puppeteer-core",
        ]);
        expect(hitsFrom(diags, DRIVER_IO)).toEqual({});
        expect(hitsFrom(diags, IO)).toEqual({});
        expect(hitsFrom(diags, ADAPTER_IO)).toEqual({ [`${SELLERS}/src/http/page.ts`]: 1 });
      },
    ),
  );
});

const value = (specifier: string): string => `export { read } from "${specifier}";\n`;
const typed = (specifier: string): string =>
  lines(`import type { Read } from "${specifier}";`, "export const open = (read: Read) => read;");
const inline = (specifier: string): string =>
  `export const open = (read: import("${specifier}").Read) => read;\n`;
const shell = (specifier: string): string =>
  lines(`import { read } from "${specifier}";`, "export const open = (id: number) => read(id);");

describe("module patterns in ioWalls httpPackages", () => {
  const READ = "@acme/browser/driver/read";
  const BELOW = `${READ}/sub`;
  const LOOKALIKE = `${READ}er`;
  const SIBLING = "@acme/browser/contracts";
  const MODEL = "packages/model";
  const API = "apps/api";

  const project = {
    config: starshipConfig({
      workspaces: {
        packages: {
          ...PACKAGES,
          "@acme/model": { kind: "shared" },
          "@acme/orders": { kind: "domain" },
          "@acme/api": { kind: "service" },
        },
      },
      packs: [
        Starship.core(),
        Starship.ioWalls({ httpPackages: [READ, "@acme/http", "@wrapped/*"] }),
        Starship.thinShell(),
      ],
    }),
    base: {
      ...BASE,
      "package.json": ROOT("packages/*", "apps/*"),
      [`${MODEL}/package.json`]: pkg("@acme/model"),
      "packages/orders/package.json": pkg("@acme/orders"),
      [`${API}/package.json`]: pkg("@acme/api"),
    },
  };

  test(
    "driver-io counts value, type-only, and inline type imports of a listed subpath, directly or through another file, and never a sibling subpath",
    linted(
      {
        config: project.config,
        files: {
          ...project.base,
          ...within(SELLERS, {
            "src/drivers/value.ts": value(READ),
            "src/drivers/value-below.ts": value(BELOW),
            "src/drivers/typed.ts": typed(READ),
            "src/drivers/typed-below.ts": typed(BELOW),
            "src/drivers/inline.ts": inline(READ),
            "src/drivers/whole.ts": typed("@acme/http"),
            "src/drivers/whole-below.ts": typed("@acme/http/client"),
            "src/drivers/scope.ts": typed("@wrapped/sdk/client"),
            "src/drivers/over-value.ts": 'export { read } from "./value.ts";\n',
            "src/drivers/over-typed.ts": 'export { open } from "./typed.ts";\n',
            "src/drivers/over-inline.ts": 'export { open } from "./inline.ts";\n',
            "src/drivers/over-http.ts": 'export { open } from "../http/port.ts";\n',
            "src/http/port.ts": typed(READ),
            "src/drivers/sibling-value.ts": value(SIBLING),
            "src/drivers/sibling-typed.ts": typed(SIBLING),
            "src/drivers/sibling-inline.ts": inline(SIBLING),
            "src/drivers/over-sibling.ts": 'export { open } from "./sibling-typed.ts";\n',
            "src/drivers/lookalike.ts": typed(LOOKALIKE),
            "src/drivers/root.ts": typed("@acme/browser"),
            "src/drivers/whole-lookalike.ts": typed("@acme/http-extra"),
            "src/drivers/typed-target.ts": lines(
              'import type { open } from "./typed.ts";',
              "export const run = (value: typeof open) => value;",
            ),
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, DRIVER_IO)).toEqual(
          hits(SELLERS, [
            "src/drivers/sibling-value.ts",
            "src/drivers/sibling-typed.ts",
            "src/drivers/sibling-inline.ts",
            "src/drivers/over-sibling.ts",
            "src/drivers/lookalike.ts",
            "src/drivers/root.ts",
            "src/drivers/whole-lookalike.ts",
            "src/drivers/typed-target.ts",
          ]),
        );
        expect(hitsFrom(diags, IO)).toEqual({});
        expect(hitsFrom(diags, ADAPTER_IO)).toEqual({ [`${SELLERS}/src/http/port.ts`]: 1 });
      },
    ),
  );

  const CORE_FILES = {
    "src/value.ts": value(READ),
    "src/below.ts": value(BELOW),
    "src/sibling.ts": value(SIBLING),
    "src/lookalike.ts": value(LOOKALIKE),
    "src/typed.ts": typed(READ),
    "src/inline.ts": inline(READ),
  };

  test(
    "io-imports fails a value import of a listed subpath in domain, vendor, shared, and parser code, and passes its types and a sibling subpath",
    linted(
      {
        config: project.config,
        files: {
          ...project.base,
          ...within("packages/orders", CORE_FILES),
          ...within(MODEL, CORE_FILES),
          ...within(SELLERS, CORE_FILES),
          ...within(SELLERS, {
            "src/parsers/value.ts": value(READ),
            "src/parsers/below.ts": value(BELOW),
            "src/parsers/sibling.ts": value(SIBLING),
            "src/parsers/typed.ts": typed(READ),
            "src/parsers/inline.ts": inline(READ),
          }),
        },
      },
      (diags) => {
        const failing = ["src/value.ts", "src/below.ts"];
        expect(hitsFrom(diags, IO)).toEqual({
          ...hits("packages/orders", failing),
          ...hits(MODEL, failing),
          ...hits(SELLERS, [...failing, "src/parsers/value.ts", "src/parsers/below.ts"]),
        });
      },
    ),
  );

  test(
    "contract-boundary and no-pure-modules-in-shell count a value import of a listed subpath only",
    linted(
      {
        config: project.config,
        files: {
          ...project.base,
          ...within(SELLERS, {
            "src/http/value.contract.test.ts": value(READ),
            "src/http/sibling.contract.test.ts": value(SIBLING),
            "src/http/typed.contract.test.ts": typed(READ),
          }),
          ...within(API, {
            "src/value.ts": shell(READ),
            "src/sibling.ts": shell(SIBLING),
            "src/typed.ts": typed(READ),
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, BOUNDARY)).toEqual(
          hits(SELLERS, ["src/http/sibling.contract.test.ts", "src/http/typed.contract.test.ts"]),
        );
        expect(hitsFrom(diags, PURE_MODULES)).toEqual(
          hits(API, ["src/sibling.ts", "src/typed.ts"]),
        );
      },
    ),
  );

  test("file anatomy marks only the declarations that use a listed subpath as HTTP", () => {
    const source = lines(
      `import { read } from "${READ}";`,
      `import { shape } from "${SIBLING}";`,
      `import type { Read } from "${READ}";`,
      "export const load = (id: number) => read(id);",
      "export const check = (id: number) => shape(id);",
      "export const pass = (value: Read) => value;",
    );
    const program: unknown = parseSync("big.ts", source, { preserveParens: false }).program;
    const declarations = isAstNode(program) ? fileAnatomy(program, { db: [], http: [READ] }) : [];
    expect(Array.map(declarations, ({ names, io }) => [names[0], io])).toEqual([
      ["load", "HTTP"],
      ["check", undefined],
      ["pass", undefined],
    ]);
  });
});

describe("I/O walls around src/drivers/**", () => {
  const FETCH = 'export const load = () => fetch("https://shop.example");\n';
  test(
    "io-imports lets drivers speak HTTP and never open the database, and holds every other directory",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(SELLERS, {
            "src/drivers/fetch.ts": FETCH,
            "src/drivers/db.ts": 'export { Pool } from "pg";\nexport const load = fetch;\n',
            "src/drivers/orm.ts": 'export { eq } from "drizzle-orm";\nexport const load = fetch;\n',
            "src/fetch.ts": FETCH,
            "src/parsers/fetch.ts": FETCH,
          }),
          ...within(PLAIN, { "src/drivers/fetch.ts": FETCH }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, IO)).toEqual({
          ...hits(SELLERS, [
            "src/drivers/db.ts",
            "src/drivers/orm.ts",
            "src/fetch.ts",
            "src/parsers/fetch.ts",
          ]),
          ...hits(PLAIN, ["src/drivers/fetch.ts"]),
        });
        expect(messageOf(diags, IO, `${SELLERS}/src/drivers/db.ts`)).toContain(
          "only src/repo/** opens it",
        );
        expect(messageOf(diags, IO, `${SELLERS}/src/fetch.ts`)).toContain(
          "only src/http/** and src/drivers/** call it",
        );
        expect(messageOf(diags, IO, `${PLAIN}/src/drivers/fetch.ts`)).toContain(
          "only src/http/** calls it",
        );
      },
    ),
  );

  test(
    "adapter-imports keeps src/drivers/** out of the core, parsers, src/repo/**, and oracles, directly or through an entry",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(SELLERS, {
            "src/drivers/page.ts": PAGE,
            "src/index.ts": 'export { open } from "./drivers/page.ts";\n',
            "src/live.ts": 'export { open } from "./drivers/page.ts";\n',
            "src/price.ts": PURE,
            "src/core.ts": 'export { open } from "./drivers/page.ts";\n',
            "src/entry.ts": 'export { open } from "./index.ts";\n',
            "src/live-entry.ts": 'export { open } from "./live.ts";\n',
            "src/typed.ts": 'export type { open } from "./drivers/page.ts";\n',
            "src/parsers/cart.ts": 'export { open } from "../drivers/page.ts";\n',
            "src/laws.oracle.test.ts": 'export { open } from "./drivers/page.ts";\n',
            "src/drivers/laws.oracle.test.ts": 'export { open } from "./page.ts";\n',
            "src/repo/rows.ts": 'export { Pool } from "pg";\n',
            "src/repo/driven.ts": lines(
              'export { Pool } from "pg";',
              'export { open } from "../drivers/page.ts";',
            ),
            "src/http/client.ts": lines(
              'export { request } from "node:http";',
              'export { open } from "../drivers/page.ts";',
            ),
            "src/drivers/session.ts": lines(
              'export { open } from "./page.ts";',
              'export { request } from "../http/client.ts";',
              'export { parse } from "../parsers/html.ts";',
              'export { double } from "../price.ts";',
            ),
            "src/drivers/stored.ts": lines(
              'export { open } from "./page.ts";',
              'export { Pool } from "../repo/rows.ts";',
            ),
            "src/parsers/html.ts": "export const parse = (html: string): string => html;\n",
            "src/page.testkit.ts": 'export { open } from "./drivers/page.ts";\n',
            "src/drivers/page.contract.test.ts": lines(
              'import { open } from "./page.ts";',
              "export const opened = [open, fetch];",
            ),
          }),
          ...within(PLAIN, {
            "src/drivers/page.ts": PAGE,
            "src/core.ts": 'export { open } from "./drivers/page.ts";\n',
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, ADAPTERS)).toEqual(
          hits(SELLERS, [
            "src/core.ts",
            "src/entry.ts",
            "src/live-entry.ts",
            "src/typed.ts",
            "src/parsers/cart.ts",
            "src/laws.oracle.test.ts",
            "src/drivers/laws.oracle.test.ts",
            "src/repo/driven.ts",
            "src/drivers/stored.ts",
          ]),
        );
        expect(messageOf(diags, ADAPTERS, `${SELLERS}/src/core.ts`)).toContain(
          `imports the adapter ${SELLERS}/src/drivers/page.ts`,
        );
        expect(messageOf(diags, ADAPTERS, `${SELLERS}/src/entry.ts`)).toContain(
          `which reaches the adapter ${SELLERS}/src/drivers/page.ts`,
        );
        expect(messageOf(diags, ADAPTERS, `${SELLERS}/src/drivers/stored.ts`)).toContain(
          "src/repo/** and src/drivers/** never import each other",
        );
      },
    ),
  );

  test(
    "adapter-imports fails a driver's types in the core, parsers, src/repo/**, and oracles, and a repo's types in a driver",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(SELLERS, {
            "src/drivers/page.ts": PAGE,
            "src/repo/rows.ts": 'export { Pool } from "pg";\n',
            "src/core.ts": 'export type { open } from "./drivers/page.ts";\n',
            "src/inline.ts": 'export type Page = typeof import("./drivers/page.ts");\n',
            "src/parsers/cart.ts": 'export type { open } from "../drivers/page.ts";\n',
            "src/parsers/inline.ts": 'export type Page = typeof import("../drivers/page.ts");\n',
            "src/laws.oracle.test.ts": 'export type { open } from "./drivers/page.ts";\n',
            "src/repo/driven.ts": lines(
              'export { Pool } from "pg";',
              'export type { open } from "../drivers/page.ts";',
            ),
            "src/drivers/stored.ts": lines(
              'export { open } from "./page.ts";',
              'export type Rows = typeof import("../repo/rows.ts");',
            ),
            "src/http/client.ts": lines(
              'export { request } from "node:http";',
              'export type { open } from "../drivers/page.ts";',
              'export type Rows = typeof import("../repo/rows.ts");',
            ),
            "src/drivers/session.ts": lines(
              'export { open } from "./page.ts";',
              'export type Client = typeof import("../http/client.ts");',
            ),
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, ADAPTERS)).toEqual(
          hits(SELLERS, [
            "src/core.ts",
            "src/inline.ts",
            "src/parsers/cart.ts",
            "src/parsers/inline.ts",
            "src/laws.oracle.test.ts",
            "src/repo/driven.ts",
            "src/drivers/stored.ts",
          ]),
        );
        expect(messageOf(diags, ADAPTERS, `${SELLERS}/src/drivers/stored.ts`)).toContain(
          "never import each other, not even for types",
        );
      },
    ),
  );

  const BRANCHY = lines(
    'export const load = () => fetch("https://shop.example");',
    "export const pick = (value: number): number => {",
    ...Array.map(Array.range(1, 20), (index) => `  if (value === ${index}) return ${index * 2};`),
    "  return 0;",
    "};",
  );

  test(
    "adapter-branches caps src/http/** and leaves src/drivers/** alone",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(SELLERS, {
            "src/drivers/checkout.ts": BRANCHY,
            "src/http/checkout.ts": BRANCHY,
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, BRANCHES)).toEqual({ [`${SELLERS}/src/http/checkout.ts`]: 2 });
        expect(hitsFrom(diags, DRIVER_IO)).toEqual({});
      },
    ),
  );
});

describe("tests and oracles beside src/drivers/**", () => {
  const owns = {
    "src/sellers.oracle.test.ts": lines(
      "export const law = {",
      '  owns: ["src/drivers/foo.ts", "./src/drivers/shopify/cart.ts#open", "src/price.ts"],',
      "};",
    ),
  };
  test(
    "an oracle owns no driver of a vendor with drivers turned on, and owns those of another vendor",
    linted(
      {
        config: starshipConfig(CORE_ONLY(PACKAGES)),
        files: { ...BASE, ...within(SELLERS, owns), ...within(PLAIN, owns) },
      },
      (diags) => {
        expect(hitsFrom(diags, PURITY)).toEqual({ [`${SELLERS}/src/sellers.oracle.test.ts`]: 2 });
        expect(messageOf(diags, PURITY, `${SELLERS}/src/sellers.oracle.test.ts`)).toContain(
          'owns the driver "src/drivers/foo.ts"',
        );
      },
    ),
  );

  const TESTS = {
    "src/drivers/foo.ts": PAGE,
    "src/drivers/live.contract.test.ts": lines(
      'import { open } from "./foo.ts";',
      "export const live = [open, fetch];",
    ),
    "src/drivers/sdk.contract.test.ts": 'export { client } from "@acme/sdk";\n',
    "src/drivers/saved.contract.test.ts": lines(
      'import { readFileSync } from "node:fs";',
      'import { open } from "./foo.ts";',
      "export const saved = [readFileSync, open];",
    ),
    "src/drivers/browser.contract.test.ts": lines(
      'import { chromium } from "playwright";',
      'import { open } from "./foo.ts";',
      "export const launched = [chromium, open];",
    ),
    "src/drivers/browser.testkit.ts": 'export { chromium } from "patchright";\n',
    "src/drivers/kit.contract.test.ts": 'export { chromium } from "./browser.testkit.ts";\n',
    "src/drivers/typed.contract.test.ts": lines(
      'import type { Page } from "playwright";',
      'import { open } from "./foo.ts";',
      "export const opened = (page: Page) => open(page);",
    ),
    "src/drivers/db.contract.test.ts": 'export { Pool } from "pg";\nexport const live = fetch;\n',
    "src/drivers/db.testkit.ts": 'export { eq } from "drizzle-orm";\n',
    "src/drivers/orm.contract.test.ts": lines(
      'export { eq } from "./db.testkit.ts";',
      "export const live = fetch;",
    ),
  };

  test(
    "contract-boundary takes HTTP, saved fixtures, and a real browser under src/drivers/**, and no database without a db slice",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              ...PACKAGES,
              "@acme/stored": { kind: "vendor", db: "stored", vendor: { drivers: true } },
              "@acme/db": { kind: "platform" },
            },
          },
          packs: [
            Starship.core(),
            Starship.database({ package: "@acme/db" }),
            Starship.ioWalls({ httpPackages: ["@acme/sdk"] }),
          ],
        }),
        files: {
          ...BASE,
          "packages/stored/package.json": pkg("@acme/stored"),
          "packages/db/package.json": pkg("@acme/db"),
          ...within(SELLERS, TESTS),
          ...within("packages/stored", TESTS),
          ...within(PLAIN, {
            "src/drivers/browser.contract.test.ts": TESTS["src/drivers/browser.contract.test.ts"],
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, BOUNDARY)).toEqual({
          ...hits(SELLERS, [
            "src/drivers/typed.contract.test.ts",
            "src/drivers/db.contract.test.ts",
            "src/drivers/orm.contract.test.ts",
          ]),
          ...hits("packages/stored", ["src/drivers/typed.contract.test.ts"]),
          ...hits(PLAIN, ["src/drivers/browser.contract.test.ts"]),
        });
        expect(messageOf(diags, BOUNDARY, `${SELLERS}/src/drivers/db.contract.test.ts`)).toContain(
          'reaches the database ("pg")',
        );
        expect(
          messageOf(diags, BOUNDARY, `${SELLERS}/src/drivers/typed.contract.test.ts`),
        ).toContain("neither it nor a testkit it imports reaches a real boundary");
      },
    ),
  );
});

test("toOxlintConfig marks a vendor with drivers turned on for the lint and oracle rules", () => {
  const root = scratchProject(BASE);
  const { rules } = toOxlintConfig(
    Starship.define({
      workspaces: {
        packages: {
          ...PACKAGES,
          "@acme/plain": { kind: "vendor", vendor: { drivers: false } },
          "@acme/checkout-browser": { kind: "vendor", vendor: { drivers: true } },
        },
      },
      packs: [Starship.core(), Starship.oracle()],
    }),
    { root, jsPlugins: [{ name: "oracle", specifier: "oracle" }] },
  );
  const workspaces = [
    { name: "@acme/checkout-browser", dir: BROWSER, kind: "vendor", vendorDrivers: true },
    { name: "@acme/plain", dir: PLAIN, kind: "vendor" },
    {
      name: "@acme/sellers",
      dir: SELLERS,
      kind: "vendor",
      vendorParsers: true,
      vendorDrivers: true,
    },
  ];
  for (const rule of [
    "starship/driver-io",
    "starship/contract-boundary",
    "starship/io-imports",
    "starship/adapter-imports",
    "starship/oracle-purity",
    "oracle/require-oracle-tests",
  ]) {
    expect(rules?.[rule], rule).toMatchObject(["error", { workspaces }]);
  }
});
