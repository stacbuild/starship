import { Array, Record, Result, Schema, String } from "effect";
import { afterAll, describe, expect, test } from "bun:test";
import type { StarshipConfigInput } from "../core/index.ts";
import {
  baseConfig,
  CORE_ONLY,
  hitsFrom,
  lines,
  lintTogether,
  messageOf,
  pkg,
  removeProjects,
  ROOT,
  scratchProject,
  sourceLines,
  starshipConfig,
  TSCONFIG,
} from "./project.testkit.ts";

afterAll(removeProjects);

const linted = lintTogether();

const KIND_DIRS = {
  domain: "packages/orders",
  vendor: "packages/stripe",
  platform: "packages/edge",
  shared: "packages/model",
  tooling: "packages/scripts",
  service: "apps/api",
  ui: "apps/web",
} as const;

const KINDS = ["domain", "vendor", "platform", "shared", "tooling", "service", "ui"] as const;

type Kind = (typeof KINDS)[number];

const PACKAGES: StarshipConfigInput["workspaces"]["packages"] = Record.fromEntries(
  Array.map(KINDS, (kind) => [`@acme/${kind}`, { kind }]),
);

const MANIFESTS = {
  "package.json": ROOT("packages/*", "apps/*"),
  "tsconfig.json": TSCONFIG,
  ...Record.fromEntries(
    Array.map(KINDS, (kind) => [`${KIND_DIRS[kind]}/package.json`, pkg(`@acme/${kind}`)]),
  ),
};

const inKinds = (
  kinds: ReadonlyArray<Kind>,
  file: string,
  text: string,
): Readonly<Record<string, string>> =>
  Record.fromEntries(Array.map(kinds, (kind) => [`${KIND_DIRS[kind]}/${file}`, text]));

const hitsIn = (kinds: ReadonlyArray<Kind>, file: string): Readonly<Record<string, number>> =>
  Record.fromEntries(Array.map(kinds, (kind) => [`${KIND_DIRS[kind]}/${file}`, 1]));

const usesFind = (specifier: string): string =>
  `import { find } from "${specifier}";\nexport const use = () => find;\n`;

const statements = (count: number): string =>
  Array.join(
    globalThis.Array.from({ length: count }, (_, index) => `  use(${index});\n`),
    "",
  );

const inWeb = (files: Readonly<Record<string, string>>): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.map(Record.toEntries(files), ([name, text]) => [`apps/web/src/${name}`, text]),
  );

const thinShell = (options: Readonly<Record<string, number>>): StarshipConfigInput => ({
  workspaces: { packages: PACKAGES },
  packs: [{ pack: "core" }, { pack: "thinShell", ...options }],
});

describe("the built-in framework ban", () => {
  const BANS = "starship(external-imports)";
  const files = {
    ...MANIFESTS,
    ...inKinds(KINDS, "src/view.ts", 'export { useState } from "react";\n'),
    ...inKinds(KINDS, "src/route.ts", 'export { Hono } from "hono/tiny";\n'),
    "packages/orders/src/query.ts": 'export { useQuery } from "@tanstack/react-query";\n',
    "packages/orders/src/job.ts": 'export const load = () => import("inngest");\n',
    "packages/orders/src/server.ts":
      'import type { Request } from "express";\nexport type R = Request;\n',
    "packages/orders/src/plugin.ts": 'export { default } from "@fastify/cors";\n',
    "packages/orders/src/form.ts": 'export { useForm } from "react-hook-form";\n',
    "packages/orders/src/orm.ts": 'export { eq } from "drizzle-orm";\n',
  };

  test(
    "keeps UI and HTTP server frameworks out of domain, vendor, platform, and shared with no externalImports pack, and leaves service, ui, and tooling alone",
    linted({ config: starshipConfig(CORE_ONLY(PACKAGES)), files }, (diags) => {
      const banned = ["domain", "vendor", "platform", "shared"] as const;
      expect(hitsFrom(diags, BANS)).toEqual({
        ...hitsIn(banned, "src/view.ts"),
        ...hitsIn(banned, "src/route.ts"),
        "packages/orders/src/query.ts": 1,
        "packages/orders/src/job.ts": 1,
        "packages/orders/src/server.ts": 1,
        "packages/orders/src/plugin.ts": 1,
      });
      expect(messageOf(diags, BANS, "packages/orders/src/view.ts")).toContain(
        '@acme/domain (domain) must not import "react": domain, vendor, platform, and shared packages stay free of UI and HTTP server frameworks',
      );
    }),
  );

  test(
    "allowFrameworks lets the workspaces a selector picks import the packages it names, and a host ban still holds there",
    linted(
      {
        config: starshipConfig({
          workspaces: { packages: PACKAGES },
          packs: [
            { pack: "core" },
            {
              pack: "externalImports",
              bans: [{ packages: ["koa"], from: "@acme/platform", why: "one server" }],
              allowFrameworks: [
                { packages: ["react"], from: "@acme/shared", why: "shared view types" },
                { packages: ["hono", "koa"], from: { kind: ["platform"] }, why: "edge middleware" },
              ],
            },
          ],
        }),
        files: {
          ...MANIFESTS,
          ...inKinds(["platform", "shared"], "src/view.ts", 'export { useState } from "react";\n'),
          ...inKinds(["platform", "shared"], "src/route.ts", 'export { Hono } from "hono";\n'),
          "packages/edge/src/legacy.ts": 'export { default } from "koa";\n',
        },
      },
      (diags) => {
        expect(hitsFrom(diags, BANS)).toEqual({
          "packages/edge/src/view.ts": 1,
          "packages/model/src/route.ts": 1,
          "packages/edge/src/legacy.ts": 1,
        });
        expect(messageOf(diags, BANS, "packages/edge/src/legacy.ts")).toContain("one server");
      },
    ),
  );
});

describe("a package's own entry behind adapter-imports", () => {
  const WALL = "starship(adapter-imports)";

  test(
    "core and oracle files cannot reach an adapter through src/index.ts by path or package name, not even for types, and adapters, contract tests, and services can",
    linted(
      {
        config: starshipConfig(CORE_ONLY(PACKAGES)),
        files: {
          ...MANIFESTS,
          "packages/orders/package.json": pkg("@acme/domain", {
            exports: { ".": "./src/index.ts" },
          }),
          "packages/orders/src/index.ts":
            'export { find } from "./repo/orders.ts";\nexport { total } from "./total.ts";\n',
          "packages/orders/src/total.ts": "export const total = 1;\n",
          "packages/orders/src/repo/orders.ts": "export const find = 1;\n",
          "packages/orders/src/repo/list.ts": usesFind("../index.ts"),
          "packages/orders/src/relative.ts": usesFind("./index.ts"),
          "packages/orders/src/named.ts": usesFind("@acme/domain"),
          "packages/orders/src/lazy.ts": 'export const load = () => import("./index.ts");\n',
          "packages/orders/src/typed.ts":
            'import type { find } from "./index.ts";\nexport type Find = typeof find;\n',
          "packages/orders/src/direct.ts": usesFind("./total.ts"),
          "packages/orders/src/total.oracle.test.ts": usesFind("./index.ts"),
          "packages/orders/src/orders.contract.test.ts": usesFind("./index.ts"),
          "packages/stripe/src/index.ts": 'export * from "./http/client.ts";\n',
          "packages/stripe/src/http/client.ts": "export const find = 1;\n",
          "packages/stripe/src/charge.ts": usesFind("./index.ts"),
          "apps/api/src/index.ts": 'export * from "./repo/client.ts";\n',
          "apps/api/src/repo/client.ts": "export const find = 1;\n",
          "apps/api/src/run.ts": usesFind("./index.ts"),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, WALL)).toEqual({
          "packages/orders/src/relative.ts": 1,
          "packages/orders/src/named.ts": 1,
          "packages/orders/src/lazy.ts": 1,
          "packages/orders/src/typed.ts": 1,
          "packages/orders/src/total.oracle.test.ts": 1,
          "packages/stripe/src/charge.ts": 1,
        });
        expect(messageOf(diags, WALL, "packages/orders/src/named.ts")).toContain(
          "packages/orders/src/named.ts imports its own package's entry packages/orders/src/index.ts, which reaches the adapter packages/orders/src/repo/orders.ts; in @acme/domain (domain) core and oracle files import the core module that declares the value or type instead.",
        );
      },
    ),
  );

  test(
    "an entry that reaches no adapter stays importable, and one that passes on an adapter's types does not",
    linted(
      {
        config: starshipConfig(CORE_ONLY(PACKAGES)),
        files: {
          ...MANIFESTS,
          "packages/orders/src/index.ts":
            'export type { Row } from "./repo/orders.ts";\nexport { find } from "./find.ts";\n',
          "packages/orders/src/find.ts": "export const find = 1;\n",
          "packages/orders/src/repo/orders.ts": "export type Row = { readonly id: string };\n",
          "packages/orders/src/use.ts": usesFind("./index.ts"),
          "packages/stripe/src/index.ts": 'export { find } from "./find.ts";\n',
          "packages/stripe/src/find.ts": "export const find = 1;\n",
          "packages/stripe/src/use.ts": usesFind("./index.ts"),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, WALL)).toEqual({ "packages/orders/src/use.ts": 1 });
      },
    ),
  );
});

describe("the function line caps of thinShell", () => {
  const CAP = "starship(max-lines-per-function)";
  const fn = (name: string, count: number, result: string): string =>
    `export function ${name}(props: { on: boolean; ids: ReadonlyArray<string> }) {\n${statements(count - 3)}  return ${result};\n}\n`;
  const nested = `export function Page() {\n  const onClick = () => {\n${statements(68)}  };\n  return <button onClick={onClick} />;\n}\n`;
  const inPlace = `export const value = (() => {\n${statements(80)}  return 1;\n})();\n`;
  const web = {
    "plain.tsx": fn("plain", 61, "props.on"),
    "text.ts": fn("text", 61, "props.on"),
    "fits.tsx": fn("Fits", 100, "<p />"),
    "long.tsx": fn("Long", 101, "<p />"),
    "fragment.tsx": fn("Fragment", 90, "<></>"),
    "conditional.tsx": fn("Conditional", 90, "props.on ? <p /> : null"),
    "logical.tsx": fn("Logical", 90, "props.on && <p />"),
    "list.tsx": fn("List", 90, "props.ids.map((id) => <p key={id} />)"),
    "portal.tsx": fn("Portal", 90, "createPortal(<p />, document.body)"),
    "local.tsx": `export function Local() {\n  const body = <p />;\n${statements(80)}  return body;\n}\n`,
    "early.tsx": `export function Early(on: boolean) {\n  if (on) { return <p />; }\n${statements(80)}  return null;\n}\n`,
    "render.tsx": fn("useIds", 90, "props.ids.map((id) => id)"),
    "nested.tsx": nested,
    "in-place.ts": inPlace,
  };

  test(
    "a function that returns JSX may hold 100 lines and any other function 60, whatever the file extension",
    linted(
      { config: starshipConfig(thinShell({})), files: { ...MANIFESTS, ...inWeb(web) } },
      (diags) => {
        expect(hitsFrom(diags, CAP)).toEqual({
          "apps/web/src/plain.tsx": 1,
          "apps/web/src/text.ts": 1,
          "apps/web/src/long.tsx": 1,
          "apps/web/src/render.tsx": 1,
          "apps/web/src/nested.tsx": 1,
        });
        expect(messageOf(diags, CAP, "apps/web/src/long.tsx")).toContain(
          "`Long` has 101 lines of code, over the 100-line cap for a function that returns JSX.",
        );
        expect(messageOf(diags, CAP, "apps/web/src/nested.tsx")).toContain(
          "`onClick` has 70 lines of code, over the 60-line cap for a function that returns no JSX.",
        );
      },
    ),
  );

  test(
    "maxLinesPerJsxFunction moves the JSX cap alone, and an override of the native rule replaces both caps in its files",
    linted(
      {
        config: starshipConfig(thinShell({ maxLinesPerJsxFunction: 80 }), {
          lintOverrides: [
            {
              files: ["apps/web/src/long.tsx"],
              rules: { "max-lines-per-function": ["error", { max: 30 }] },
            },
          ],
        }),
        files: {
          ...MANIFESTS,
          ...inWeb({
            "long.tsx": web["long.tsx"],
            "list.tsx": web["list.tsx"],
            "text.ts": fn("text", 60, "props.on"),
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, CAP)).toEqual({ "apps/web/src/list.tsx": 1 });
        expect(hitsFrom(diags, "eslint(max-lines-per-function)")).toEqual({
          "apps/web/src/long.tsx": 1,
        });
      },
    ),
  );
});

describe("consistent-type-definitions", () => {
  const TYPES = "starship(consistent-type-definitions)";
  const NATIVE = "typescript(consistent-type-definitions)";
  const local = "export interface Order { readonly id: string }\n";

  test(
    "exempts declare global and declare module, which merge interfaces only, and still flags a namespace",
    linted(
      {
        config: baseConfig(),
        files: {
          "tsconfig.json": TSCONFIG,
          "src/order.ts": local,
          "src/global.ts": lines(
            "declare global {",
            "  interface Window { readonly ready: boolean }",
            "  namespace Cloudflare { interface Env { readonly ORIGIN: string } }",
            "}",
            "export {};",
          ),
          "src/router.ts": lines(
            'declare module "@tanstack/react-router" {',
            "  interface Register { readonly router: string }",
            "}",
            "export {};",
          ),
          "src/space.ts":
            "export declare namespace Local { interface Row { readonly id: string } }\n",
        },
      },
      (diags) => {
        expect(hitsFrom(diags, TYPES)).toEqual({ "src/order.ts": 1, "src/space.ts": 1 });
        expect(messageOf(diags, TYPES, "src/order.ts")).toContain(
          "`Order` is an interface; declare it with `type`.",
        );
        expect(hitsFrom(diags, NATIVE)).toEqual({});
      },
    ),
  );

  test(
    'an override that asks the native rule for "interface" hands its files to that rule',
    linted(
      {
        config: baseConfig({
          overrides: [
            {
              files: ["src/legacy.ts"],
              rules: { "typescript/consistent-type-definitions": ["error", "interface"] },
            },
          ],
        }),
        files: {
          "tsconfig.json": TSCONFIG,
          "src/order.ts": local,
          "src/legacy.ts": `${local}export type Refund = { readonly id: string };\n`,
        },
      },
      (diags) => {
        expect(hitsFrom(diags, TYPES)).toEqual({ "src/order.ts": 1 });
        expect(hitsFrom(diags, NATIVE)).toEqual({ "src/legacy.ts": 1 });
      },
    ),
  );
});

describe("consistent-type-definitions --fix", () => {
  test("rewrites an interface to a type that keeps its bases and parameters, and leaves one that TypeScript merges, or that names this, to a person", () => {
    const dir = scratchProject({
      "tsconfig.json": TSCONFIG,
      ".oxlintrc.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(baseConfig()()),
      ),
      "src/order.ts": lines(
        "interface Base<T> { readonly value: T }",
        "interface Tagged { readonly tag: string }",
        "export interface Order<T extends string = string> extends Base<T>, Tagged {",
        "  readonly id: T;",
        "}",
      ),
      "src/use.ts": lines(
        'import type { Order } from "./order.ts";',
        'const order: Order<"a"> = { value: "a", tag: "paid", id: "a" };',
        'export const fields: readonly ["a", string, "a"] = [order.value, order.tag, order.id];',
        'export const open: Order = { value: "b", tag: "open", id: "c" };',
      ),
      "src/kept.ts": lines(
        "export interface Merged { readonly a: string }",
        "export interface Merged { readonly b: string }",
        "export interface Chain { next(): this }",
        "export default interface Main { readonly id: string }",
      ),
    });
    const run = (...args: ReadonlyArray<string>) =>
      Bun.spawnSync([process.execPath, ...args], { cwd: dir, stdout: "pipe", stderr: "pipe" });
    const flagged = (file: string): number =>
      String.split(
        run("lint", "--format=unix", file).stdout.toString(),
        "consistent-type-definitions)",
      ).length - 1;
    expect([flagged("src/order.ts"), flagged("src/kept.ts")]).toEqual([3, 4]);
    run("lint", "--fix", "src");
    expect([flagged("src/order.ts"), flagged("src/kept.ts")]).toEqual([0, 4]);
    expect(run("check").exitCode).toBe(0);
  });
});

describe("defaults by workspace kind", () => {
  const SIZE = "starship(file-size)";

  test(
    "fileSize without budgets caps app files at 350 lines, app entries at 50, and package files at 500, and a host budget wins for its paths",
    linted(
      {
        config: starshipConfig({
          workspaces: { packages: PACKAGES },
          packs: [
            { pack: "core" },
            { pack: "fileSize", budgets: [{ max: 400, paths: ["apps/api/src/table.ts"] }] },
          ],
        }),
        files: {
          ...MANIFESTS,
          ...inKinds(KINDS, "src/fits.ts", sourceLines(350)),
          ...inKinds(KINDS, "src/more.ts", sourceLines(351)),
          ...inKinds(KINDS, "src/most.ts", sourceLines(501)),
          ...inKinds(KINDS, "src/index.ts", sourceLines(51)),
          "apps/api/src/table.ts": sourceLines(400),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, SIZE)).toEqual({
          ...hitsIn(["service", "ui"], "src/more.ts"),
          ...hitsIn(["service", "ui"], "src/index.ts"),
          ...hitsIn(KINDS, "src/most.ts"),
        });
      },
    ),
  );

  test(
    "ambientEnv bans env from cloudflare:workers with no envModules, and generated .alchemy and .tanstack folders are not linted",
    linted(
      {
        config: starshipConfig({
          workspaces: { packages: PACKAGES },
          packs: [{ pack: "core" }, { pack: "ambientEnv", allow: [{ kind: ["service"] }] }],
        }),
        files: {
          ...MANIFESTS,
          ...inKinds(
            ["domain", "service"],
            "src/env.ts",
            'import { env, waitUntil } from "cloudflare:workers";\nexport const use = [env, waitUntil];\n',
          ),
          "apps/web/.alchemy/out.ts": "debugger;\n",
          "apps/web/.tanstack/tmp/out.ts": "debugger;\n",
          "apps/web/src/out.ts": "debugger;\n",
        },
      },
      (diags) => {
        expect(hitsFrom(diags, "starship(no-ambient-env)")).toEqual({
          "packages/orders/src/env.ts": 1,
        });
        expect(hitsFrom(diags, "eslint(no-debugger)")).toEqual({ "apps/web/src/out.ts": 1 });
      },
    ),
  );
});
