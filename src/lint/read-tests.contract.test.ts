import { Array, Record } from "effect";
import { afterAll, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import type { StarshipConfigInput } from "../core/index.ts";
import { Starship } from "../core/index.ts";
import { toOxlintConfig } from "./config.ts";
import {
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

const COVERAGE = "starship(require-read-tests)";
const BOUNDARY = "starship(contract-boundary)";
const IO = "starship(io-imports)";
const ADAPTERS = "starship(adapter-imports)";
const PURITY = "starship(oracle-purity)";
const PLACEMENT = "oracle(require-oracle-tests)";
const CORE_IMPORTS = "starship-effect(domain-core-imports)";
const MUTABLE = "starship-effect(no-domain-mutable-state)";
const SIGNATURES = "starship-effect(immutable-domain-signatures)";

afterAll(removeProjects);

const linted = lintTogether();

const EFFECT_PLUGIN = {
  name: "starship-effect",
  specifier: fileURLToPath(import.meta.resolve("@stacbuild/starship/effect/plugin")),
};

const ORACLE_PLUGIN = {
  name: "oracle",
  specifier: fileURLToPath(import.meta.resolve("@stacbuild/starship/oracle/plugin")),
};

const ORDERS = "packages/orders";
const PURE_READS = "packages/fees";
const PLAIN = "packages/plain";
const MODEL = "packages/model";
const TERMS = "packages/terms";

const PACKAGES: StarshipConfigInput["workspaces"]["packages"] = {
  "@acme/orders": { kind: "domain", db: "orders", domain: { reads: true } },
  "@acme/fees": { kind: "domain", domain: { reads: true } },
  "@acme/plain": { kind: "domain", db: "plain" },
  "@acme/model": { kind: "shared", shared: { schemas: true } },
  "@acme/terms": { kind: "shared" },
  "@acme/db": { kind: "platform" },
  "@acme/api": { kind: "service" },
};

const CONFIG = starshipConfig({
  workspaces: { packages: PACKAGES },
  packs: [
    Starship.core(),
    Starship.database({ package: "@acme/db" }),
    Starship.ioWalls({ httpPackages: ["@acme/sdk"] }),
  ],
});

const WITH_PLUGINS = starshipConfig(
  {
    workspaces: { packages: PACKAGES },
    packs: [
      Starship.core(),
      Starship.database({ package: "@acme/db" }),
      Starship.effect(),
      Starship.oracle(),
    ],
  },
  { jsPlugins: [EFFECT_PLUGIN, ORACLE_PLUGIN] },
);

const BASE = {
  "tsconfig.json": TSCONFIG,
  "package.json": ROOT("packages/*", "apps/*"),
  [`${ORDERS}/package.json`]: pkg("@acme/orders", {
    exports: {
      ".": "./src/index.ts",
      "./live": "./src/live.ts",
      "./reads/*": "./src/reads/*.ts",
    },
  }),
  [`${PURE_READS}/package.json`]: pkg("@acme/fees"),
  [`${PLAIN}/package.json`]: pkg("@acme/plain"),
  [`${MODEL}/package.json`]: pkg("@acme/model"),
  [`${TERMS}/package.json`]: pkg("@acme/terms"),
  "packages/db/package.json": pkg("@acme/db", {
    exports: { ".": "./src/index.ts", "./schema/*": "./src/schema/*.ts" },
  }),
  "packages/db/src/schema/orders.ts": "export type OrderRow = { readonly cents: number };\n",
  "apps/api/package.json": pkg("@acme/api"),
};

const PURE = "export const double = (value: number): number => value * 2;\n";

const REPO = 'export { eq as orders } from "drizzle-orm";\n';

const HTTP = 'export { request } from "node:http";\n';

const DASHBOARD = lines(
  'import type { OrderRow } from "@acme/db/schema/orders";',
  'import { double } from "../price.ts";',
  'import { label } from "./helper.ts";',
  "export const dashboard = (row: OrderRow): string => label(double(row.cents));",
);

const HELPER = "export const label = (cents: number): string => `${cents}`;\n";

const READS = {
  "src/price.ts": PURE,
  "src/reads/dashboard.ts": DASHBOARD,
  "src/reads/helper.ts": HELPER,
};

const within = (
  dir: string,
  files: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.map(Record.toEntries(files), ([file, text]) => [`${dir}/${file}`, text]),
  );

const hits = (dir: string, files: ReadonlyArray<string>): Readonly<Record<string, number>> =>
  Record.fromEntries(Array.map(files, (file): [string, number] => [`${dir}/${file}`, 1]));

describe("require-read-tests", () => {
  test(
    "passes reads that a contract test under src/reads/** or src/repo/** reaches and files with types only, and fails the rest",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(ORDERS, {
            "src/price.ts": PURE,
            "src/reads/direct.ts": PURE,
            "src/reads/direct.contract.test.ts": lines(
              'import { double } from "./direct.ts";',
              'import type { limit } from "./typed-only-use.ts";',
              "export const checked = double;",
              "export type Limit = typeof limit;",
            ),
            "src/reads/dashboard.ts": DASHBOARD,
            "src/reads/helper.ts": HELPER,
            "src/repo/dashboard.ts": lines(
              'export { eq } from "drizzle-orm";',
              'export { dashboard } from "../reads/dashboard.ts";',
            ),
            "src/repo/dashboard.contract.test.ts": lines(
              'import { dashboard, eq } from "./dashboard.ts";',
              'import { Pool } from "pg";',
              "export const checked = [dashboard, eq, Pool];",
            ),
            "src/reads/kit.ts": PURE,
            "src/reads/kit.testkit.ts": 'export { double } from "./kit.ts";\n',
            "src/reads/nested/kit.contract.test.ts":
              'export { double } from "../kit.testkit.ts";\n',
            "src/reads/named.ts": PURE,
            "src/reads/named.contract.test.ts":
              'export { double } from "@acme/orders/reads/named";\n',
            "src/reads/types.ts": lines(
              'import type { OrderRow } from "@acme/db/schema/orders";',
              "export type Dashboard = { readonly rows: ReadonlyArray<OrderRow> };",
            ),
            "src/reads/orphan.ts": PURE,
            "src/reads/typed-only-use.ts": "export const limit = 1;\n",
            "src/reads/over-http.ts": PURE,
            "src/http/client.contract.test.ts": lines(
              'import { double } from "../reads/over-http.ts";',
              "export const loaded = [double, fetch];",
            ),
            "src/reads/by-oracle.ts": PURE,
            "src/laws.oracle.test.ts": 'export { double } from "./reads/by-oracle.ts";\n',
          }),
          ...within(PURE_READS, { "src/reads/orphan.ts": PURE }),
          ...within(PLAIN, { "src/reads/orphan.ts": PURE }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, COVERAGE)).toEqual({
          ...hits(ORDERS, [
            "src/reads/orphan.ts",
            "src/reads/typed-only-use.ts",
            "src/reads/over-http.ts",
            "src/reads/by-oracle.ts",
          ]),
          ...hits(PURE_READS, ["src/reads/orphan.ts"]),
        });
        const message = messageOf(diags, COVERAGE, `${ORDERS}/src/reads/orphan.ts`);
        expect(message).toContain("domain: { reads: true }");
        expect(message).toContain("(run `starship explain starship/require-read-tests`)");
        expect(hitsFrom(diags, BOUNDARY)).toEqual({});
      },
    ),
  );
});

const READ_IMPORTERS = {
  "src/core.ts": 'export { dashboard } from "./reads/dashboard.ts";\n',
  "src/typed.ts": 'export type { dashboard } from "./reads/dashboard.ts";\n',
  "src/inline.ts": 'export type Dashboard = typeof import("./reads/dashboard.ts");\n',
  "src/named.ts": 'export { dashboard } from "@acme/orders/reads/dashboard";\n',
  "src/named-typed.ts": 'export type { dashboard } from "@acme/orders/reads/dashboard";\n',
  "src/named-inline.ts": 'export type Dashboard = typeof import("@acme/orders/reads/dashboard");\n',
  "src/dynamic.ts": 'export const load = () => import("./reads/dashboard.ts");\n',
  "src/entry.ts": 'export { dashboard } from "./index.ts";\n',
  "src/live-entry.ts": 'export type { dashboard } from "./live.ts";\n',
  "src/entry-inline.ts": 'export type Entry = typeof import("./index.ts");\n',
  "src/laws.oracle.test.ts": 'export { dashboard } from "./reads/dashboard.ts";\n',
  "src/typed.oracle.test.ts": 'export type { dashboard } from "./reads/dashboard.ts";\n',
  "src/inline.oracle.test.ts": 'export type Dashboard = typeof import("./reads/dashboard.ts");\n',
  "src/entry.oracle.test.ts": 'export { dashboard } from "./index.ts";\n',
  "src/reads/laws.oracle.test.ts": 'export { dashboard } from "./dashboard.ts";\n',
};

const ENTRIES = {
  "src/index.ts": 'export { dashboard } from "./reads/dashboard.ts";\n',
  "src/live.ts": 'export { dashboard } from "./reads/dashboard.ts";\n',
};

describe("the one-way wall around src/reads/**", () => {
  test(
    "adapter-imports keeps reads out of the core and oracles, for values and types, directly, by subpath, or through an entry",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(ORDERS, {
            ...READS,
            ...ENTRIES,
            ...READ_IMPORTERS,
            "src/repo/dashboard.ts": lines(
              'export { eq } from "drizzle-orm";',
              'export { dashboard } from "../reads/dashboard.ts";',
            ),
            "src/http/client.ts": lines(
              'export { request } from "node:http";',
              'export { dashboard } from "@acme/orders/reads/dashboard";',
            ),
            "src/dashboard.testkit.ts": 'export { dashboard } from "./reads/dashboard.ts";\n',
            "src/reads/dashboard.contract.test.ts": 'export { dashboard } from "./dashboard.ts";\n',
          }),
          ...within(PLAIN, { ...READS, "src/core.ts": READ_IMPORTERS["src/core.ts"] }),
          "apps/api/src/index.ts": 'export { dashboard } from "@acme/orders/reads/dashboard";\n',
        },
      },
      (diags) => {
        expect(hitsFrom(diags, ADAPTERS)).toEqual(hits(ORDERS, Record.keys(READ_IMPORTERS)));
        expect(messageOf(diags, ADAPTERS, `${ORDERS}/src/named-typed.ts`)).toContain(
          `imports the read model ${ORDERS}/src/reads/dashboard.ts; in @acme/orders (domain) src/reads/** imports the core and never the reverse, and a type counts too.`,
        );
        expect(messageOf(diags, ADAPTERS, `${ORDERS}/src/entry.ts`)).toContain(
          `imports the read model ${ORDERS}/src/reads/dashboard.ts through ${ORDERS}/src/index.ts`,
        );
      },
    ),
  );

  test(
    "src/reads/** imports the core, its siblings, and row types, and never src/repo/**, src/http/**, a database, or HTTP",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(ORDERS, {
            ...READS,
            "src/index.ts": lines(
              'export { double } from "./price.ts";',
              'export { orders } from "./repo/orders.ts";',
            ),
            "src/repo/orders.ts": REPO,
            "src/http/client.ts": HTTP,
            "src/reads/repo.ts": 'export { orders } from "../repo/orders.ts";\n',
            "src/reads/repo-typed.ts": 'export type { orders } from "../repo/orders.ts";\n',
            "src/reads/repo-inline.ts":
              'export type Orders = typeof import("../repo/orders.ts");\n',
            "src/reads/http.ts": 'export { request } from "../http/client.ts";\n',
            "src/reads/http-typed.ts": 'export type { request } from "../http/client.ts";\n',
            "src/reads/entry.ts": 'export type { orders } from "../index.ts";\n',
            "src/reads/pg.ts": 'export { Pool } from "pg";\n',
            "src/reads/table.ts": 'export { orders } from "@acme/db/schema/orders";\n',
            "src/reads/fetch.ts": 'export const load = () => fetch("https://acme.example");\n',
            "src/reads/sdk.ts": 'export { client } from "@acme/sdk";\n',
          }),
          ...within(PLAIN, {
            "src/repo/orders.ts": REPO,
            "src/reads/repo.ts": 'export { orders } from "../repo/orders.ts";\n',
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, ADAPTERS)).toEqual({
          ...hits(ORDERS, [
            "src/reads/repo.ts",
            "src/reads/repo-typed.ts",
            "src/reads/repo-inline.ts",
            "src/reads/http.ts",
            "src/reads/http-typed.ts",
            "src/reads/entry.ts",
          ]),
          ...hits(PLAIN, ["src/reads/repo.ts"]),
        });
        expect(hitsFrom(diags, IO)).toEqual(
          hits(ORDERS, [
            "src/reads/pg.ts",
            "src/reads/table.ts",
            "src/reads/fetch.ts",
            "src/reads/sdk.ts",
          ]),
        );
        expect(messageOf(diags, ADAPTERS, `${ORDERS}/src/reads/repo.ts`)).toContain(
          "never src/repo/** or src/http/**, not even for types",
        );
        expect(messageOf(diags, ADAPTERS, `${ORDERS}/src/reads/entry.ts`)).toContain(
          `imports the adapter ${ORDERS}/src/repo/orders.ts through ${ORDERS}/src/index.ts`,
        );
        expect(messageOf(diags, ADAPTERS, `${PLAIN}/src/reads/repo.ts`)).toContain(
          "only src/index.ts, src/live.ts, and the adapters do",
        );
      },
    ),
  );
});

describe("oracle-purity and the directories that contract tests own", () => {
  const owns = {
    "src/laws.oracle.test.ts": lines(
      "export const law = {",
      '  owns: ["src/reads/dashboard.ts", "./src/reads/orders/totals.ts#sum", "src/schemas/order.ts", "./src/schemas/orders/line.ts#Line", "src/price.ts"],',
      "};",
    ),
  };
  test(
    "an oracle owns no read of a domain with reads on and no schema of a shared package with schemas on",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(ORDERS, owns),
          ...within(PLAIN, owns),
          ...within(MODEL, owns),
          ...within(TERMS, {
            "src/laws.oracle.test.ts": 'export const law = { owns: ["src/repo/price.ts"] };\n',
            "src/schemas.oracle.test.ts": owns["src/laws.oracle.test.ts"],
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, PURITY)).toEqual({
          [`${ORDERS}/src/laws.oracle.test.ts`]: 2,
          [`${MODEL}/src/laws.oracle.test.ts`]: 2,
        });
        expect(messageOf(diags, PURITY, `${ORDERS}/src/laws.oracle.test.ts`)).toContain(
          'owns the read model "src/reads/dashboard.ts"',
        );
        expect(messageOf(diags, PURITY, `${MODEL}/src/laws.oracle.test.ts`)).toContain(
          'owns the schema module "src/schemas/order.ts"',
        );
      },
    ),
  );
});

const READ_TESTS = {
  "src/reads/dashboard.ts": PURE,
  "src/reads/pure.contract.test.ts": 'export { double } from "./dashboard.ts";\n',
  "src/reads/saved.contract.test.ts": lines(
    'import { readFileSync } from "node:fs";',
    'import { double } from "./dashboard.ts";',
    "export const checked = [readFileSync, double];",
  ),
  "src/reads/kit.testkit.ts": 'export { double } from "./dashboard.ts";\n',
  "src/reads/kit.contract.test.ts": 'export { double } from "./kit.testkit.ts";\n',
  "src/reads/pg.contract.test.ts": lines(
    'import { Pool } from "pg";',
    'import { double } from "./dashboard.ts";',
    "export const checked = [Pool, double];",
  ),
  "src/reads/harness.contract.test.ts": lines(
    'import { database } from "@stacbuild/starship/testing/postgres";',
    'import { double } from "./dashboard.ts";',
    "export const checked = [database, double];",
  ),
  "src/reads/harness-types.contract.test.ts": lines(
    'import type { Database } from "@stacbuild/starship/testing/postgres";',
    'import { double } from "./dashboard.ts";',
    "export const checked = (database: Database) => [database, double];",
  ),
  "src/reads/query.contract.test.ts": lines(
    'import { database } from "@stacbuild/starship/testing/postgres";',
    "export const checked = database;",
  ),
  "src/reads/live.contract.test.ts": lines(
    'import { double } from "./dashboard.ts";',
    'export const checked = [double, fetch("https://acme.example")];',
  ),
  "src/reads/live-pg.contract.test.ts": lines(
    'import { Pool } from "pg";',
    'import { client } from "@acme/sdk";',
    'import { double } from "./dashboard.ts";',
    "export const checked = [Pool, client, double];",
  ),
  "src/reads/unread.contract.test.ts": lines(
    'import { readFileSync } from "node:fs";',
    'import type { double } from "./dashboard.ts";',
    "export const checked = (value: typeof double) => [readFileSync, value];",
  ),
};

describe("contract-boundary under src/reads/** and src/schemas/**", () => {
  test(
    "a read test runs on fixtures or on the declared db slice, and reaches no HTTP and no undeclared database",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(ORDERS, READ_TESTS),
          ...within(PURE_READS, READ_TESTS),
          ...within(PLAIN, {
            "src/reads/dashboard.ts": PURE,
            "src/reads/pure.contract.test.ts": READ_TESTS["src/reads/pure.contract.test.ts"],
          }),
        },
      },
      (diags) => {
        const everywhere = [
          "src/reads/live.contract.test.ts",
          "src/reads/live-pg.contract.test.ts",
          "src/reads/unread.contract.test.ts",
        ];
        expect(hitsFrom(diags, BOUNDARY)).toEqual({
          ...hits(ORDERS, everywhere),
          ...hits(PURE_READS, [
            ...everywhere,
            "src/reads/pg.contract.test.ts",
            "src/reads/harness.contract.test.ts",
            "src/reads/query.contract.test.ts",
          ]),
          ...hits(PLAIN, ["src/reads/pure.contract.test.ts"]),
        });
        expect(
          messageOf(diags, BOUNDARY, `${ORDERS}/src/reads/live-pg.contract.test.ts`),
        ).toContain(
          'is a read contract test in @acme/orders (domain), but reaches HTTP ("@acme/sdk")',
        );
        expect(
          messageOf(diags, BOUNDARY, `${PURE_READS}/src/reads/harness.contract.test.ts`),
        ).toContain('reaches the database ("@stacbuild/starship/testing/postgres")');
        expect(messageOf(diags, BOUNDARY, `${ORDERS}/src/reads/unread.contract.test.ts`)).toContain(
          "loads a production file under src/reads/**",
        );
      },
    ),
  );

  const SCHEMA_TESTS = {
    "src/schemas/order.ts": PURE,
    "src/price.ts": PURE,
    "src/schemas/codec.contract.test.ts": 'export { double } from "./order.ts";\n',
    "src/schemas/saved.contract.test.ts": lines(
      'import { readFileSync } from "node:fs";',
      'import { double } from "./order.ts";',
      "export const checked = [readFileSync, double];",
    ),
    "src/schemas/pg.contract.test.ts": lines(
      'import { Pool } from "pg";',
      'import { double } from "./order.ts";',
      "export const checked = [Pool, double];",
    ),
    "src/schemas/harness.contract.test.ts": lines(
      'import { database } from "@stacbuild/starship/testing/postgres";',
      'import { double } from "./order.ts";',
      "export const checked = [database, double];",
    ),
    "src/schemas/live.contract.test.ts": lines(
      'import { double } from "./order.ts";',
      'export const checked = [double, fetch("https://acme.example")];',
    ),
    "src/schemas/other.contract.test.ts": 'export { double } from "../price.ts";\n',
  };

  test(
    "a schema test runs a schema on fixtures, and reaches no database or HTTP",
    linted(
      {
        config: CONFIG,
        files: {
          ...BASE,
          ...within(MODEL, SCHEMA_TESTS),
          ...within(TERMS, {
            "src/schemas/order.ts": PURE,
            "src/schemas/codec.contract.test.ts":
              SCHEMA_TESTS["src/schemas/codec.contract.test.ts"],
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, BOUNDARY)).toEqual({
          ...hits(MODEL, [
            "src/schemas/pg.contract.test.ts",
            "src/schemas/harness.contract.test.ts",
            "src/schemas/live.contract.test.ts",
            "src/schemas/other.contract.test.ts",
          ]),
          ...hits(TERMS, ["src/schemas/codec.contract.test.ts"]),
        });
        expect(messageOf(diags, BOUNDARY, `${MODEL}/src/schemas/live.contract.test.ts`)).toContain(
          "is a schema contract test in @acme/model (shared), but reaches HTTP (`fetch`); a test under src/schemas/** decodes and encodes fixtures.",
        );
      },
    ),
  );
});

describe("the Effect and oracle plugins under src/reads/** and src/schemas/**", () => {
  const IMPURE = {
    "imports.ts": 'export { readFileSync } from "node:fs";\n',
    "state.ts": "let count = 0;\nexport const next = (): number => ++count;\n",
    "signature.ts": "export const total = (rows: Array<number>): number => rows.length;\n",
  };
  const beside = (dir: string): Readonly<Record<string, string>> => within(dir, IMPURE);
  test(
    "hold both directories to the pure core, pass row types, and place contract tests there",
    linted(
      {
        config: WITH_PLUGINS,
        files: {
          ...BASE,
          ...within(ORDERS, {
            ...READS,
            ...beside("src/reads"),
            "src/reads/dashboard.contract.test.ts": 'export { dashboard } from "./dashboard.ts";\n',
          }),
          ...within(MODEL, {
            ...beside("src/schemas"),
            "src/schemas/order.ts": PURE,
            "src/schemas/order.contract.test.ts": 'export { double } from "./order.ts";\n',
          }),
          ...within(PLAIN, {
            "src/reads/dashboard.contract.test.ts": 'export { dashboard } from "./dashboard.ts";\n',
          }),
          ...within(TERMS, {
            "src/schemas/order.contract.test.ts": 'export { double } from "./order.ts";\n',
          }),
        },
      },
      (diags) => {
        for (const [rule, file] of [
          [CORE_IMPORTS, "imports.ts"],
          [MUTABLE, "state.ts"],
          [SIGNATURES, "signature.ts"],
        ] as const) {
          expect(hitsFrom(diags, rule), rule).toEqual({
            ...hits(ORDERS, [`src/reads/${file}`]),
            ...hits(MODEL, [`src/schemas/${file}`]),
          });
        }
        expect(hitsFrom(diags, PLACEMENT)).toEqual({
          ...hits(PLAIN, ["src/reads/dashboard.contract.test.ts"]),
          ...hits(TERMS, ["src/schemas/order.contract.test.ts"]),
        });
      },
    ),
  );
});

test("toOxlintConfig marks a domain with reads on and a shared package with schemas on for the lint and oracle rules", () => {
  const root = scratchProject(BASE);
  const { rules } = toOxlintConfig(
    Starship.define({
      workspaces: {
        packages: {
          "@acme/orders": { kind: "domain", domain: { reads: true } },
          "@acme/fees": { kind: "domain", domain: { reads: false } },
          "@acme/model": { kind: "shared", shared: { schemas: true } },
          "@acme/terms": { kind: "shared", shared: {} },
        },
      },
      packs: [Starship.core(), Starship.oracle()],
    }),
    { root, jsPlugins: [ORACLE_PLUGIN] },
  );
  const workspaces = [
    { name: "@acme/fees", dir: PURE_READS, kind: "domain" },
    { name: "@acme/model", dir: MODEL, kind: "shared", sharedSchemas: true },
    { name: "@acme/orders", dir: ORDERS, kind: "domain", domainReads: true },
    { name: "@acme/terms", dir: TERMS, kind: "shared" },
  ];
  for (const rule of [
    "starship/require-read-tests",
    "starship/contract-boundary",
    "starship/adapter-imports",
    "starship/oracle-purity",
    "oracle/require-oracle-tests",
  ]) {
    expect(rules?.[rule], rule).toMatchObject(["error", { workspaces }]);
  }
});
