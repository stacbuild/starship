import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DeadCodePack, StarshipConfig } from "../core/index.ts";
import { Starship } from "../core/index.ts";
import type { CheckDeadCodeOptions, DeadCodeReport } from "./index.ts";
import { checkDeadCode, DEADCODE_RULE_META, scanModule } from "./index.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRepo(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-deadcode-"));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

const json = (value: unknown): string => JSON.stringify(value);

const ROOT = json({ name: "root", private: true, workspaces: ["packages/*", "apps/*"] });

const configOf = (
  names: ReadonlyArray<string>,
  deadCode: Omit<DeadCodePack, "pack"> = {},
): StarshipConfig =>
  Starship.define({
    workspaces: {
      packages: Object.fromEntries(names.map((name) => [name, { kind: "tooling" }])),
    },
    packs: [Starship.core(), Starship.deadCode(deadCode)],
  });

function run(
  files: Readonly<Record<string, string>>,
  names: ReadonlyArray<string>,
  deadCode: Omit<DeadCodePack, "pack"> = {},
  options: CheckDeadCodeOptions = {},
): DeadCodeReport {
  return checkDeadCode(makeRepo(files), configOf(names, deadCode), options);
}

function linesOf(report: DeadCodeReport): ReadonlyArray<string> {
  return report.findings.map((finding) =>
    finding.rule === "starship/dead-file"
      ? `${finding.level} dead ${finding.file}`
      : `${finding.level} ${finding.detail.split(",")[0] ?? ""}`,
  );
}

const LIB = {
  "packages/lib/package.json": json({ name: "@x/lib", exports: { ".": "./src/index.ts" } }),
};

describe("checkDeadCode", () => {
  test("reaches a testkit only through a test, reports an unused testkit as dead, skips unused testkit exports, and keeps a testkit's dynamic import from silencing dead files", () => {
    const report = run(
      {
        "package.json": ROOT,
        ...LIB,
        "packages/lib/src/index.ts": "export const api = 1;\n",
        "packages/lib/src/orders.testkit.ts": [
          'import { api } from "./index.ts";',
          "export const seed = api;",
          "export const spareFixture = 2;",
          "",
        ].join("\n"),
        "packages/lib/src/orders.contract.test.ts":
          'import { seed } from "./orders.testkit.ts";\nexport const t = seed;\n',
        "packages/lib/src/stale.testkit.ts":
          'export const loaded = await import(process.env.FIXTURE ?? "./index.ts");\n',
        "packages/lib/src/orphan.ts": "export const lost = 1;\n",
      },
      ["@x/lib"],
    );
    expect(linesOf(report)).toEqual([
      "fail dead packages/lib/src/orphan.ts",
      "fail dead packages/lib/src/stale.testkit.ts",
    ]);
    expect(report.notes).toEqual([]);
    expect([report.files, report.reachable, report.unusedExports]).toEqual([4, 2, 0]);
  });

  test("reports files no entry reaches and exports no reached module imports, with the fix the file allows", () => {
    const report = run(
      {
        "package.json": ROOT,
        ...LIB,
        "packages/lib/src/index.ts": 'import { used } from "./a.ts";\nexport const api = used;\n',
        "packages/lib/src/a.ts": [
          "export const used = 1;",
          "export const helper = 2;",
          "export const dropped = 3;",
          "export type Shape = { readonly id: number };",
          "export const total = helper + 1;",
          "",
        ].join("\n"),
        "packages/lib/src/orphan.ts": "export const lost = 1;\n",
        "packages/lib/src/cycle-a.ts": 'import { b } from "./cycle-b.ts";\nexport const a = b;\n',
        "packages/lib/src/cycle-b.ts": 'import { a } from "./cycle-a.ts";\nexport const b = a;\n',
        "packages/lib/src/index.test.ts":
          'import { api } from "./index.ts";\nexport const t = api;\n',
        "packages/lib/src/env.d.ts": "export type Ambient = string;\n",
      },
      ["@x/lib"],
    );

    expect(report.findings[0]).toEqual({
      level: "fail",
      rule: "starship/dead-file",
      file: "packages/lib/src/cycle-a.ts",
      detail: "packages/lib/src/cycle-a.ts is reachable from no entry",
      meta: DEADCODE_RULE_META["starship/dead-file"],
    });
    expect(linesOf(report)).toEqual([
      "fail dead packages/lib/src/cycle-a.ts",
      "fail dead packages/lib/src/cycle-b.ts",
      "fail dead packages/lib/src/orphan.ts",
      "fail packages/lib/src/a.ts exports helper",
      "fail packages/lib/src/a.ts exports dropped",
      "fail packages/lib/src/a.ts exports type Shape",
      "fail packages/lib/src/a.ts exports total",
    ]);
    expect(report.findings[3]?.detail).toEndWith(
      "which no reached module imports; drop the export keyword, since the file uses it",
    );
    expect(report.findings[4]?.detail).toEndWith("delete it, since nothing uses it");
    expect([report.files, report.reachable, report.unusedExports]).toEqual([5, 2, 4]);
  });

  test("hides type exports with types: false and every unused export with exports: false", () => {
    const files = {
      "package.json": ROOT,
      ...LIB,
      "packages/lib/src/index.ts": 'import { used } from "./a.ts";\nexport const api = used;\n',
      "packages/lib/src/a.ts":
        "export const used = 1;\nexport type Shape = string;\nexport const x = 2;\n",
    };

    expect(linesOf(run(files, ["@x/lib"], { types: false }))).toEqual([
      "fail packages/lib/src/a.ts exports x",
    ]);
    expect(linesOf(run(files, ["@x/lib"], { exports: false }))).toEqual([]);
  });

  test("follows barrels, renamed re-exports, export * cycles, and namespace, dynamic, and require loads", () => {
    const report = run(
      {
        "package.json": ROOT,
        ...LIB,
        "packages/lib/src/index.ts": [
          'export { inner as renamed } from "./renamed.ts";',
          'export * from "./public-star.ts";',
          'import { one } from "./barrel.ts";',
          'import { z } from "./loop-a.ts";',
          'import * as ns from "./ns.ts";',
          'const lazy = await import("./lazy.ts");',
          'const cjs = require("./cjs.ts");',
          'type Shape = import("./types.ts").Shape;',
          "export const api = [one, z, ns, lazy, cjs];",
          "",
        ].join("\n"),
        "packages/lib/src/renamed.ts": "export const inner = 1;\nexport const other = 2;\n",
        "packages/lib/src/public-star.ts": "export const starred = 1;\n",
        "packages/lib/src/barrel.ts": 'export * from "./x.ts";\n',
        "packages/lib/src/x.ts":
          "export const one = 1;\nexport const two = 2;\nexport default 3;\n",
        "packages/lib/src/loop-a.ts": 'export * from "./loop-b.ts";\n',
        "packages/lib/src/loop-b.ts": 'export * from "./loop-a.ts";\nexport const z = 1;\n',
        "packages/lib/src/ns.ts": "export const n1 = 1;\nexport default 2;\n",
        "packages/lib/src/lazy.ts": "export const l1 = 1;\n",
        "packages/lib/src/cjs.ts": "export const c1 = 1;\n",
        "packages/lib/src/types.ts": "export type Shape = string;\nexport type Unused = number;\n",
      },
      ["@x/lib"],
    );

    expect(linesOf(report)).toEqual([
      "fail packages/lib/src/renamed.ts exports other",
      "fail packages/lib/src/types.ts exports type Unused",
      "fail packages/lib/src/x.ts exports two",
      "fail packages/lib/src/x.ts exports default",
    ]);
  });

  test("reaches template-prefix imports and import.meta.glob, and opens a workspace with a non-literal import()", () => {
    const files = {
      "package.json": ROOT,
      ...LIB,
      "packages/lib/src/index.ts": [
        "export const load = (name: string) => import(`./locales/${name}.ts`);",
        'export const pages = import.meta.glob("./pages/*.ts");',
        "",
      ].join("\n"),
      "packages/lib/src/locales/en.ts": "export const hello = 1;\n",
      "packages/lib/src/pages/home.ts": "export const page = 1;\n",
      "packages/lib/src/orphan.ts": "export {};\n",
      "packages/open/package.json": json({ name: "@x/open", exports: "./src/index.ts" }),
      "packages/open/src/index.ts": "export const load = (name: string) => import(name);\n",
      "packages/open/src/orphan.ts": "export {};\n",
    };

    const report = run(files, ["@x/lib", "@x/open"]);
    expect(linesOf(report)).toEqual(["fail dead packages/lib/src/orphan.ts"]);
    expect(report.notes).toEqual([
      "packages/open/src/index.ts holds a non-literal import(), so deadcode reports no dead files in packages/open",
    ]);
  });

  test("counts scripts, scripts/*, configs, bins, TanStack routes, shebang importers, and workspace exports as entries", () => {
    const report = run(
      {
        "package.json": json({
          name: "root",
          workspaces: ["packages/*", "apps/*", "tooling/*", "infra"],
          scripts: { ci: "bun tooling/ci/src/turbo.ts --flag" },
        }),
        "tooling/ci/package.json": json({ name: "@x/ci" }),
        "tooling/ci/src/turbo.ts": "export {};\n",
        "infra/package.json": json({ name: "@x/infra", scripts: { up: "bun ./src/up.ts" } }),
        "infra/scripts/deploy.ts": 'import { zone } from "../src/dns.ts";\nconsole.info(zone);\n',
        "infra/src/dns.ts": "export const zone = 1;\n",
        "infra/src/up.ts": "export {};\n",
        "infra/alchemy.run.ts": "export const app = 1;\n",
        "apps/web/package.json": json({
          name: "@x/web",
          dependencies: { "@tanstack/react-router": "1.0.0", "@x/lib": "workspace:*" },
          bin: { web: "./src/cli.ts" },
        }),
        "apps/web/vite.config.ts": "export default {};\nexport const extra = 1;\n",
        "apps/web/src/router.tsx": 'import { sub } from "@x/lib/sub";\nexport const r = sub;\n',
        "apps/web/src/routes/index.tsx": "export const Route = 1;\n",
        "apps/web/src/routes/-parts/card.tsx": "export const Card = 1;\n",
        "apps/web/src/cli.ts": "export const LIMIT = 1;\nconsole.info(LIMIT);\n",
        "packages/lib/package.json": json({
          name: "@x/lib",
          exports: { ".": "./src/index.ts", "./*": { import: "./src/*.ts" } },
        }),
        "packages/lib/src/index.ts": "export {};\n",
        "packages/lib/src/sub.ts": "export const sub = 1;\n",
        "scripts/agent-env":
          '#!/usr/bin/env bun\nimport { main } from "../tooling/ci/src/env.ts";\nmain();\n',
        "tooling/ci/src/env.ts": "export const main = () => 1;\nexport const spare = 2;\n",
        ".github/projections/extract.mjs": "export const never = 1;\n",
      },
      ["@x/ci", "@x/infra", "@x/web", "@x/lib"],
    );

    expect(linesOf(report)).toEqual([
      "fail dead apps/web/src/routes/-parts/card.tsx",
      "fail apps/web/src/cli.ts exports LIMIT",
      "fail tooling/ci/src/env.ts exports spare",
    ]);
  });

  test("treats a file a path literal alone names as public, and never reads an import specifier as a path literal", () => {
    const report = run(
      {
        "package.json": ROOT,
        "packages/db/package.json": json({ name: "@x/db", exports: { ".": "./src/index.ts" } }),
        "packages/db/drizzle.config.ts": 'export default { schema: "./src/schema.ts" };\n',
        "packages/db/src/schema.ts": 'export * from "./schema/orders.ts";\n',
        "packages/db/src/schema/orders.ts": "export const orders = 1;\nexport const refunds = 2;\n",
        "packages/db/src/index.ts": [
          'import { orders } from "./schema/orders.ts";',
          'import { guard } from "./guard.ts";',
          'const preload = `--preload=${join(import.meta.dir, "guard.ts")}`;',
          'runSample("effects.sample.ts");',
          'const worker = new URL("./worker.ts", import.meta.url);',
          "export const api = [orders, guard, preload, worker];",
          "",
        ].join("\n"),
        "packages/db/src/guard.ts": "export const guard = 1;\nexport const unused = 2;\n",
        "packages/db/src/samples/effects.sample.ts": "export const sample = 1;\n",
        "packages/db/src/worker.ts": "export const onMessage = 1;\n",
      },
      ["@x/db"],
    );

    expect(linesOf(report)).toEqual(["fail packages/db/src/guard.ts exports unused"]);
  });

  test("resolves tsconfig paths, package imports, and user entry and ignore paths", () => {
    const files = {
      "package.json": json({ name: "solo", imports: { "#internal/*": "./src/internal/*.ts" } }),
      "tsconfig.json": json({ compilerOptions: { paths: { oxlint: ["./src/oxlint-types.ts"] } } }),
      "src/main.ts":
        'import type { Rule } from "oxlint";\nimport { x } from "#internal/x";\nexport { x };\nexport type { Rule };\n',
      "src/oxlint-types.ts": "export type Rule = string;\n",
      "src/internal/x.ts": "export const x = 1;\n",
      "src/loaded-by-tool.ts": "export const hook = 1;\n",
      "templates/sample.config.ts": "export default {};\n",
    };
    const solo = (deadCode: Omit<DeadCodePack, "pack">): ReadonlyArray<string> =>
      linesOf(
        checkDeadCode(
          makeRepo({
            ...files,
            "package.json": json({ ...JSON.parse(files["package.json"]), main: "./src/main.ts" }),
          }),
          configOf(["solo"], deadCode),
        ),
      );

    expect(solo({})).toEqual([
      "fail dead src/loaded-by-tool.ts",
      "fail dead templates/sample.config.ts",
    ]);
    expect(solo({ entry: ["src/loaded-by-tool.ts"], ignore: ["templates"] })).toEqual([
      "fail src/loaded-by-tool.ts exports hook",
    ]);
    expect(
      solo({ packageExports: "internal", ignore: ["templates", "src/loaded-by-tool.ts"] }),
    ).toEqual(["fail src/main.ts exports x", "fail src/main.ts exports type Rule"]);
  });

  test("downgrades a finding an active sunset waives to waived, naming the sunset", () => {
    const files = {
      "package.json": ROOT,
      ...LIB,
      "packages/lib/src/index.ts": 'import { used } from "./a.ts";\nexport const api = used;\n',
      "packages/lib/src/a.ts": "export const used = 1;\nexport const spare = 2;\n",
      "packages/lib/src/legacy/old.ts": "export {};\n",
    };

    const report = run(
      files,
      ["@x/lib"],
      {},
      {
        waivers: [
          { path: "packages/lib/src/legacy", rule: "starship/dead-file", sunset: "legacy-cleanup" },
          { path: "packages/lib/src/a.ts", rule: "starship/dead-file", sunset: "wrong-rule" },
        ],
      },
    );
    expect(linesOf(report)).toEqual([
      "waived dead packages/lib/src/legacy/old.ts",
      "fail packages/lib/src/a.ts exports spare",
    ]);
    expect(report.findings[0]?.sunset).toBe("legacy-cleanup");
  });
});

describe("scanModule", () => {
  test("reads imports and exports from the module record and the specifiers it misses", () => {
    const scan = scanModule(
      "src/x.ts",
      [
        'import type { A } from "./a.ts";',
        'import { b as local } from "./b.ts";',
        'import eq = require("./eq.ts");',
        'export { c as d } from "./c.ts";',
        'export * from "./star.ts";',
        "export default function () {}",
        "export const v = local;",
        'import.meta.resolve("./resolved.ts");',
        'const path = "./config/app.ts";',
        "",
      ].join("\n"),
    );

    expect(scan.references).toEqual([
      { specifier: "./a.ts", names: ["A"] },
      { specifier: "./b.ts", names: ["b"] },
      { specifier: "./resolved.ts", names: ["*"] },
      { specifier: "./eq.ts", names: ["*"] },
    ]);
    expect(scan.exports).toEqual([
      { name: "d", type: false, local: false, from: { specifier: "./c.ts", name: "c" } },
      { name: "default", type: false, local: false },
      { name: "v", type: false, local: false },
    ]);
    expect(scan.stars).toEqual(["./star.ts"]);
    expect(scan.literals).toEqual(["./config/app.ts"]);
  });
});
