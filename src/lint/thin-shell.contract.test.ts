import { afterEach, describe, expect, test } from "bun:test";
import { parseSync } from "oxc-parser";
import type { StarshipConfigInput } from "../core/index.ts";
import {
  hitsFrom,
  lines,
  lintJson,
  messageOf,
  pkg,
  removeProjects,
  ROOT,
  scratchProject,
  starshipConfigSource,
  TSCONFIG,
} from "./project.testkit.ts";
import type { AstNode } from "./rules/ast.ts";
import { FUNCTION_TYPES, functionName, isAstNode, walkAst } from "./rules/branches.ts";
import { complexityOf, complexitySites } from "./rules/cognitive.ts";
import { clearScopeCaches } from "./rules/scope.ts";

type ThinShell = Omit<
  Extract<StarshipConfigInput["packs"][number], { readonly pack: "thinShell" }>,
  "pack"
>;

const PACKAGES: StarshipConfigInput["workspaces"]["packages"] = {
  "@acme/api": { kind: "service" },
  "@acme/web": { kind: "ui", ui: { serverPaths: ["src/server"], allowServer: [] } },
  "@acme/spa": { kind: "ui" },
  "@acme/orders": { kind: "domain" },
  "@acme/model": { kind: "shared" },
  "@acme/edge": { kind: "platform" },
};

function shellProject(files: Readonly<Record<string, string>>, options: ThinShell = {}): string {
  return scratchProject({
    "package.json": ROOT("packages/*", "apps/*"),
    "tsconfig.json": TSCONFIG,
    "apps/api/package.json": pkg("@acme/api"),
    "apps/web/package.json": pkg("@acme/web"),
    "apps/spa/package.json": pkg("@acme/spa"),
    "packages/orders/package.json": pkg("@acme/orders"),
    "packages/model/package.json": pkg("@acme/model"),
    "packages/edge/package.json": pkg("@acme/edge"),
    "oxlint.config.ts": starshipConfigSource({
      workspaces: { packages: PACKAGES },
      packs: [
        { pack: "core" },
        { pack: "ioWalls", httpPackages: ["@acme/http"] },
        { pack: "database", package: "@acme/db", banOrmInShells: ["orm"] },
        { pack: "thinShell", ...options },
      ],
    }),
    ...files,
  });
}

function scores(source: string): Readonly<Record<string, number>> {
  const program: unknown = parseSync("scores.ts", source, { preserveParens: false }).program;
  if (!isAstNode(program)) {
    throw new Error("oxc-parser returned no program");
  }
  const found: Array<readonly [string, number]> = [];
  walkAst(program, (node: AstNode, ancestors) => {
    if (FUNCTION_TYPES.has(node.type)) {
      found.push([functionName(node, ancestors.at(-1)), complexityOf(complexitySites(node))]);
    }
  });
  return Object.fromEntries(found);
}

const ifs = (count: number, name = "pick"): string =>
  lines(
    `export function ${name}(x: number): number {`,
    ...Array.from({ length: count }, (_, index) => `  if (x === ${index}) return ${index};`),
    "  return -1;",
    "}",
  );

const longFunction = (count: number): string =>
  lines(
    "export function long(): number {",
    "  let total = 0;",
    ...Array.from({ length: count }, (_, index) => `  total += ${index};\n\n  // note ${index}`),
    "  return total;",
    "}",
  );

const DEEP = lines(
  "export function deep(x: number): number {",
  "  if (x > 0) {",
  "    if (x > 1) {",
  "      if (x > 2) {",
  "        return 3;",
  "      }",
  "    }",
  "  }",
  "  return 0;",
  "}",
);

afterEach(() => {
  clearScopeCaches();
  removeProjects();
});

describe("cognitive complexity", () => {
  test("scores nesting, else chains, whole switches, operator sequences, and labeled jumps as SonarSource defines them", () => {
    expect(
      scores(
        lines(
          "function flat(a, b) { if (a) { return 1; } if (b) { return 2; } return 3; }",
          "function nested(a, b, c) { if (a) { for (const x of b) { while (c) { c--; } } } }",
          "function chain(a) { if (a === 1) { return 1; } else if (a === 2) { return 2; } else { return 3; } }",
          "function elseBody(a, b) { if (a) { return 1; } else { if (b) { return 2; } } }",
          "function choose(k) { switch (k) { case 1: return 1; case 2: return 2; case 3: return 3; default: return 0; } }",
          "function inCase(k, a) { switch (k) { case 1: if (a) { return 1; } } }",
          "function same(a, b, c) { return a && b && c; }",
          "function mixed(a, b, c) { return a && b || c; }",
          "function threeRuns(a, b, c, d) { return a || b && c || d; }",
          "function grouped(a, b, c) { return a && (b && c); }",
          "function negated(a, b, c) { return a && !(b && c); }",
          "function nullish(a, b) { return a ?? b ?? 1; }",
          "function ternary(a, b) { return a ? 1 : b ? 2 : 3; }",
          "function attempt(a) { try { a(); } catch (error) { if (error) { throw error; } } finally { a(); } }",
          "function jumps(xs) { outer: for (const x of xs) { for (const y of x) { if (y) { continue outer; } break; } } }",
          "function loops(o) { for (;;) { break; } for (const k in o) { o[k]; } do { o; } while (o); }",
          "function header(a, b) { while (a && b) { a--; } }",
        ),
      ),
    ).toEqual({
      flat: 2,
      nested: 6,
      chain: 3,
      elseBody: 4,
      choose: 1,
      inCase: 3,
      same: 1,
      mixed: 2,
      threeRuns: 3,
      grouped: 1,
      negated: 2,
      nullish: 0,
      ternary: 3,
      attempt: 3,
      jumps: 7,
      loops: 3,
      header: 2,
    });
  });

  test("scores a nested function on its own, from nesting zero", () => {
    expect(
      scores(
        lines(
          "function outer(xs) {",
          "  if (xs) {",
          "    const inner = (x) => (x ? 1 : 2);",
          "    return xs.map(inner);",
          "  }",
          "}",
        ),
      ),
    ).toEqual({ outer: 1, inner: 1 });
  });
});

describe("thin-shell", () => {
  test("Starship.thinShell() alone caps service functions at 6 and ui functions at 8, in .ts and .tsx, and leaves tests, testkits, and other kinds alone", () => {
    const dir = shellProject({
      "apps/api/src/six.ts": ifs(6),
      "apps/api/src/seven.ts": ifs(7),
      "apps/api/src/seven.contract.test.ts": ifs(7),
      "apps/api/src/seven.testkit.ts": ifs(7),
      "apps/web/src/eight.tsx": ifs(8),
      "apps/web/src/nine.tsx": ifs(9),
      "apps/spa/src/nine.ts": ifs(9),
      "packages/orders/src/orders.ts": ifs(20),
    });
    const diags = lintJson(dir);
    expect(hitsFrom(diags, "starship(thin-shell)")).toEqual({
      "apps/api/src/seven.ts": 1,
      "apps/web/src/nine.tsx": 1,
      "apps/spa/src/nine.ts": 1,
    });
    expect(messageOf(diags, "starship(thin-shell)", "apps/api/src/seven.ts")).toBe(
      "`pick` in apps/api/src/seven.ts has cognitive complexity 7, over its thin-shell service cap of 6. Increments: line 2 (if +1), 3 (if +1), 4 (if +1), 5 (if +1), 6 (if +1), 7 (if +1), 8 (if +1). Move the decisions into a pure `pickDecision` in a domain, vendor, platform, or shared package. [care] Extract the decision into a pure function in a domain, vendor, platform, or shared package, own it with an oracle, and have the shell call it and run the I/O it returns. (run `starship explain starship/thin-shell`) Do not golf lines or rewrite branches to squeeze under the cap. Tests guard this package: extract cleanly and re-run `starship check`.",
    );
    expect(messageOf(diags, "starship(thin-shell)", "apps/web/src/nine.tsx")).toContain(
      "has cognitive complexity 9, over its thin-shell ui cap of 8. Increments: line 2 (if +1), 3 (if +1), 4 (if +1), 5 (if +1), 6 (if +1), 7 (if +1), 8 (if +1), 9 (if +1), and 1 more.",
    );
  });

  test("options move the kind caps, and the last budget that matches a path overrides its cap or adds a path of another kind", () => {
    const dir = shellProject(
      {
        "apps/api/src/three.ts": ifs(3),
        "apps/api/src/legacy/five.ts": ifs(5),
        "apps/api/src/legacy/hooks/two.ts": ifs(2),
        "apps/web/src/two.ts": ifs(2),
        "packages/orders/src/shell/run.ts": `${ifs(3, "run")}export const rows = [1].map((x) => (x ? 1 : x > 1 ? 2 : x > 2 ? 3 : 4));\n`,
        "packages/orders/src/orders.ts": ifs(9),
      },
      {
        serviceMaxComplexity: 2,
        uiMaxComplexity: 1,
        budgets: [
          { maxComplexity: 5, paths: ["apps/api/src/legacy"] },
          { maxComplexity: 1, paths: ["apps/api/src/legacy/hooks/**"] },
          { maxComplexity: 2, paths: ["packages/*/src/shell"] },
        ],
      },
    );
    const diags = lintJson(dir);
    expect(hitsFrom(diags, "starship(thin-shell)")).toEqual({
      "apps/api/src/three.ts": 1,
      "apps/api/src/legacy/hooks/two.ts": 1,
      "apps/web/src/two.ts": 1,
      "packages/orders/src/shell/run.ts": 2,
    });
    const messages = diags
      .filter(({ filename }) => filename === "packages/orders/src/shell/run.ts")
      .map(({ message }) => message);
    expect(messages.find((message) => message.startsWith("`run`"))).toContain(
      "has cognitive complexity 3, over its thin-shell budget of 2. Increments: line 2 (if +1), 3 (if +1), 4 (if +1). Move the decisions into a pure `runDecision` in packages/orders/src/run-rules.ts.",
    );
    expect(messages.find((message) => message.startsWith("`callback`"))).toContain(
      "Increments: line 7 (?: +1), 7 (?: +2), 7 (?: +3). [care]",
    );
  });

  test("Oxlint's own max-depth and max-lines-per-function run on shell production files only, count neither blank nor comment lines, and take the pack's limits", () => {
    const files = {
      "apps/api/src/deep.ts": DEEP,
      "apps/api/src/long.ts": longFunction(60),
      "apps/api/src/fits.ts": longFunction(56),
      "apps/api/src/run.contract.test.ts": `${DEEP}${longFunction(60)}`,
      "apps/api/src/run.testkit.ts": `${DEEP}${longFunction(60)}`,
      "apps/web/src/deep.tsx": DEEP,
      "packages/orders/src/orders.ts": `${DEEP}${longFunction(60)}`,
    };
    const defaults = lintJson(shellProject(files));
    expect(hitsFrom(defaults, "eslint(max-depth)")).toEqual({
      "apps/api/src/deep.ts": 1,
      "apps/web/src/deep.tsx": 1,
    });
    expect(hitsFrom(defaults, "eslint(max-lines-per-function)")).toEqual({
      "apps/api/src/long.ts": 1,
    });
    const tuned = lintJson(shellProject(files, { maxDepth: 3, maxLinesPerFunction: 20 }));
    expect(hitsFrom(tuned, "eslint(max-depth)")).toEqual({});
    expect(hitsFrom(tuned, "eslint(max-lines-per-function)")).toEqual({
      "apps/api/src/long.ts": 1,
      "apps/api/src/fits.ts": 1,
    });
  });
});

describe("thin-shell scope", () => {
  test("a workspace of another kind inside a service directory keeps no shell limit, and a lint waiver turns each rule off for its path only", () => {
    const busy = `${DEEP}${longFunction(60)}${ifs(9)}`;
    const dir = scratchProject({
      "package.json": ROOT("apps/api", "apps/api/plugin"),
      "tsconfig.json": TSCONFIG,
      "apps/api/package.json": pkg("@acme/api"),
      "apps/api/plugin/package.json": pkg("@acme/orders"),
      "oxlint.config.ts": starshipConfigSource(
        {
          workspaces: {
            packages: { "@acme/api": { kind: "service" }, "@acme/orders": { kind: "domain" } },
          },
          packs: [{ pack: "core" }, { pack: "thinShell" }],
        },
        {
          lintOverrides: [
            {
              files: ["apps/api/src/waived.ts"],
              rules: {
                "max-depth": "off",
                "max-lines-per-function": "off",
                "starship/thin-shell": "off",
                "starship/no-pure-modules-in-shell": "off",
              },
            },
          ],
        },
      ),
      "apps/api/src/busy.ts": busy,
      "apps/api/src/waived.ts": busy,
      "apps/api/plugin/src/busy.ts": busy,
    });
    const diags = lintJson(dir);
    for (const code of [
      "eslint(max-depth)",
      "eslint(max-lines-per-function)",
      "starship(thin-shell)",
      "starship(no-pure-modules-in-shell)",
    ]) {
      expect(hitsFrom(diags, code), code).toEqual({ "apps/api/src/busy.ts": 1 });
    }
  });
});

const PURE = "export const total = (a: number): number => a + 1;\n";

const RULE = "starship(no-pure-modules-in-shell)";

const importing = (specifier: string, name = "x"): string =>
  `import { ${name} } from "${specifier}";\nexport const run = () => ${name};\n`;

const wraps = (specifier: string): string =>
  `import { use } from "${specifier}";\nexport const run = () => use();\n`;

const using = (expression: string): string => `export const run = () => ${expression};\n`;

const inApi = (files: Readonly<Record<string, string>>): Readonly<Record<string, string>> =>
  Object.fromEntries(Object.entries(files).map(([name, text]) => [`apps/api/src/${name}`, text]));

describe("no-pure-modules-in-shell", () => {
  test("flags a service file or ui server file that exports functions and reaches nothing, once, on every export form, and skips JSX, tests, testkits, and browser files", () => {
    const dir = shellProject({
      "apps/api/src/policy.ts": lines(
        'import { Option, Schema } from "effect";',
        'import type { Layer } from "effect";',
        'import type { Socket } from "node:net";',
        "export const Money = Schema.Number;",
        "export type Wire = Layer.Layer<never> | Socket | Request;",
        "function hidden(a: number): number {",
        "  return a;",
        "}",
        "const local = (a: number): number => hidden(a);",
        "export { local as renamed, hidden };",
        "export function first(value: number): Option.Option<number> {",
        "  return Option.some(value);",
        "}",
        "export default local;",
      ),
      "apps/api/src/anonymous.mts": "export default () => 1;\n",
      "apps/api/src/shadow.ts": lines(
        "export function place(location: string, history: ReadonlyArray<string>): string {",
        "  const document = { fetch: location };",
        "  return history.includes(document.fetch) ? location : `${document.fetch}?`;",
        "}",
      ),
      "apps/api/src/view.tsx": PURE,
      "apps/api/src/total.contract.test.ts": PURE,
      "apps/api/src/total.testkit.ts": PURE,
      "apps/api/src/total.d.ts": "export declare function total(a: number): number;\n",
      "apps/web/src/server/total.ts": PURE,
      "apps/web/src/total.ts": PURE,
      "apps/spa/src/total.ts": PURE,
      "packages/orders/src/total.ts": PURE,
    });
    const diags = lintJson(dir);
    expect(hitsFrom(diags, RULE)).toEqual({
      "apps/api/src/policy.ts": 1,
      "apps/api/src/anonymous.mts": 1,
      "apps/api/src/shadow.ts": 1,
      "apps/web/src/server/total.ts": 1,
    });
    expect(messageOf(diags, RULE, "apps/api/src/policy.ts")).toBe(
      "apps/api/src/policy.ts is a pure module in @acme/api (service): it exports `renamed`, `hidden`, `first`, `local` and reaches no I/O, Effect service, platform package, runtime global, or UI, so no oracle can own it here. [care] Move the pure functions into a domain, vendor, or shared package, where strict oracle ownership covers them automatically, or into a platform package a strict rule selects, and import them from there. (run `starship explain starship/no-pure-modules-in-shell`) Do not add an unused import or global to make the module look like a shell. Tests guard this package: move the module cleanly and re-run `starship check`.",
    );
    expect(messageOf(diags, RULE, "apps/api/src/anonymous.mts")).toContain("it exports `default`");
  });

  test("checkUiBrowserPureModules extends the check to every non-JSX file of a ui workspace", () => {
    const dir = shellProject(
      {
        "apps/web/src/total.ts": PURE,
        "apps/web/src/view.tsx": PURE,
        "apps/spa/src/total.ts": PURE,
      },
      { checkUiBrowserPureModules: true },
    );
    expect(hitsFrom(lintJson(dir), RULE)).toEqual({
      "apps/web/src/total.ts": 1,
      "apps/spa/src/total.ts": 1,
    });
  });

  test("passes a file without exported functions", () => {
    const dir = shellProject(
      inApi({
        "constants.ts": "export const RETRIES = 3;\nexport const NAMES = ['a'].map((x) => x);\n",
        "schema.ts":
          'import { Schema } from "effect";\nexport const Id = Schema.String;\nexport type Id = typeof Id.Type;\n',
        "class.ts": "export class Box {\n  open(): number {\n    return 1;\n  }\n}\n",
        "local.ts": "const add = (a: number): number => a;\nexport const two = add(2);\n",
        "reexport.ts": 'export { total } from "@acme/orders";\nexport * from "@acme/orders";\n',
        "types.d.mts": "export declare const x: () => number;\n",
      }),
    );
    expect(hitsFrom(lintJson(dir), RULE)).toEqual({});
  });

  test("passes a file with any import, global, or syntax that belongs to a shell", () => {
    const dir = shellProject(
      inApi({
        "node.ts": importing("node:path"),
        "bun.ts": importing("bun:sqlite"),
        "worker.ts": importing("cloudflare:workers"),
        "react.ts": importing("react/jsx-runtime"),
        "react-dom.ts": importing("react-dom/client"),
        "tanstack.ts": importing("@tanstack/react-start"),
        "effect.ts": importing("effect", "Effect"),
        "effect-subpath.ts": importing("effect/Layer"),
        "effect-module.ts": importing("effect/Effect"),
        "http-api.ts": importing("effect/http-api", "HttpApiBuilder"),
        "http-unstable.ts": importing("effect/unstable/httpapi"),
        "http-server.ts": importing("effect", "HttpServerResponse"),
        "http-package.ts": importing("@acme/http/client"),
        "database.ts": importing("@acme/db"),
        "orm.ts": importing("orm/pg"),
        "dynamic.ts": using('import("node:fs")'),
        "fetch.ts": using('fetch("https://acme.test")'),
        "timer.ts": using("setTimeout(() => 1, 1)"),
        "global.ts": using("globalThis.name"),
        "crypto.ts": using("crypto.randomUUID()"),
        "typeof.ts": using('typeof window === "undefined"'),
        "generator.ts": "export function* run() {\n  yield* [1];\n}\n",
        "durable.ts":
          "declare const DurableObject: new () => object;\nexport class Room extends DurableObject {}\nexport const run = () => 1;\n",
        "handler.ts":
          "export const run = () => 1;\nconst worker = { queue: () => run() };\nexport default worker;\n",
        "handler-inline.ts": "export const run = () => 1;\nexport default { scheduled() {} };\n",
      }),
    );
    expect(hitsFrom(lintJson(dir), RULE)).toEqual({});
  });

  test("counts a value import of a platform workspace as wiring, directly or through a relative module, but not a type-only one or an import of a domain or shared workspace", () => {
    const dir = shellProject({
      "apps/web/src/server/binding.ts": wraps("@acme/edge/web"),
      "apps/web/src/server/hop.ts": wraps("./binding.ts"),
      "apps/web/src/server/typed.ts":
        'import type { Edge } from "@acme/edge/web";\nexport const run = (edge: Edge) => [edge];\n',
      "apps/api/src/root.ts": wraps("@acme/edge"),
      "apps/api/src/lookalike.ts": wraps("@acme/edge-tools"),
      "apps/api/src/domain.ts": wraps("@acme/orders"),
      "apps/api/src/shared.ts": wraps("@acme/model"),
    });
    expect(hitsFrom(lintJson(dir), RULE)).toEqual({
      "apps/web/src/server/typed.ts": 1,
      "apps/api/src/lookalike.ts": 1,
      "apps/api/src/domain.ts": 1,
      "apps/api/src/shared.ts": 1,
    });
  });

  test("follows relative value imports through the workspace, survives an import cycle, and ignores type-only imports and other workspaces", () => {
    const dir = shellProject({
      ...inApi({
        "a.ts": 'import { b } from "./b.ts";\nexport const a = () => b();\n',
        "b.ts": 'import { c } from "./c";\nexport const b = () => c;\n',
        "c.ts": 'import { env } from "cloudflare:workers";\nexport const c = env;\n',
        "loop-a.ts": 'import { two } from "./loop-b.ts";\nexport const one = () => two;\n',
        "loop-b.ts": 'import { one } from "./loop-a.ts";\nexport const two = () => one;\n',
        "typed.ts":
          'import type { c } from "./c.ts";\nexport const typed = (x: typeof c) => [x];\n',
        "component.ts": 'import { View } from "./view.tsx";\nexport const view = () => View;\n',
        "view.tsx": "export const View = () => <p>hi</p>;\n",
        "missing.ts": 'import { gone } from "./gone.ts";\nexport const run = () => gone;\n',
        "foreign.ts":
          'import { run } from "../../../packages/orders/src/run.ts";\nexport const go = () => run;\n',
      }),
      "packages/orders/src/run.ts": 'export { readFileSync as run } from "node:fs";\n',
    });
    expect(hitsFrom(lintJson(dir), RULE)).toEqual({
      "apps/api/src/loop-a.ts": 1,
      "apps/api/src/loop-b.ts": 1,
      "apps/api/src/typed.ts": 1,
      "apps/api/src/missing.ts": 1,
      "apps/api/src/foreign.ts": 1,
    });
  });
});
