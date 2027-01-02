import { Array, Option, Record, Result, Schema } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { StarshipConfigInput } from "../core/index.ts";
import { createEffectJsPlugin } from "../effect/index.ts";
import { LINT_FLAGS } from "../lint/index.ts";

const CONFIG_MODULE = join(import.meta.dir, "../lint/config.ts");
const CORE_MODULE = join(import.meta.dir, "../core/index.ts");
const dirs: Array<string> = [];

type Diagnostic = {
  readonly code: string;
  readonly filename: string;
  readonly message: string;
};

function scratchProject(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-cli-lint-"));
  dirs.push(dir);
  for (const [name, content] of Record.toEntries(files)) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
}

function textField(entries: ReadonlyArray<readonly [string, unknown]>, field: string): string {
  const value = Option.getOrUndefined(Array.findFirst(entries, ([key]) => key === field))?.[1];
  return typeof value === "string" ? value : "";
}

function lintJson(dir: string): Array<Diagnostic> {
  const proc = Bun.spawnSync(
    [process.execPath, "lint", ...LINT_FLAGS, "--format=json", "--all", "."],
    {
      cwd: dir,
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const parsed: unknown = Result.getOrThrow(
    Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(proc.stdout.toString()),
  );
  if (typeof parsed !== "object" || parsed === null) {
    return [];
  }
  const diagnostics: unknown = Option.getOrUndefined(
    Array.findFirst(Record.toEntries(parsed), ([key]) => key === "diagnostics"),
  )?.[1];
  if (!Array.isArray(diagnostics)) {
    return [];
  }
  const items: ReadonlyArray<unknown> = diagnostics;
  return Array.flatMap(items, (item) => {
    if (typeof item !== "object" || item === null) {
      return [];
    }
    const entries = Record.toEntries(item);
    return [
      {
        code: textField(entries, "code"),
        filename: textField(entries, "filename"),
        message: textField(entries, "message"),
      },
    ];
  });
}

function oxlintConfig(
  config: StarshipConfigInput,
  extraRules: Readonly<Record<string, string>> = {},
): string {
  return Array.join(
    [
      `import { Starship } from ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(CORE_MODULE))};`,
      `import { toOxlintConfig } from ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(CONFIG_MODULE))};`,
      `export default toOxlintConfig(Starship.define(${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(config))}), {`,
      "  root: import.meta.dir,",
      `  jsPlugins: [${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(createEffectJsPlugin()))}],`,
      `  extraRules: ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(extraRules))},`,
      "});",
      "",
    ],
    "\n",
  );
}

const HOSTED_PACKAGES = {
  "@example/stripe": { kind: "vendor" },
  "@example/api": { kind: "service" },
  "@example/host": { kind: "platform" },
} as const;

const hostedConfig = (hosts: ReadonlyArray<string>, banVendorTransport: boolean): string =>
  oxlintConfig({
    workspaces: { packages: HOSTED_PACKAGES },
    packs: [{ pack: "core" }, { pack: "effect", hosts: [...hosts], banVendorTransport }],
  });

const DOMAIN_CONFIG_SOURCE = (extraRules: Readonly<Record<string, string>> = {}): string =>
  oxlintConfig(
    {
      workspaces: { packages: { "@example/orders": { kind: "domain" } } },
      packs: [{ pack: "core" }, { pack: "effect" }],
    },
    extraRules,
  );

const DOMAIN_CONFIG = DOMAIN_CONFIG_SOURCE();

const RUNTIME_DECLARATIONS = [
  "declare const Effect: { runPromise(x: unknown): Promise<unknown> };",
  "declare const ManagedRuntime: { make(x: unknown): unknown };",
  "declare const HttpRouter: { toWebHandler(x: unknown): unknown };",
  "declare const app: unknown;",
];

const HOSTED_PROJECT = {
  "sunsets.yaml": "[]\n",
  "package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      name: "root",
      private: true,
      workspaces: ["packages/*", "apps/*"],
    }),
  ),
  "packages/stripe/package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@example/stripe" }),
  ),
  "packages/stripe/client.ts": Array.join(
    [
      'import { FetchHttpClient, HttpClient } from "effect/http";',
      'import type { FetchHttpClient as Fetch } from "effect/http";',
      'import * as Http from "effect/http";',
      'import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";',
      'export { BunHttpClient } from "@effect/platform-bun";',
      "export const layers = [FetchHttpClient, Http.FetchHttpClient, NodeHttpClient, HttpClient];",
      "export type F = Fetch;",
      "",
    ],
    "\n",
  ),
  "apps/api/package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@example/api" }),
  ),
  "apps/api/main.ts": Array.join(
    [
      ...RUNTIME_DECLARATIONS,
      "export const handler = HttpRouter.toWebHandler(app);",
      "export const ran = Effect.runPromise(app);",
      "",
    ],
    "\n",
  ),
  "apps/api/main.test.ts": Array.join(
    [...RUNTIME_DECLARATIONS, "export const ran = Effect.runPromise(app);", ""],
    "\n",
  ),
  "packages/host/package.json": Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({ name: "@example/host" }),
  ),
  "packages/host/handler.ts": Array.join(
    [
      ...RUNTIME_DECLARATIONS,
      "export const runtime = ManagedRuntime.make(app);",
      "export const handler = HttpRouter.toWebHandler(app);",
      "",
    ],
    "\n",
  ),
};

const TSCONFIG = Result.getOrThrow(
  Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
    compilerOptions: { target: "es2024", lib: ["es2024", "dom"], module: "preserve", strict: true },
  }),
);

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const manifest = (fields: Readonly<Record<string, unknown>>): string =>
  Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(fields));

const repositoryLayer = (name: string): string =>
  `import { Pool } from "pg";\nexport const ${name} = Pool;\n`;

describe("starship lint with @stacbuild/starship/effect", () => {
  test("no-effect-run spares apps, tests, and the effect pack's hosts, and no-vendor-transport follows banVendorTransport", () => {
    const strict = lintJson(
      scratchProject({
        ...HOSTED_PROJECT,
        "tsconfig.json": TSCONFIG,
        "oxlint.config.ts": hostedConfig([], true),
      }),
    );
    const runs = Array.filter(strict, (diag) => diag.code === "starship-effect(no-effect-run)");
    expect(Array.map(runs, (diag) => diag.filename)).toEqual([
      "packages/host/handler.ts",
      "packages/host/handler.ts",
    ]);
    expect(runs[0]?.message).toContain("@example/host (platform) must not call");
    const transports = Array.filter(
      strict,
      (diag) => diag.code === "starship-effect(no-vendor-transport)",
    );
    expect(Array.map(transports, (diag) => diag.filename)).toEqual(
      globalThis.Array.from({ length: 4 }, () => "packages/stripe/client.ts"),
    );

    const hosted = lintJson(
      scratchProject({
        ...HOSTED_PROJECT,
        "tsconfig.json": TSCONFIG,
        "oxlint.config.ts": hostedConfig(["@example/host"], false),
      }),
    );
    expect(
      Array.filter(
        hosted,
        (diag) =>
          diag.code === "starship-effect(no-effect-run)" ||
          diag.code === "starship-effect(no-vendor-transport)",
      ),
    ).toEqual([]);
  });

  test("enforces Effect rules including domain-scoped Effect.run* and ambient clock/random bans", () => {
    const dir = scratchProject({
      "oxlint.config.ts": DOMAIN_CONFIG,
      "tsconfig.json": TSCONFIG,
      "sunsets.yaml": "[]\n",
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "root",
          private: true,
          workspaces: ["packages/*"],
        }),
      ),
      "packages/orders/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@example/orders",
        }),
      ),
      "packages/orders/bad.ts": Array.join(
        [
          'import { OrdersLive } from "./orders.live.ts";',
          "declare const Effect: { runPromise(x: unknown): Promise<unknown>; fail(x: unknown): unknown };",
          "declare const Schema: { TaggedError: <T>() => (tag: string, fields: Record<string, unknown>) => new () => T };",
          'export class BadErr extends Schema.TaggedError<BadErr>()("BadErr", { _tag: "BadErr" }) {}',
          'export class PlainErr extends Error { readonly _tag = "PlainErr"; }',
          "export function check(e: { readonly _tag: string }): number {",
          '  if (e._tag === "BadErr") { return 1; }',
          "  switch (e._tag) { default: return 0; }",
          "}",
          'export const fake = Effect.fail({ _tag: "BadErr" });',
          "export const now = Date.now();",
          "export const dt = new Date();",
          "export const rnd = Math.random();",
          "export const ran = Effect.runPromise(OrdersLive);",
          "",
        ],
        "\n",
      ),
    });

    const codes = new Set(
      Array.map(
        Array.filter(lintJson(dir), (diag) => diag.filename === "packages/orders/bad.ts"),
        (diag) => diag.code,
      ),
    );
    expect(codes.has("starship-effect(no-manual-effect-error-tag)")).toBe(true);
    expect(codes.has("starship-effect(no-manual-tag-comparison)")).toBe(true);
    expect(codes.has("starship-effect(no-manual-tagged-construction)")).toBe(true);
    expect(codes.has("starship-effect(no-service-constructor-imports)")).toBe(true);
    expect(codes.has("starship-effect(prefer-effect-match)")).toBe(true);
    expect(codes.has("starship-effect(no-effect-run)")).toBe(true);
    expect(codes.has("starship-effect(no-ambient-time-or-random)")).toBe(true);
  });

  test("with ioWalls, src/live.ts composes repository Layers for src/index.ts, and core code that imports it fails both wiring rules", () => {
    const diagnostics = lintJson(
      scratchProject({
        "oxlint.config.ts": oxlintConfig({
          workspaces: { packages: { "@example/orders": { kind: "domain" } } },
          packs: [{ pack: "core" }, { pack: "ioWalls" }, { pack: "effect" }],
        }),
        "tsconfig.json": TSCONFIG,
        "sunsets.yaml": "[]\n",
        "package.json": manifest({ name: "root", private: true, workspaces: ["packages/*"] }),
        "packages/orders/package.json": manifest({ name: "@example/orders" }),
        "packages/orders/src/repo/orders.ts": repositoryLayer("OrdersRepoLive"),
        "packages/orders/src/repo/refunds.ts": repositoryLayer("RefundsRepoLive"),
        "packages/orders/src/repo/receipts.ts": repositoryLayer("ReceiptsRepoLive"),
        "packages/orders/src/live.ts": Array.join(
          [
            'import { Layer } from "effect";',
            'import { OrdersRepoLive } from "./repo/orders.ts";',
            'import { ReceiptsRepoLive } from "./repo/receipts.ts";',
            'import { RefundsRepoLive } from "./repo/refunds.ts";',
            "export const OrdersLive = Layer.mergeAll(OrdersRepoLive, ReceiptsRepoLive, RefundsRepoLive);",
            "",
          ],
          "\n",
        ),
        "packages/orders/src/index.ts": 'export { OrdersLive } from "./live.ts";\n',
        "packages/orders/src/checkout.ts":
          'import { OrdersLive } from "./live.ts";\nexport const checkout = OrdersLive;\n',
      }),
    );
    const wiring = new Set([
      "starship(adapter-imports)",
      "starship-effect(no-service-constructor-imports)",
      "starship-effect(domain-core-imports)",
      "starship-effect(compose-domain-layers)",
    ]);
    const found = Array.flatMap(diagnostics, ({ code, filename }) =>
      wiring.has(code) ? [`${filename} ${code}`] : [],
    );
    expect(new Set(found)).toEqual(
      new Set([
        "packages/orders/src/checkout.ts starship(adapter-imports)",
        "packages/orders/src/checkout.ts starship-effect(no-service-constructor-imports)",
      ]),
    );
  });

  test("refuses every Effect.run*With executor in a domain package", () => {
    const dir = scratchProject({
      "oxlint.config.ts": DOMAIN_CONFIG,
      "tsconfig.json": TSCONFIG,
      "sunsets.yaml": "[]\n",
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "root",
          private: true,
          workspaces: ["packages/*"],
        }),
      ),
      "packages/orders/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@example/orders",
        }),
      ),
      "packages/orders/run.ts": Array.join(
        [
          "declare const Effect: Record<string, (x: unknown) => (y: unknown) => unknown>;",
          "declare const services: unknown;",
          "declare const program: unknown;",
          "export const a = Effect.runPromiseWith(services)(program);",
          "export const b = Effect.runSyncWith(services)(program);",
          "export const c = Effect.runForkWith(services)(program);",
          "export const d = Effect.runCallbackWith(services)(program);",
          "export const e = Effect.runPromiseExitWith(services)(program);",
          "export const f = Effect.runSyncExitWith(services)(program);",
          'export const g = Effect["runPromise"](program);',
          "",
        ],
        "\n",
      ),
    });

    const diags = lintJson(dir);
    expect(
      Array.filter(
        diags,
        (diag) =>
          diag.filename === "packages/orders/run.ts" &&
          diag.code === "starship-effect(no-effect-run)",
      ),
    ).toHaveLength(7);
  });

  test("prefer-inferred-service and one-http-api-group flag concrete services and extra groups on real source by default, and stay quiet once a host turns them off", () => {
    const declarations = [
      "declare const Context: { Service: <S, T = never>() => (id: string, options?: unknown) => new () => object };",
      "declare const Layer: Record<string, (...args: ReadonlyArray<unknown>) => unknown>;",
      "declare const HttpApiGroup: { make: (name: string) => unknown };",
      "declare const HttpApiBuilder: { group: (api: unknown, name: string) => unknown };",
      "declare const make: unknown;",
    ];
    const files = {
      "sunsets.yaml": "[]\n",
      "tsconfig.json": TSCONFIG,
      "package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "root",
          private: true,
          workspaces: ["packages/*"],
        }),
      ),
      "packages/orders/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@example/orders",
        }),
      ),
      "packages/orders/services.ts": Array.join(
        [
          ...declarations,
          'export class Concrete extends Context.Service<Concrete, { readonly a: number }>()("Concrete") {',
          "  static readonly layer = Layer.effect(Concrete, make);",
          "}",
          'export class Port extends Context.Service<Port, { readonly a: number }>()("Port") {}',
          'export class Inferred extends Context.Service<Inferred>()("Inferred", { make }) {',
          "  static readonly layer = Layer.effect(this, make);",
          "}",
          "",
        ],
        "\n",
      ),
      "packages/orders/api.ts": Array.join(
        [
          ...declarations,
          'export const orders = HttpApiGroup.make("orders");',
          'export const refunds = HttpApiGroup.make("refunds");',
          'export const handlers = HttpApiBuilder.group(orders, "orders");',
          "",
        ],
        "\n",
      ),
    };
    const codes = [
      "starship-effect(prefer-inferred-service)",
      "starship-effect(one-http-api-group)",
    ];
    const on = lintJson(scratchProject({ ...files, "oxlint.config.ts": DOMAIN_CONFIG_SOURCE() }));
    const services = Array.filter(on, (diag) => diag.code === codes[0]);
    expect(Array.map(services, (diag) => diag.filename)).toEqual(["packages/orders/services.ts"]);
    expect(services[0]?.message).toContain("`Concrete` spells out its service shape");
    const groups = Array.filter(on, (diag) => diag.code === codes[1]);
    expect(Array.map(groups, (diag) => diag.filename)).toEqual(["packages/orders/api.ts"]);
    expect(groups[0]?.message).toContain(
      "This file calls `HttpApiGroup.make` 2 times (orders, refunds); keep one group per file.",
    );

    const off = lintJson(
      scratchProject({
        ...files,
        "oxlint.config.ts": DOMAIN_CONFIG_SOURCE({
          "starship-effect/prefer-inferred-service": "off",
          "starship-effect/one-http-api-group": "off",
        }),
      }),
    );
    expect(Array.filter(off, (diag) => codes.includes(diag.code))).toEqual([]);
  });
});
