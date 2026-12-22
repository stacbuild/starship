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
  for (const [name, content] of Object.entries(files)) {
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  return dir;
}

function textField(entries: ReadonlyArray<readonly [string, unknown]>, field: string): string {
  const value = entries.find(([key]) => key === field)?.[1];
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
  const parsed: unknown = JSON.parse(proc.stdout.toString());
  if (typeof parsed !== "object" || parsed === null) {
    return [];
  }
  const diagnostics: unknown = Object.entries(parsed).find(([key]) => key === "diagnostics")?.[1];
  if (!Array.isArray(diagnostics)) {
    return [];
  }
  const items: ReadonlyArray<unknown> = diagnostics;
  return items.flatMap((item) => {
    if (typeof item !== "object" || item === null) {
      return [];
    }
    const entries = Object.entries(item);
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
  return [
    `import { Starship } from ${JSON.stringify(CORE_MODULE)};`,
    `import { toOxlintConfig } from ${JSON.stringify(CONFIG_MODULE)};`,
    `export default toOxlintConfig(Starship.define(${JSON.stringify(config)}), {`,
    "  root: import.meta.dir,",
    `  jsPlugins: [${JSON.stringify(createEffectJsPlugin())}],`,
    `  extraRules: ${JSON.stringify(extraRules)},`,
    "});",
    "",
  ].join("\n");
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
  "package.json": JSON.stringify({
    name: "root",
    private: true,
    workspaces: ["packages/*", "apps/*"],
  }),
  "packages/stripe/package.json": JSON.stringify({ name: "@example/stripe" }),
  "packages/stripe/client.ts": [
    'import { FetchHttpClient, HttpClient } from "effect/http";',
    'import type { FetchHttpClient as Fetch } from "effect/http";',
    'import * as Http from "effect/http";',
    'import * as NodeHttpClient from "@effect/platform-node/NodeHttpClient";',
    'export { BunHttpClient } from "@effect/platform-bun";',
    "export const layers = [FetchHttpClient, Http.FetchHttpClient, NodeHttpClient, HttpClient];",
    "export type F = Fetch;",
    "",
  ].join("\n"),
  "apps/api/package.json": JSON.stringify({ name: "@example/api" }),
  "apps/api/main.ts": [
    ...RUNTIME_DECLARATIONS,
    "export const handler = HttpRouter.toWebHandler(app);",
    "export const ran = Effect.runPromise(app);",
    "",
  ].join("\n"),
  "apps/api/main.test.ts": [
    ...RUNTIME_DECLARATIONS,
    "export const ran = Effect.runPromise(app);",
    "",
  ].join("\n"),
  "packages/host/package.json": JSON.stringify({ name: "@example/host" }),
  "packages/host/handler.ts": [
    ...RUNTIME_DECLARATIONS,
    "export const runtime = ManagedRuntime.make(app);",
    "export const handler = HttpRouter.toWebHandler(app);",
    "",
  ].join("\n"),
};

const TSCONFIG = JSON.stringify({
  compilerOptions: { target: "es2024", lib: ["es2024", "dom"], module: "preserve", strict: true },
});

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("starship lint with @stacbuild/starship/effect", () => {
  test("no-effect-run spares apps, tests, and the effect pack's hosts, and no-vendor-transport follows banVendorTransport", () => {
    const strict = lintJson(
      scratchProject({
        ...HOSTED_PROJECT,
        "tsconfig.json": TSCONFIG,
        "oxlint.config.ts": hostedConfig([], true),
      }),
    );
    const runs = strict.filter((diag) => diag.code === "starship-effect(no-effect-run)");
    expect(runs.map((diag) => diag.filename)).toEqual([
      "packages/host/handler.ts",
      "packages/host/handler.ts",
    ]);
    expect(runs[0]?.message).toContain("@example/host (platform) must not call");
    const transports = strict.filter(
      (diag) => diag.code === "starship-effect(no-vendor-transport)",
    );
    expect(transports.map((diag) => diag.filename)).toEqual(
      Array.from({ length: 4 }, () => "packages/stripe/client.ts"),
    );

    const hosted = lintJson(
      scratchProject({
        ...HOSTED_PROJECT,
        "tsconfig.json": TSCONFIG,
        "oxlint.config.ts": hostedConfig(["@example/host"], false),
      }),
    );
    expect(
      hosted.filter(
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
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
      "packages/orders/package.json": JSON.stringify({ name: "@example/orders" }),
      "packages/orders/bad.ts": [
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
      ].join("\n"),
    });

    const codes = new Set(
      lintJson(dir)
        .filter((diag) => diag.filename === "packages/orders/bad.ts")
        .map((diag) => diag.code),
    );
    expect(codes.has("starship-effect(no-manual-effect-error-tag)")).toBe(true);
    expect(codes.has("starship-effect(no-manual-tag-comparison)")).toBe(true);
    expect(codes.has("starship-effect(no-manual-tagged-construction)")).toBe(true);
    expect(codes.has("starship-effect(no-service-constructor-imports)")).toBe(true);
    expect(codes.has("starship-effect(prefer-effect-match)")).toBe(true);
    expect(codes.has("starship-effect(no-effect-run)")).toBe(true);
    expect(codes.has("starship-effect(no-ambient-time-or-random)")).toBe(true);
  });

  test("refuses every Effect.run*With executor in a domain package", () => {
    const dir = scratchProject({
      "oxlint.config.ts": DOMAIN_CONFIG,
      "tsconfig.json": TSCONFIG,
      "sunsets.yaml": "[]\n",
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
      "packages/orders/package.json": JSON.stringify({ name: "@example/orders" }),
      "packages/orders/run.ts": [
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
      ].join("\n"),
    });

    const diags = lintJson(dir);
    expect(
      diags.filter(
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
      "package.json": JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }),
      "packages/orders/package.json": JSON.stringify({ name: "@example/orders" }),
      "packages/orders/services.ts": [
        ...declarations,
        'export class Concrete extends Context.Service<Concrete, { readonly a: number }>()("Concrete") {',
        "  static readonly layer = Layer.effect(Concrete, make);",
        "}",
        'export class Port extends Context.Service<Port, { readonly a: number }>()("Port") {}',
        'export class Inferred extends Context.Service<Inferred>()("Inferred", { make }) {',
        "  static readonly layer = Layer.effect(this, make);",
        "}",
        "",
      ].join("\n"),
      "packages/orders/api.ts": [
        ...declarations,
        'export const orders = HttpApiGroup.make("orders");',
        'export const refunds = HttpApiGroup.make("refunds");',
        'export const handlers = HttpApiBuilder.group(orders, "orders");',
        "",
      ].join("\n"),
    };
    const codes = [
      "starship-effect(prefer-inferred-service)",
      "starship-effect(one-http-api-group)",
    ];
    const on = lintJson(scratchProject({ ...files, "oxlint.config.ts": DOMAIN_CONFIG_SOURCE() }));
    const services = on.filter((diag) => diag.code === codes[0]);
    expect(services.map((diag) => diag.filename)).toEqual(["packages/orders/services.ts"]);
    expect(services[0]?.message).toContain("`Concrete` spells out its service shape");
    const groups = on.filter((diag) => diag.code === codes[1]);
    expect(groups.map((diag) => diag.filename)).toEqual(["packages/orders/api.ts"]);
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
    expect(off.filter((diag) => codes.includes(diag.code))).toEqual([]);
  });
});
