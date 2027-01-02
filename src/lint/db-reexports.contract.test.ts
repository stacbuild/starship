import { Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import type { StarshipConfigInput } from "../core/index.ts";
import { databaseReexporters } from "./database-reexporters.ts";
import type { LintProject } from "./project.testkit.ts";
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
import { discoverLintWorkspaces } from "./workspaces.ts";

const REEXPORT = "starship(no-db-reexport)";

const IO = "starship(io-imports)";

const ADAPTER_IO = "starship(adapter-io)";

const PURE_MODULE = "starship(no-pure-modules-in-shell)";

const BOUNDARY = "starship(contract-boundary)";

afterEach(removeProjects);

const linted = lintTogether();

const DRIZZLE = { dependencies: { "drizzle-orm": "1.0.0" } };

const ENTRY = { exports: { ".": "./src/index.ts" } };

const NEON = { ...ENTRY, ...DRIZZLE };

const PACKAGES: StarshipConfigInput["workspaces"]["packages"] = {
  "@libs/neon": { kind: "platform" },
  "@libs/clock": { kind: "platform" },
  "@libs/model": { kind: "shared" },
  "@domain/orders": { kind: "domain" },
  "@domain/refunds": { kind: "domain" },
  "@apps/api": { kind: "service" },
  "@tools/seed": { kind: "tooling" },
};

const neonRepo = (
  files: Readonly<Record<string, string>>,
  options: Parameters<typeof starshipConfig>[1] = {},
): LintProject => ({
  config: starshipConfig(
    {
      workspaces: { packages: PACKAGES },
      packs: [{ pack: "core" }, { pack: "thinShell" }],
    },
    options,
  ),
  files: {
    "package.json": ROOT("libs/*", "domain/*", "apps/*", "tools/*"),
    "tsconfig.json": TSCONFIG,
    "libs/neon/package.json": pkg("@libs/neon", NEON),
    "libs/clock/package.json": pkg("@libs/clock"),
    "libs/model/package.json": pkg("@libs/model"),
    "domain/orders/package.json": pkg("@domain/orders"),
    "domain/refunds/package.json": pkg("@domain/refunds"),
    "apps/api/package.json": pkg("@apps/api"),
    "tools/seed/package.json": pkg("@tools/seed", DRIZZLE),
    ...files,
  },
});

const SMUGGLED = {
  "libs/neon/src/index.ts": lines('export * from "drizzle-orm";'),
  "libs/clock/src/index.ts": lines("export const now = (): number => 0;"),
  "domain/orders/src/orders.ts": lines(
    'import { eq } from "@libs/neon";',
    "export const paid = (id: string) => eq(id, id);",
  ),
  "domain/orders/src/due.ts": lines(
    'import { now } from "@libs/clock";',
    "export const due = () => now();",
  ),
  "domain/orders/src/filter-type.ts": lines(
    'import type { SQL } from "@libs/neon";',
    "export type Filter = SQL;",
  ),
  "domain/orders/src/repo/orders.ts": lines(
    'import { eq } from "@libs/neon";',
    "export const byId = (id: string) => eq(id, id);",
  ),
  "domain/orders/src/repo/orders.contract.test.ts": lines(
    'import { expect, test } from "bun:test";',
    'import { eq } from "@libs/neon";',
    'test("filters", () => expect(eq(1, 1)).toBeDefined());',
  ),
  "libs/model/src/filter.ts": lines(
    'import { eq } from "@libs/neon";',
    "export const same = (id: string) => eq(id, id);",
  ),
};

const CONSUMERS = { "domain/orders/src/orders.ts": 1, "libs/model/src/filter.ts": 1 };

describe("no-db-reexport", () => {
  test(
    "a platform package that re-exports drizzle-orm and the domain file that imports eq from it both fail without a database pack",
    linted(neonRepo(SMUGGLED), (diags) => {
      expect(hitsFrom(diags, REEXPORT)).toEqual({ "libs/neon/src/index.ts": 1 });
      expect(hitsFrom(diags, IO)).toEqual(CONSUMERS);
      expect(hitsFrom(diags, ADAPTER_IO)).toEqual({});
      expect(hitsFrom(diags, BOUNDARY)).toEqual({});
      const reexport = messageOf(diags, REEXPORT, "libs/neon/src/index.ts");
      expect(reexport).toContain(
        'libs/neon/src/index.ts re-exports `*` from the database module "drizzle-orm", so consumers of @libs/neon (platform) reach the database without importing it.',
      );
      expect(reexport).toContain("(run `starship explain starship/no-db-reexport`)");
      expect(messageOf(diags, IO, "domain/orders/src/orders.ts")).toContain(
        'domain/orders/src/orders.ts reaches the database ("@libs/neon")',
      );
    }),
  );

  test(
    "a waiver on the re-export leaves the finding on each consumer outside src/repo/",
    linted(
      neonRepo(SMUGGLED, {
        lintOverrides: [{ files: ["libs/neon/**"], rules: { "starship/no-db-reexport": "off" } }],
      }),
      (diags) => {
        expect(hitsFrom(diags, REEXPORT)).toEqual({});
        expect(hitsFrom(diags, IO)).toEqual(CONSUMERS);
      },
    ),
  );

  test(
    "reports star, namespace, named, aliased, default, and import-then-export forms of every database module, and passes types, clients, tests, and tooling",
    linted(
      neonRepo({
        "libs/neon/src/star.ts": lines('export * from "kysely";'),
        "libs/neon/src/namespace.ts": lines('export * as orm from "drizzle-orm";'),
        "libs/neon/src/named.ts": lines('export { and, eq as equals } from "drizzle-orm";'),
        "libs/neon/src/subpath.ts": lines('export { pgTable } from "drizzle-orm/pg-core";'),
        "libs/neon/src/effect.ts": lines('export { SqlClient } from "effect/unstable/sql";'),
        "libs/neon/src/platform.ts": lines('export { SqlClient } from "@effect/sql";'),
        "libs/neon/src/sqlite.ts": lines('export { Database } from "bun:sqlite";'),
        "libs/neon/src/bun.ts": lines('export { SQL } from "bun";'),
        "libs/neon/src/local.ts": lines(
          'import { eq, sql } from "drizzle-orm";',
          'import { Kysely } from "kysely";',
          "export { eq, Kysely, sql as raw };",
        ),
        "libs/neon/src/alias.ts": lines(
          'import * as orm from "drizzle-orm";',
          "const all = orm;",
          "export const equals = all.eq;",
        ),
        "libs/neon/src/default.ts": lines(
          'import { sql } from "drizzle-orm";',
          "export default sql;",
        ),
        "libs/neon/src/types.ts": lines(
          'import type { Table } from "drizzle-orm";',
          'import { type Column, SQL } from "drizzle-orm";',
          'export type * from "kysely";',
          'export type { AnyColumn } from "drizzle-orm";',
          'export { type Name } from "drizzle-orm";',
          "export type { SQL };",
          "export { type Column, type Table };",
        ),
        "libs/neon/src/client.ts": lines(
          'import { drizzle } from "drizzle-orm/postgres-js";',
          'import { build } from "bun";',
          'export { serve } from "bun";',
          "export const client = drizzle({});",
          "export const bundle = build;",
        ),
        "libs/neon/src/client.contract.test.ts": lines('export { eq } from "drizzle-orm";'),
        "libs/neon/src/memory.testkit.ts": lines('export { PGlite } from "@electric-sql/pglite";'),
        "domain/orders/src/repo/filters.ts": lines('export { eq } from "drizzle-orm";'),
        "apps/api/src/filters.ts": lines('export { eq } from "drizzle-orm";'),
        "tools/seed/src/index.ts": lines('export * from "drizzle-orm";'),
      }),
      (diags) => {
        expect(hitsFrom(diags, REEXPORT)).toEqual({
          "libs/neon/src/star.ts": 1,
          "libs/neon/src/namespace.ts": 1,
          "libs/neon/src/named.ts": 1,
          "libs/neon/src/subpath.ts": 1,
          "libs/neon/src/effect.ts": 1,
          "libs/neon/src/platform.ts": 1,
          "libs/neon/src/sqlite.ts": 1,
          "libs/neon/src/bun.ts": 1,
          "libs/neon/src/local.ts": 2,
          "libs/neon/src/alias.ts": 1,
          "libs/neon/src/default.ts": 1,
          "domain/orders/src/repo/filters.ts": 1,
          "apps/api/src/filters.ts": 1,
        });
        expect(messageOf(diags, REEXPORT, "libs/neon/src/named.ts")).toContain(
          're-exports `and`, `equals` from the database module "drizzle-orm"',
        );
      },
    ),
  );

  test(
    "a shared package that re-exports an ORM counts as I/O for no-pure-modules-in-shell, as the ORM itself does",
    linted(
      neonRepo({
        "libs/model/package.json": pkg("@libs/model", NEON),
        "libs/model/src/index.ts": lines('export { eq } from "drizzle-orm";'),
        "apps/api/src/filter.ts": lines(
          'import { eq } from "@libs/model";',
          "export const same = (id: string) => eq(id, id);",
        ),
        "apps/api/src/total.ts": lines("export const total = (a: number) => a + 1;"),
      }),
      (diags) => {
        expect(hitsFrom(diags, PURE_MODULE)).toEqual({ "apps/api/src/total.ts": 1 });
      },
    ),
  );
});

const reexporters = (
  files: Readonly<Record<string, string>>,
  ormPackages: ReadonlyArray<string> = [],
): ReadonlyArray<string> => {
  const root = scratchProject({ "package.json": ROOT("libs/*"), ...files });
  return databaseReexporters(root, discoverLintWorkspaces(root), ormPackages);
};

describe("databaseReexporters", () => {
  test("follows relative barrels, subpath imports, tsconfig paths aliases, wildcard exports, main, the src/index default, and build output back to its source", () => {
    const orm = lines('export { eq } from "drizzle-orm";');
    expect(
      reexporters({
        "libs/barrel/package.json": pkg("@libs/barrel", NEON),
        "libs/barrel/src/index.ts": lines('export * from "./sql";'),
        "libs/barrel/src/sql/index.ts": lines(
          'import { eq } from "./operators.js";',
          "export { eq };",
        ),
        "libs/barrel/src/sql/operators.ts": orm,
        "libs/hash/package.json": pkg("@libs/hash", {
          ...NEON,
          imports: { "#sql": "./src/sql.ts" },
        }),
        "libs/hash/src/index.ts": lines('export * from "#sql";'),
        "libs/hash/src/sql.ts": orm,
        "libs/alias/package.json": pkg("@libs/alias", NEON),
        "libs/alias/tsconfig.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            compilerOptions: { paths: { "@/*": ["./src/*"] } },
          }),
        ),
        "libs/alias/src/index.ts": lines('export * from "@/sql";'),
        "libs/alias/src/sql.ts": orm,
        "libs/wild/package.json": pkg("@libs/wild", {
          ...DRIZZLE,
          exports: { "./*": "./src/*.ts" },
        }),
        "libs/wild/src/deep/sql.ts": orm,
        "libs/main/package.json": pkg("@libs/main", { ...DRIZZLE, main: "./lib/entry.ts" }),
        "libs/main/lib/entry.ts": orm,
        "libs/bare/package.json": pkg("@libs/bare", DRIZZLE),
        "libs/bare/src/index.ts": orm,
        "libs/built/package.json": pkg("@libs/built", {
          peerDependencies: { kysely: "0.28.0" },
          exports: { ".": { types: "./dist/index.d.ts", import: "./dist/index.js" } },
        }),
        "libs/built/src/index.ts": lines('export { sql } from "kysely";'),
      }),
    ).toEqual([
      "@libs/alias",
      "@libs/bare",
      "@libs/barrel",
      "@libs/built",
      "@libs/hash",
      "@libs/main",
      "@libs/wild",
    ]);
  });

  test("leaves out packages that expose only clients, types, and testkits, or keep the re-export internal", () => {
    expect(
      reexporters({
        "libs/client/package.json": pkg("@libs/client", {
          ...DRIZZLE,
          exports: { ".": "./src/index.ts", "./testing": "./src/memory.testkit.ts" },
        }),
        "libs/client/src/index.ts": lines(
          'export { client } from "./client.ts";',
          'export type * from "drizzle-orm";',
          'export type { SQL } from "./sql.ts";',
        ),
        "libs/client/src/client.ts": lines(
          'import { eq } from "./sql.ts";',
          'export * from "./sql.ts";',
          "export const client = { find: (id: string) => eq(id, id) };",
        ),
        "libs/client/src/sql.ts": lines('export * from "drizzle-orm";'),
        "libs/client/src/memory.testkit.ts": lines('export * from "drizzle-orm";'),
      }),
    ).toEqual([]);
  });

  test("follows a value through other workspace packages by name, so a package that passes on only the client stays clean", () => {
    const files = {
      "libs/neon/package.json": pkg("@libs/neon", NEON),
      "libs/neon/src/index.ts": lines(
        'export * from "drizzle-orm";',
        'export * from "./client.ts";',
      ),
      "libs/neon/src/client.ts": lines("export const client = 1;"),
      "libs/all/package.json": pkg("@libs/all", {
        ...ENTRY,
        dependencies: { "@libs/neon": "workspace:*" },
      }),
      "libs/all/src/index.ts": lines('export * from "@libs/neon";'),
      "libs/again/package.json": pkg("@libs/again", {
        ...ENTRY,
        dependencies: { "@libs/all": "workspace:*" },
      }),
      "libs/again/src/index.ts": lines('export { eq } from "@libs/all";'),
      "libs/only/package.json": pkg("@libs/only", {
        ...ENTRY,
        dependencies: { "@libs/neon": "workspace:*" },
      }),
      "libs/only/src/index.ts": lines('export { client } from "@libs/neon";'),
    };
    expect(reexporters(files)).toEqual(["@libs/again", "@libs/all", "@libs/neon"]);
  });

  test("ends on circular barrels, and still finds the re-export behind them", () => {
    expect(
      reexporters({
        "libs/loop/package.json": pkg("@libs/loop", NEON),
        "libs/loop/src/index.ts": lines('export * from "./other.ts";'),
        "libs/loop/src/other.ts": lines('export * from "./index.ts";', 'export * from "kysely";'),
        "libs/still/package.json": pkg("@libs/still", NEON),
        "libs/still/src/index.ts": lines('export * from "./other.ts";'),
        "libs/still/src/other.ts": lines('export * from "./index.ts";'),
      }),
    ).toEqual(["@libs/loop"]);
  });

  test("scans every package when the root manifest holds the ORM, effect dependents for effect/unstable/sql, and banOrmInShells packages", () => {
    expect(
      reexporters({
        "package.json": pkg("root", { workspaces: ["libs/*"], ...DRIZZLE }),
        "libs/hoisted/package.json": pkg("@libs/hoisted"),
        "libs/hoisted/src/index.ts": lines('export { eq } from "drizzle-orm";'),
      }),
    ).toEqual(["@libs/hoisted"]);
    expect(
      reexporters(
        {
          "libs/sql/package.json": pkg("@libs/sql", { dependencies: { effect: "4.0.0" } }),
          "libs/sql/src/index.ts": lines('export { SqlClient } from "effect/unstable/sql";'),
          "libs/custom/package.json": pkg("@libs/custom", { dependencies: { "my-orm": "1.0.0" } }),
          "libs/custom/src/index.ts": lines('export * from "my-orm";'),
        },
        ["my-orm"],
      ),
    ).toEqual(["@libs/custom", "@libs/sql"]);
  });
});
