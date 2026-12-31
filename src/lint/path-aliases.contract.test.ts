import { Array, Record, Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import type { StarshipConfigInput } from "../core/index.ts";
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
import type { LintProject } from "./project.testkit.ts";
import { discoverLintWorkspaces } from "./workspaces.ts";

afterEach(removeProjects);

const linted = lintTogether();

const BASE_TSCONFIG = lines(
  "{",
  "  // every workspace that extends this file shares ~api",
  '  "compilerOptions": {',
  '    "baseUrl": ".",',
  '    "paths": { "~api/*": ["./apps/api/src/*"], },',
  "  },",
  "}",
);

const withPaths = (paths: Readonly<Record<string, ReadonlyArray<string>>>): string =>
  Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      compilerOptions: { paths },
    }),
  );

const reexport = (specifier: string): string => `export * from "${specifier}";\n`;

const wraps = (specifier: string): string =>
  lines(`import { use } from "${specifier}";`, "export const run = () => use;");

type Packs = StarshipConfigInput["packs"];

type Options = { readonly packs?: Packs; readonly quarantinePaths?: ReadonlyArray<string> };

const aliasProject = (
  files: Readonly<Record<string, string>>,
  { packs = [], quarantinePaths = [] }: Options = {},
): LintProject => ({
  config: starshipConfig(
    {
      workspaces: {
        packages: {
          "@example/orders": {
            kind: "domain",
            zones: [
              { name: "core", paths: ["src/core"], allowZones: [] },
              { name: "edge", paths: ["src/edge"] },
            ],
          },
          "@example/billing": { kind: "domain" },
          "@example/db": { kind: "platform" },
          "@example/api": { kind: "service" },
        },
      },
      packs: [{ pack: "core" }, ...packs],
    },
    { quarantinePaths },
  ),
  files: {
    "tsconfig.json": TSCONFIG,
    "tsconfig.base.json": BASE_TSCONFIG,
    "package.json": ROOT("packages/*", "apps/*"),
    "packages/orders/package.json": pkg("@example/orders", {
      exports: { "./*": "./src/*.ts" },
      imports: { "#src/*": "./src/*.ts" },
    }),
    "packages/orders/tsconfig.json": withPaths({
      "@/*": ["./src/*"],
      "@/made/*": ["./missing/*", "./generated/*"],
      "exact-kit": ["./src/world.testkit.ts"],
      "@example/billing": ["./node_modules/@example/billing/world.testkit.ts"],
      "vendored/*": ["./node_modules/vendored/*"],
    }),
    "packages/billing/package.json": pkg("@example/billing", {
      exports: { ".": "./src/index.ts" },
    }),
    "packages/billing/src/index.ts": "export const billing = 1;\n",
    "packages/db/package.json": pkg("@example/db", { exports: { ".": "./src/index.ts" } }),
    "packages/db/src/index.ts": "export const db = 1;\n",
    "apps/api/package.json": pkg("@example/api"),
    "apps/api/tsconfig.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        extends: "../../tsconfig.base",
      }),
    ),
    ...files,
  },
});

const pathsIn = (
  files: Readonly<Record<string, string>>,
): Readonly<Record<string, ReturnType<typeof discoverLintWorkspaces>[number]["paths"]>> =>
  Record.fromEntries(
    Array.map(discoverLintWorkspaces(scratchProject(files)), ({ name, paths }) => [name, paths]),
  );

describe("tsconfig paths of a workspace", () => {
  test("come from the last config in the extends chain that sets them, relative to baseUrl or to the file that declares them", () => {
    expect(
      pathsIn({
        "package.json": ROOT("libs/*"),
        "base/tsconfig.json": withPaths({ "@base/*": ["../shared/*"] }),
        "base/root.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            compilerOptions: { baseUrl: ".." },
          }),
        ),
        "node_modules/@example/presets/package.json": pkg("@example/presets"),
        "node_modules/@example/presets/app.json": withPaths({ "@/*": ["${configDir}/src/*"] }),
        "libs/own/package.json": pkg("own"),
        "libs/own/tsconfig.json": `{ /* own */ "compilerOptions": { "paths": { "@/*": ["./src/*",], }, }, }`,
        "libs/inherited/package.json": pkg("inherited"),
        "libs/inherited/tsconfig.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            extends: "../../base/tsconfig",
          }),
        ),
        "libs/based/package.json": pkg("based"),
        "libs/based/tsconfig.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            extends: ["../../base/tsconfig.json", "../../base/root.json"],
          }),
        ),
        "libs/override/package.json": pkg("override"),
        "libs/override/tsconfig.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            extends: "../../base/tsconfig.json",
            compilerOptions: { baseUrl: "./src", paths: { "~/*": ["*"] } },
          }),
        ),
        "libs/preset/package.json": pkg("preset"),
        "libs/preset/tsconfig.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            extends: "@example/presets/app",
          }),
        ),
      }),
    ).toEqual({
      own: { base: "libs/own", mappings: { "@/*": ["./src/*"] } },
      inherited: { base: "base", mappings: { "@base/*": ["../shared/*"] } },
      based: { base: ".", mappings: { "@base/*": ["../shared/*"] } },
      override: { base: "libs/override/src", mappings: { "~/*": ["*"] } },
      preset: {
        base: "node_modules/@example/presets",
        mappings: { "@/*": ["../../../libs/preset/src/*"] },
      },
    });
  });

  test("are absent without a tsconfig.json, without paths, and in an unreadable file, and an extends cycle or a missing parent ends the chain", () => {
    const root = scratchProject({
      "package.json": ROOT("libs/*"),
      "libs/bare/package.json": pkg("bare"),
      "libs/broken/package.json": pkg("broken"),
      "libs/broken/tsconfig.json": "{ nope",
      "libs/cycle/package.json": pkg("cycle"),
      "libs/cycle/tsconfig.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          extends: ["./tsconfig.json", "./gone.json", "not-installed/tsconfig.json"],
          compilerOptions: { paths: { "@/*": ["./*"] } },
        }),
      ),
      "libs/none/package.json": pkg("none"),
      "libs/none/tsconfig.json": TSCONFIG,
      "libs/reset/package.json": pkg("reset"),
      "libs/reset/tsconfig.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          extends: "../cycle/tsconfig.json",
          compilerOptions: { paths: {} },
        }),
      ),
    });
    const discovered = discoverLintWorkspaces(root);
    expect(Array.filter(discovered, (workspace) => workspace.paths !== undefined)).toEqual([
      {
        name: "cycle",
        dir: "libs/cycle",
        exports: {},
        paths: { base: "libs/cycle", mappings: { "@/*": ["./*"] } },
      },
    ]);
  });

  test("of a single-package repository start at its root", () => {
    expect(
      pathsIn({ "package.json": pkg("solo"), "tsconfig.json": withPaths({ "@/*": ["./src/*"] }) }),
    ).toEqual({ solo: { base: ".", mappings: { "@/*": ["./src/*"] } } });
  });
});

describe("imports through a tsconfig paths alias or a # subpath import", () => {
  test(
    "no-test-imports finds a testkit with and without its extension, through inherited paths, an exact key, the longest prefix, a second target, and a query",
    linted(
      aliasProject({
        "packages/orders/src/world.testkit.ts": "export const world = 1;\n",
        "packages/orders/generated/seed.testkit.ts": "export const seed = 1;\n",
        "packages/orders/src/clean.ts": "export const clean = 1;\n",
        "packages/orders/src/bare.ts": reexport("@/world.testkit"),
        "packages/orders/src/extension.ts": reexport("@/world.testkit.ts"),
        "packages/orders/src/compiled.ts": reexport("@/world.testkit.js"),
        "packages/orders/src/query.ts": reexport("@/world.testkit?raw"),
        "packages/orders/src/relative-query.ts": reexport("./world.testkit?raw"),
        "packages/orders/src/exact.ts": reexport("exact-kit"),
        "packages/orders/src/longest.ts": reexport("@/made/seed.testkit"),
        "packages/orders/src/hash.ts": reexport("#src/world.testkit"),
        "packages/orders/src/lazy.ts": 'export const load = () => import("@/world.testkit");\n',
        "packages/orders/src/fine.ts": reexport("@/clean"),
        "packages/orders/src/uses.contract.test.ts": reexport("@/world.testkit"),
        "apps/api/src/seed.testkit.ts": "export const seed = 1;\n",
        "apps/api/src/inherited.ts": reexport("~api/seed.testkit"),
      }),
      (diags) => {
        const code = "starship(no-test-imports)";
        expect(hitsFrom(diags, code)).toEqual({
          "packages/orders/src/bare.ts": 1,
          "packages/orders/src/extension.ts": 1,
          "packages/orders/src/compiled.ts": 1,
          "packages/orders/src/query.ts": 1,
          "packages/orders/src/relative-query.ts": 1,
          "packages/orders/src/exact.ts": 1,
          "packages/orders/src/longest.ts": 1,
          "packages/orders/src/hash.ts": 1,
          "packages/orders/src/lazy.ts": 1,
          "apps/api/src/inherited.ts": 1,
        });
        expect(messageOf(diags, code, "packages/orders/src/bare.ts")).toContain(
          'must not import the test support module "@/world.testkit" (it resolves to packages/orders/src/world.testkit.ts).',
        );
        expect(messageOf(diags, code, "packages/orders/src/longest.ts")).toContain(
          "(it resolves to packages/orders/generated/seed.testkit.ts)",
        );
        expect(messageOf(diags, code, "packages/orders/src/hash.ts")).toContain(
          "(it resolves to packages/orders/src/world.testkit.ts)",
        );
      },
    ),
  );

  test(
    "an alias of another workspace, a pattern that matches nothing, a missing file, and a node_modules target give no finding, and the package's exports still apply",
    linted(
      aliasProject(
        {
          "packages/orders/src/world.testkit.ts": "export const world = 1;\n",
          "packages/orders/node_modules/vendored/kit.testkit.ts": "export const kit = 1;\n",
          "packages/orders/node_modules/@example/billing/world.testkit.ts":
            "export const kit = 1;\n",
          "packages/orders/src/vendored.ts": reexport("vendored/kit.testkit"),
          "packages/orders/src/missing.ts": reexport("@/gone"),
          "packages/orders/src/unmatched.ts": reexport("@@/world.testkit"),
          "packages/orders/src/exports.ts": reexport("@example/billing"),
          "packages/billing/src/unshared.ts": reexport("@/world.testkit"),
        },
        { packs: [{ pack: "ioWalls" }], quarantinePaths: ["packages/orders/node_modules"] },
      ),
      (diags) => {
        expect(hitsFrom(diags, "starship(no-test-imports)")).toEqual({});
        expect(hitsFrom(diags, "starship(no-quarantined-imports)")).toEqual({});
        expect(hitsFrom(diags, "starship(import-zone)")).toEqual({});
        expect(hitsFrom(diags, "starship(boundary-imports)")).toEqual({
          "packages/orders/src/exports.ts": 1,
        });
        expect(
          messageOf(diags, "starship(boundary-imports)", "packages/orders/src/exports.ts"),
        ).not.toContain("tsconfig paths alias");
      },
    ),
  );

  test(
    "contract-boundary finds the boundary of a testkit behind an alias, a # import, inherited paths, and the exports of another workspace",
    linted(
      aliasProject({
        "packages/orders/src/world.testkit.ts": 'export { Pool } from "pg";\n',
        "packages/orders/src/pure.testkit.ts": "export const pure = 1;\n",
        "packages/orders/src/alias.contract.test.ts": reexport("@/world.testkit"),
        "packages/orders/src/extension.contract.test.ts": reexport("@/world.testkit.ts"),
        "packages/orders/src/hash.contract.test.ts": reexport("#src/world.testkit"),
        "packages/orders/src/pure.contract.test.ts": reexport("@/pure.testkit"),
        "packages/db/package.json": pkg("@example/db", {
          exports: { "./testing": "./src/pool.testkit.ts" },
        }),
        "packages/db/src/pool.testkit.ts": 'export { Pool } from "pg";\n',
        "packages/orders/src/exported.contract.test.ts": reexport("@example/db/testing"),
        "packages/orders/src/typed.contract.test.ts":
          'export type { Pool } from "@/world.testkit";\n',
        "apps/api/src/server.testkit.ts": 'export const get = () => fetch("http://localhost");\n',
        "apps/api/src/inherited.contract.test.ts": reexport("~api/server.testkit"),
      }),
      (diags) => {
        expect(hitsFrom(diags, "starship(contract-boundary)")).toEqual({
          "packages/orders/src/pure.contract.test.ts": 1,
          "packages/orders/src/typed.contract.test.ts": 1,
        });
      },
    ),
  );

  test(
    "adapter-imports and oracle-purity follow an alias and a # import, also from a module further down the chain",
    linted(
      aliasProject(
        {
          "packages/orders/src/index.ts": reexport("@/repo/orders"),
          "packages/orders/src/repo/orders.ts": 'export { Pool } from "pg";\n',
          "packages/orders/src/repo/index.ts": reexport("@/repo/orders"),
          "packages/orders/src/alias.ts": reexport("@/repo/orders"),
          "packages/orders/src/extension.ts": reexport("@/repo/orders.ts"),
          "packages/orders/src/directory.ts": reexport("@/repo"),
          "packages/orders/src/barrel.ts": reexport("@/index"),
          "packages/orders/src/hash.ts": reexport("#src/repo/orders"),
          "packages/orders/src/typed.ts": 'export type { Pool } from "@/repo/orders";\n',
          "packages/orders/src/world.testkit.ts": reexport("@/repo/orders"),
          "packages/orders/src/pure.ts": "export const pure = 1;\n",
          "packages/orders/src/alias.oracle.test.ts": 'import "@/world.testkit";\n',
          "packages/orders/src/hash.oracle.test.ts": 'import "#src/world.testkit";\n',
          "packages/orders/src/pure.oracle.test.ts": 'import "@/pure";\n',
          "apps/api/src/store.ts": 'export { Pool } from "pg";\n',
          "apps/api/src/inherited.oracle.test.ts": 'import "~api/store";\n',
        },
        { packs: [{ pack: "ioWalls" }, { pack: "oracle" }] },
      ),
      (diags) => {
        expect(hitsFrom(diags, "starship(adapter-imports)")).toEqual({
          "packages/orders/src/alias.ts": 1,
          "packages/orders/src/extension.ts": 1,
          "packages/orders/src/directory.ts": 1,
          "packages/orders/src/barrel.ts": 1,
          "packages/orders/src/hash.ts": 1,
          "packages/orders/src/typed.ts": 1,
        });
        const code = "starship(oracle-purity)";
        expect(hitsFrom(diags, code)).toEqual({
          "packages/orders/src/alias.oracle.test.ts": 1,
          "packages/orders/src/hash.oracle.test.ts": 1,
          "apps/api/src/inherited.oracle.test.ts": 1,
        });
        expect(messageOf(diags, code, "packages/orders/src/alias.oracle.test.ts")).toContain(
          "through packages/orders/src/world.testkit.ts -> packages/orders/src/repo/orders.ts.",
        );
      },
    ),
  );

  test(
    "no-quarantined-imports and import-zone check aliases and # imports, and a package's own name stays free of zones",
    linted(
      aliasProject(
        {
          "packages/orders/src/edge/old.ts": "export const old = 1;\n",
          "packages/orders/src/core/peer.ts": "export const peer = 1;\n",
          "packages/orders/src/core/alias.ts": reexport("@/edge/old"),
          "packages/orders/src/core/extension.ts": reexport("@/edge/old.ts"),
          "packages/orders/src/core/hash.ts": reexport("#src/edge/old"),
          "packages/orders/src/core/named.ts": reexport("@example/orders/edge/old"),
          "packages/orders/src/core/fine.ts": reexport("@/core/peer"),
          "packages/orders/src/edge/fine.ts": reexport("@/core/peer"),
          "apps/api/src/old/shim.ts": "export const shim = 1;\n",
          "apps/api/src/inherited.ts": reexport("~api/old/shim"),
        },
        { quarantinePaths: ["packages/orders/src/edge/old.ts", "apps/api/src/old"] },
      ),
      (diags) => {
        expect(hitsFrom(diags, "starship(import-zone)")).toEqual({
          "packages/orders/src/core/alias.ts": 1,
          "packages/orders/src/core/extension.ts": 1,
          "packages/orders/src/core/hash.ts": 1,
        });
        expect(hitsFrom(diags, "starship(no-quarantined-imports)")).toEqual({
          "packages/orders/src/core/alias.ts": 1,
          "packages/orders/src/core/extension.ts": 1,
          "packages/orders/src/core/hash.ts": 1,
          "packages/orders/src/core/named.ts": 1,
          "apps/api/src/inherited.ts": 1,
        });
      },
    ),
  );

  test(
    "no-pure-modules-in-shell follows an alias to a shell signal, counts the workspace behind one, and still reports a module that reaches only pure code",
    linted(
      aliasProject(
        {
          "apps/api/package.json": pkg("@example/api", { imports: { "#src/*": "./src/*.ts" } }),
          "apps/api/tsconfig.json": withPaths({
            "@/*": ["./src/*"],
            "database/*": ["../../packages/db/src/*"],
            "@billing/*": ["../../packages/billing/src/*"],
          }),
          "apps/api/src/env.ts": 'export { env as use } from "node:process";\n',
          "apps/api/src/sum.ts": "export const use = 1;\n",
          "apps/api/src/alias.ts": wraps("@/env"),
          "apps/api/src/extension.ts": wraps("@/env.ts"),
          "apps/api/src/hash.ts": wraps("#src/env"),
          "apps/api/src/platform.ts": wraps("database/index"),
          "apps/api/src/pure.ts": wraps("@/sum"),
          "apps/api/src/domain.ts": wraps("@billing/index"),
        },
        { packs: [{ pack: "thinShell" }] },
      ),
      (diags) => {
        expect(hitsFrom(diags, "starship(no-pure-modules-in-shell)")).toEqual({
          "apps/api/src/pure.ts": 1,
          "apps/api/src/domain.ts": 1,
        });
      },
    ),
  );

  test(
    "boundary-imports judges the workspace an alias reaches, asks for its package name, and leaves package names, own aliases, and declaration files alone",
    linted(
      aliasProject({
        "packages/orders/tsconfig.json": withPaths({
          "@/*": ["./src/*"],
          "@billing/*": ["../billing/src/*"],
          "@database/*": ["../db/src/*"],
          "@example/db": ["../db/src/index.ts"],
          untyped: ["../db/types/untyped.d.ts"],
        }),
        "packages/db/types/untyped.d.ts": "export declare const untyped: number;\n",
        "packages/orders/src/peer.ts": "export const peer = 1;\n",
        "packages/orders/src/kind.ts": reexport("@billing/index"),
        "packages/orders/src/deep.ts": reexport("@database/index"),
        "packages/orders/src/named.ts": reexport("@example/db"),
        "packages/orders/src/own.ts": reexport("@/peer"),
        "packages/orders/src/untyped.ts": reexport("untyped"),
      }),
      (diags) => {
        const code = "starship(boundary-imports)";
        expect(hitsFrom(diags, code)).toEqual({
          "packages/orders/src/kind.ts": 1,
          "packages/orders/src/deep.ts": 1,
        });
        expect(messageOf(diags, code, "packages/orders/src/kind.ts")).toContain("@example/billing");
        expect(messageOf(diags, code, "packages/orders/src/deep.ts")).toContain(
          'Import @example/db by its package name, not by the tsconfig paths alias "@database/index".',
        );
      },
    ),
  );
});
