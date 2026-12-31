import { Array, Option, Record, String } from "effect";
import { describe, expect, test } from "bun:test";
import { parseSync } from "oxc-parser";
import type { StarshipConfigInput } from "../core/index.ts";
import type { LintProject } from "./project.testkit.ts";
import {
  hitsFrom,
  lines,
  lintTogether,
  messageOf,
  pkg,
  ROOT,
  starshipConfig,
  TSCONFIG,
} from "./project.testkit.ts";
import type { AstNode } from "./rules/ast.ts";
import { FUNCTION_TYPES, functionName, isAstNode, walkAst } from "./rules/branches.ts";
import { complexityOf, complexitySites } from "./rules/cognitive.ts";

type ThinShell = Omit<
  Extract<StarshipConfigInput["packs"][number], { readonly pack: "thinShell" }>,
  "pack"
>;

const PACKAGES: StarshipConfigInput["workspaces"]["packages"] = {
  "@acme/api": { kind: "service" },
  "@acme/web": { kind: "ui", ui: { serverPaths: ["src/server"], allowServer: [] } },
  "@acme/spa": { kind: "ui" },
  "@acme/kit": { kind: "ui", ui: { library: true } },
  "@acme/orders": { kind: "domain" },
  "@acme/model": { kind: "shared" },
  "@acme/edge": { kind: "platform" },
};

const shellProject = (
  files: Readonly<Record<string, string>>,
  options: ThinShell = {},
): LintProject => ({
  config: starshipConfig({
    workspaces: { packages: PACKAGES },
    packs: [
      { pack: "core" },
      { pack: "ioWalls", httpPackages: ["@acme/http"] },
      { pack: "database", package: "@acme/db", banOrmInShells: ["orm"] },
      { pack: "thinShell", ...options },
    ],
  }),
  files: {
    "package.json": ROOT("packages/*", "apps/*"),
    "tsconfig.json": TSCONFIG,
    "apps/api/package.json": pkg("@acme/api"),
    "apps/web/package.json": pkg("@acme/web"),
    "apps/spa/package.json": pkg("@acme/spa"),
    "packages/orders/package.json": pkg("@acme/orders"),
    "packages/kit/package.json": pkg("@acme/kit"),
    "packages/model/package.json": pkg("@acme/model"),
    "packages/edge/package.json": pkg("@acme/edge"),
    ...files,
  },
});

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
  return Record.fromEntries(found);
}

const ifs = (count: number, name = "pick"): string =>
  lines(
    `export function ${name}(x: number): number {`,
    ...globalThis.Array.from(
      { length: count },
      (_, index) => `  if (x === ${index}) return ${index};`,
    ),
    "  return -1;",
    "}",
  );

const longFunction = (count: number): string =>
  lines(
    "export function long(): number {",
    "  let total = 0;",
    ...globalThis.Array.from(
      { length: count },
      (_, index) => `  total += ${index};\n\n  // note ${index}`,
    ),
    "  return total;",
    "}",
  );

const rungs = (count: number): string =>
  `${Array.join(
    globalThis.Array.from({ length: count }, (_, index) => `MODE === ${index} ? ${index} : `),
    "",
  )}-1`;

const both = (second: string): string =>
  lines(
    'import { total } from "@acme/orders";',
    'import { more } from "@acme/orders/more";',
    second,
    "export const run = () => [total, more];",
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

const component = (name: string, ...body: ReadonlyArray<string>): string =>
  lines(
    `export function ${name}({ a, b }: { a: boolean; b: boolean }) {`,
    ...Array.map(body, (line) => `  ${line}`),
    "}",
  );

const linted = lintTogether();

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
  test(
    "Starship.thinShell() alone caps service and ui functions at 8, in .ts and .tsx, and leaves tests, testkits, and other kinds alone",
    linted(
      shellProject({
        "apps/api/src/eight.ts": ifs(8),
        "apps/api/src/nine.ts": ifs(9),
        "apps/api/src/nine.contract.test.ts": ifs(9),
        "apps/api/src/nine.testkit.ts": ifs(9),
        "apps/web/src/eight.tsx": ifs(8),
        "apps/web/src/nine.tsx": ifs(9),
        "apps/spa/src/nine.ts": ifs(9),
        "packages/orders/src/orders.ts": ifs(20),
      }),
      (diags) => {
        expect(hitsFrom(diags, "starship(thin-shell)")).toEqual({
          "apps/api/src/nine.ts": 1,
          "apps/web/src/nine.tsx": 1,
          "apps/spa/src/nine.ts": 1,
        });
        expect(messageOf(diags, "starship(thin-shell)", "apps/api/src/nine.ts")).toBe(
          "`pick` in apps/api/src/nine.ts has cognitive complexity 9, over its thin-shell service cap of 8. Increments: line 2 (if +1), 3 (if +1), 4 (if +1), 5 (if +1), 6 (if +1), 7 (if +1), 8 (if +1), 9 (if +1), and 1 more. Simplify `pick` or split a private helper in this file first. If a rule remains, move it into a pure `pickDecision` in the package its concern names. [care] First simplify in place: return early, map over data instead of branching inside loops, or split a private helper in the same file. That is the whole fix for a boot entrypoint, CLI flags, or trivial wiring. Move only what remains, by concern: a business rule to a domain package; observability or PII scrubbing, HTTP rate limits or caches, retries, polling, or sweeps, and token signing to a platform package, with serviceOnly when only services use it; a contract or pure rule that two or more workspaces use, or that browser code needs, to a shared package. Never move observability scrubbing, CLI flags, or single-component UI copy into a domain or shared (*-contracts) package. (run `starship explain starship/thin-shell`) Do not golf lines or rewrite branches to squeeze under the cap. Tests guard this package: simplify or extract cleanly and re-run `starship check`.",
        );
        expect(messageOf(diags, "starship(thin-shell)", "apps/web/src/nine.tsx")).toContain(
          "has cognitive complexity 9, over its thin-shell ui cap of 8. Increments: line 2 (if +1), 3 (if +1), 4 (if +1), 5 (if +1), 6 (if +1), 7 (if +1), 8 (if +1), 9 (if +1), and 1 more.",
        );
      },
    ),
  );

  const polling = {
    "apps/api/src/verification.ts": lines(
      "type Step = { run: (id: string) => Promise<number>; sleep: (ms: number) => Promise<void> };",
      "export const handler = async (step: Step, waits: ReadonlyArray<number>) => {",
      "  for (let check = 0; ; check++) {",
      "    const remaining = await step.run(`check-${check}`);",
      "    if (remaining === 0) return remaining;",
      "    if (remaining < 0) {",
      '      return await step.run("expire");',
      "    }",
      "    await step.sleep(Math.min(waits[check] ?? 1, remaining));",
      "  }",
      "};",
    ),
  };

  test(
    "the default service cap passes a polling loop that scores 5: an endless for with two ifs and a ??",
    linted(shellProject(polling), (diags) => {
      expect(hitsFrom(diags, "starship(thin-shell)")).toEqual({});
    }),
  );

  test(
    "serviceMaxComplexity: 4 reports the same polling loop",
    linted(shellProject(polling, { serviceMaxComplexity: 4 }), (diags) => {
      expect(messageOf(diags, "starship(thin-shell)", "apps/api/src/verification.ts")).toContain(
        "over its thin-shell service cap of 4. Increments: line 3 (for +1), 5 (if +2), 6 (if +2).",
      );
    }),
  );

  const mode = "declare const MODE: number;";

  test(
    "scores a file's code outside functions as one unit against its cap, class fields included, and reports it once at its first increment",
    linted(
      shellProject({
        "apps/api/src/deep.ts": lines(mode, `export const LEVEL = ${rungs(4)};`),
        "apps/api/src/field.ts": lines(mode, "export class Box {", `  level = ${rungs(4)};`, "}"),
        "apps/api/src/spread.ts": lines(
          mode,
          ...globalThis.Array.from(
            { length: 9 },
            (_, index) => `export const L${index} = ${rungs(1)};`,
          ),
        ),
        "apps/api/src/two.ts": lines(mode, `export const LEVEL = ${rungs(2)};`),
        "apps/api/src/apart.ts": lines(mode, `export const LEVEL = ${rungs(2)};`, ifs(4)),
        "apps/web/src/three.tsx": lines(mode, `export const LEVEL = ${rungs(3)};`),
        "apps/api/src/deep.testkit.ts": lines(mode, `export const LEVEL = ${rungs(4)};`),
        "packages/orders/src/deep.ts": lines(mode, `export const LEVEL = ${rungs(4)};`),
      }),
      (diags) => {
        expect(hitsFrom(diags, "starship(thin-shell)")).toEqual({
          "apps/api/src/deep.ts": 1,
          "apps/api/src/field.ts": 1,
          "apps/api/src/spread.ts": 1,
        });
        expect(messageOf(diags, "starship(thin-shell)", "apps/api/src/deep.ts")).toStartWith(
          "Top-level code in apps/api/src/deep.ts has cognitive complexity 10, over its thin-shell service cap of 8. Increments: line 2 (?: +1), 2 (?: +2), 2 (?: +3), 2 (?: +4). [care]",
        );
      },
    ),
  );

  test(
    "options move the kind caps, and the last budget that matches a path overrides its cap or adds a path of another kind",
    linted(
      shellProject(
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
      ),
      (diags) => {
        expect(hitsFrom(diags, "starship(thin-shell)")).toEqual({
          "apps/api/src/three.ts": 1,
          "apps/api/src/legacy/hooks/two.ts": 1,
          "apps/web/src/two.ts": 1,
          "packages/orders/src/shell/run.ts": 2,
        });
        const messages = Array.map(
          Array.filter(diags, ({ filename }) => filename === "packages/orders/src/shell/run.ts"),
          ({ message }) => message,
        );
        expect(
          Array.findFirst(messages, (message) => String.startsWith("`run`")(message)).pipe(
            Option.getOrUndefined,
          ),
        ).toContain(
          "has cognitive complexity 3, over its thin-shell budget of 2. Increments: line 2 (if +1), 3 (if +1), 4 (if +1). Simplify `run` or split a private helper in this file first. If a rule remains, move it into a pure `runDecision` in packages/orders/src/run-rules.ts.",
        );
        expect(
          Array.findFirst(messages, (message) => String.startsWith("`callback`")(message)).pipe(
            Option.getOrUndefined,
          ),
        ).toContain("Increments: line 7 (?: +1), 7 (?: +2), 7 (?: +3). [care]");
      },
    ),
  );

  const limited = {
    "apps/api/src/deep.ts": DEEP,
    "apps/api/src/long.ts": longFunction(60),
    "apps/api/src/fits.ts": longFunction(56),
    "apps/api/src/run.contract.test.ts": `${DEEP}${longFunction(60)}`,
    "apps/api/src/run.testkit.ts": `${DEEP}${longFunction(60)}`,
    "apps/web/src/deep.tsx": DEEP,
    "packages/orders/src/orders.ts": `${DEEP}${longFunction(60)}`,
  };

  test(
    "Oxlint's own max-depth and starship/max-lines-per-function run on shell production files only, and count neither blank nor comment lines",
    linted(shellProject(limited), (diags) => {
      expect(hitsFrom(diags, "eslint(max-depth)")).toEqual({
        "apps/api/src/deep.ts": 1,
        "apps/web/src/deep.tsx": 1,
      });
      expect(hitsFrom(diags, "starship(max-lines-per-function)")).toEqual({
        "apps/api/src/long.ts": 1,
      });
      const message = messageOf(diags, "starship(max-lines-per-function)", "apps/api/src/long.ts");
      expect(message).toContain(
        "[care] First split the function in place: give each I/O or wiring step a named private helper in the same module. That is the whole fix for a boot entrypoint, CLI flags, or trivial wiring. Move only what remains, by concern: a business rule to a domain package;",
      );
      expect(message).toContain(
        "Never move observability scrubbing, CLI flags, or single-component UI copy into a domain or shared (*-contracts) package.",
      );
    }),
  );

  test(
    "a component over its line cap is told to split along its sections in the same file, and to keep its copy out of shared",
    linted(
      shellProject(
        { "apps/web/src/page.tsx": component("Page", "const on = a;", "return <p>{on}</p>;") },
        { maxLinesPerJsxFunction: 3 },
      ),
      (diags) => {
        const message = messageOf(
          diags,
          "starship(max-lines-per-function)",
          "apps/web/src/page.tsx",
        );
        expect(message).toContain(
          "[care] Split a component along its visible sections into focused subcomponents, starting in the same module, and move state and effects into a hook. Keep the labels and copy of one component beside it, never in a shared package.",
        );
        expect(message).not.toContain("domain package");
      },
    ),
  );

  test(
    "max-depth and max-lines-per-function take the pack's limits",
    linted(shellProject(limited, { maxDepth: 3, maxLinesPerFunction: 20 }), (diags) => {
      expect(hitsFrom(diags, "eslint(max-depth)")).toEqual({});
      expect(hitsFrom(diags, "starship(max-lines-per-function)")).toEqual({
        "apps/api/src/long.ts": 1,
        "apps/api/src/fits.ts": 1,
      });
    }),
  );
});

const sitesOf = (body: string) => {
  const program: unknown = parseSync("slots.tsx", `const view = (a, b) => ${body};`).program;
  const found: Array<readonly [string, number, boolean | undefined]> = [];
  if (isAstNode(program)) {
    walkAst(program, (node: AstNode) => {
      if (FUNCTION_TYPES.has(node.type)) {
        found.push(
          ...Array.map(
            complexitySites(node),
            ({ kind, points, jsx }) => [kind, points, jsx] satisfies (typeof found)[number],
          ),
        );
      }
    });
  }
  return found;
};

describe("thin-shell in ui workspaces", () => {
  const slots = component(
    "Slots",
    "return (",
    "  <div>",
    "    {a && <p>a</p>}",
    "    {b ? <p>b</p> : <p>c</p>}",
    "    {a || <></>}",
    "  </div>",
    ");",
  );

  const mixed = component(
    "Mixed",
    "if (a) { return null; }",
    "if (b) { return null; }",
    "return <div>{a && <p>a</p>}</div>;",
  );

  const SPLIT =
    "Split the conditional UI sections into focused subcomponents in the same file. [care]";
  const EXTRACT =
    "Split conditional UI sections into focused subcomponents and name each predicate in a private helper in the same file. Keep presentation formatting, UI copy, and visual tokens in the ui workspace: in private helpers of this file, or in a browser-only module outside ui.serverPaths. Extract only business and view-model state rules into a package where an oracle owns them: shared, or domain when only server code calls them. [care]";

  const RULE_CODE = "starship(thin-shell)";

  test(
    "a component gets a subcomponent split or a view-model extraction, never a Decision function, and a .ts file names the packages it can import",
    linted(
      shellProject(
        {
          "apps/web/src/slots.tsx": slots,
          "apps/web/src/mixed.tsx": mixed,
          "apps/web/src/branches.tsx": ifs(3),
          "apps/web/src/callback.tsx":
            "export const rows = [1].map((x) => (x ? <a /> : x > 1 ? <b /> : x > 2 ? <i /> : null));\n",
          "apps/web/src/browser.ts": ifs(3),
          "apps/web/src/server/load.ts": ifs(3),
          "apps/spa/src/browser.ts": ifs(3),
          "apps/api/src/three.ts": ifs(3),
        },
        { uiMaxComplexity: 2, serviceMaxComplexity: 2 },
      ),
      (diags) => {
        const message = (file: string): string => messageOf(diags, RULE_CODE, file) ?? "";
        expect(message("apps/web/src/slots.tsx")).toContain(
          `Increments: line 4 (&& +1), 5 (?: +1), 6 (|| +1). ${SPLIT}`,
        );
        expect(message("apps/web/src/callback.tsx")).toContain(SPLIT);
        expect(message("apps/web/src/mixed.tsx")).toContain(EXTRACT);
        expect(message("apps/web/src/branches.tsx")).toContain(EXTRACT);
        for (const file of ["slots", "callback", "mixed", "branches"]) {
          expect(message(`apps/web/src/${file}.tsx`)).not.toMatch(/Decision`/);
        }
        const local = "Simplify `pick` or split a private helper in this file first.";
        const anywhere = `${local} If a rule remains, move it into a pure \`pickDecision\` in the package its concern names. [care]`;
        const shared = `${local} Keep presentation formatting, UI copy, and visual tokens in the ui workspace. If a business or view-model state rule remains, move it into a pure \`pickDecision\` in a shared package, the only kind with oracles that browser code may import. [care]`;
        expect(message("apps/web/src/browser.ts")).toContain(shared);
        expect(message("apps/spa/src/browser.ts")).toContain(shared);
        expect(message("apps/web/src/server/load.ts")).toContain(anywhere);
        expect(message("apps/api/src/three.ts")).toContain(anywhere);
      },
    ),
  );

  test("marks a site as a JSX slot when it fills an expression container or renders JSX, and keeps its weight", () => {
    expect(sitesOf("<p>{a && <b />}</p>")).toEqual([["&&", 1, true]]);
    expect(sitesOf("<p>{(a ? 'x' : 'y')}</p>")).toEqual([["?:", 1, true]]);
    expect(sitesOf("a ? (b && <b />) : null")).toEqual([
      ["?:", 1, true],
      ["&&", 1, true],
    ]);
    expect(sitesOf("<p>{format(a ? 1 : 2)}</p>")).toEqual([["?:", 1, false]]);
    expect(sitesOf("a && b")).toEqual([["&&", 1, false]]);
  });
});

describe("file-size fixes by workspace kind", () => {
  const PACKAGE_DIRS = {
    domain: "packages/orders",
    vendor: "packages/pay",
    service: "apps/api",
    ui: "apps/web",
    shared: "packages/model",
    platform: "packages/edge",
    tooling: "tooling/ci",
  } as const;

  const mixedIo = lines(
    'import { eq } from "orm";',
    "export const find = () => eq;",
    'export const load = () => fetch("https://acme.test");',
    "export const total = (a: number): number => a + 1;",
    "export const twice = (a: number): number => a * 2;",
  );

  const FIXES = {
    adapter:
      "[care] In domain or vendor packages, move I/O out of the file: database queries to src/repo/, HTTP calls to src/http/, and each Context.Service into its own file, so pure logic sits where an oracle can own it.",
    service:
      "[care] Split runtime wiring, ports, and route or job handlers into focused modules (for example src/runtime/*, src/ports.ts, src/handlers/*), and move pure decisions into a domain, vendor, or shared package.",
    ui: "[care] Split into focused components or hooks, and move pure state or query-plan logic into a shared package where an oracle can own it.",
    concept:
      "[care] Split the module along its domain nouns, one concept or Context.Service per file, named after what it owns.",
  };

  const project: LintProject = {
    config: starshipConfig({
      workspaces: {
        packages: {
          "@acme/orders": { kind: "domain" },
          "@acme/pay": { kind: "vendor" },
          "@acme/api": { kind: "service" },
          "@acme/web": { kind: "ui" },
          "@acme/model": { kind: "shared" },
          "@acme/edge": { kind: "platform" },
          "@acme/ci": { kind: "tooling" },
        },
      },
      packs: [
        { pack: "core" },
        { pack: "database", package: "@acme/db", banOrmInShells: ["orm"] },
        { pack: "fileSize", budgets: [{ max: 3, paths: ["*/*/src"] }] },
      ],
    }),
    files: {
      "package.json": ROOT("packages/*", "apps/*", "tooling/*"),
      "tsconfig.json": TSCONFIG,
      ...Record.fromEntries(
        Array.flatMap(
          Record.toEntries({
            "@acme/orders": PACKAGE_DIRS.domain,
            "@acme/pay": PACKAGE_DIRS.vendor,
            "@acme/api": PACKAGE_DIRS.service,
            "@acme/web": PACKAGE_DIRS.ui,
            "@acme/model": PACKAGE_DIRS.shared,
            "@acme/edge": PACKAGE_DIRS.platform,
            "@acme/ci": PACKAGE_DIRS.tooling,
          }),
          ([name, dir]) => [
            [`${dir}/package.json`, pkg(name)],
            [`${dir}/src/big.ts`, mixedIo],
          ],
        ),
      ),
    },
  };

  test(
    "domain and vendor files get the adapter and oracle advice, and every other kind gets a split that fits it",
    linted(project, (diags) => {
      const message = (kind: keyof typeof PACKAGE_DIRS): string =>
        messageOf(diags, "starship(file-size)", `${PACKAGE_DIRS[kind]}/src/big.ts`) ?? "";
      const explain = " (run `starship explain starship/file-size`) Do not golf lines";
      for (const kind of ["domain", "vendor"] as const) {
        expect(message(kind)).toContain(`${FIXES.adapter}${explain}`);
        expect(message(kind)).toContain("It mixes database I/O (find line 2) and HTTP I/O");
        expect(message(kind)).toContain("keep the pure functions where an oracle can own them");
      }
      expect(message("service")).toContain(`${FIXES.service}${explain}`);
      expect(message("ui")).toContain(`${FIXES.ui}${explain}`);
      for (const kind of ["shared", "platform", "tooling"] as const) {
        expect(message(kind)).toContain(`3-line budget. ${FIXES.concept}${explain}`);
      }
      for (const kind of ["service", "ui"] as const) {
        expect(message(kind)).toContain("has 5 lines of code, over its 3-line budget. [care]");
        expect(message(kind)).not.toMatch(/src\/repo\/|src\/http\/|pure logic|pure functions/);
      }
      expect(message("service")).not.toContain("oracle can own");
    }),
  );
});

describe("thin-shell scope", () => {
  const busy = `${DEEP}${longFunction(60)}${ifs(9)}`;

  test(
    "a workspace of another kind inside a service directory keeps no shell limit, and a lint waiver turns each rule off for its path only",
    linted(
      {
        config: starshipConfig(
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
        files: {
          "package.json": ROOT("apps/api", "apps/api/plugin"),
          "tsconfig.json": TSCONFIG,
          "apps/api/package.json": pkg("@acme/api"),
          "apps/api/plugin/package.json": pkg("@acme/orders"),
          "apps/api/src/busy.ts": busy,
          "apps/api/src/waived.ts": busy,
          "apps/api/plugin/src/busy.ts": busy,
        },
      },
      (diags) => {
        for (const [code, count] of [
          ["eslint(max-depth)", 1],
          ["starship(max-lines-per-function)", 1],
          ["starship(thin-shell)", 1],
          ["starship(no-pure-modules-in-shell)", 1],
        ] as const) {
          expect(hitsFrom(diags, code), code).toEqual({ "apps/api/src/busy.ts": count });
        }
      },
    ),
  );
});

describe("host limits", () => {
  const deeper = lines(
    "export function deeper(x: number): number {",
    "  if (x > 0) { if (x > 1) { if (x > 2) { if (x > 3) { if (x > 4) { return 5; } } } } }",
    "  return 0;",
    "}",
  );

  test(
    "the host's own max-depth and max-lines-per-function still hold in shell tests, testkits, and nested workspaces of another kind",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: { "@acme/api": { kind: "service" }, "@acme/orders": { kind: "domain" } },
          },
          packs: [
            { pack: "core" },
            { pack: "thinShell" },
            {
              pack: "oxlint",
              rules: {
                "max-depth": ["error", 4],
                "max-lines-per-function": ["error", { max: 100 }],
              },
            },
          ],
        }),
        files: {
          "package.json": ROOT("apps/api", "apps/api/plugin"),
          "tsconfig.json": TSCONFIG,
          "apps/api/package.json": pkg("@acme/api"),
          "apps/api/plugin/package.json": pkg("@acme/orders"),
          "apps/api/src/three.ts": DEEP,
          "apps/api/src/three.contract.test.ts": `${DEEP}${longFunction(20)}`,
          "apps/api/src/five.contract.test.ts": deeper,
          "apps/api/src/five.testkit.ts": deeper,
          "apps/api/src/long.testkit.ts": longFunction(60),
          "apps/api/plugin/src/three.ts": DEEP,
          "apps/api/plugin/src/five.ts": deeper,
        },
      },
      (diags) => {
        expect(hitsFrom(diags, "eslint(max-depth)")).toEqual({
          "apps/api/src/three.ts": 1,
          "apps/api/src/five.contract.test.ts": 1,
          "apps/api/src/five.testkit.ts": 1,
          "apps/api/plugin/src/five.ts": 1,
        });
        expect(hitsFrom(diags, "eslint(max-lines-per-function)")).toEqual({
          "apps/api/src/long.testkit.ts": 1,
        });
      },
    ),
  );
});

const PURE = "export const total = (a: number): number => a + 1;\n";

const RULE = "starship(no-pure-modules-in-shell)";

const importing = (specifier: string, name = "x"): string =>
  `import { ${name} } from "${specifier}";\nexport const run = () => ${name};\n`;

const wraps = (specifier: string): string =>
  `import { use } from "${specifier}";\nexport const run = () => use();\n`;

const using = (expression: string): string => `export const run = () => ${expression};\n`;

const inApi = (files: Readonly<Record<string, string>>): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.map(Record.toEntries(files), ([name, text]) => [`apps/api/src/${name}`, text]),
  );

const withPureModuleOptions = (
  project: LintProject,
  extra: Pick<ThinShell, "browserPackages" | "checkUiBrowserPureModules"> = {},
): LintProject => ({
  ...project,
  config: (root) => {
    const config = project.config(root);
    const entry = config.rules?.["starship/no-pure-modules-in-shell"];
    const options: unknown = Array.isArray(entry) ? entry[1] : undefined;
    if (typeof options !== "object" || options === null) {
      throw new Error("the thinShell pack set no no-pure-modules-in-shell options");
    }
    const rest = Record.fromEntries(
      Array.filter(Record.toEntries(options), ([key]) => key !== "checkUiBrowserPureModules"),
    );
    return {
      ...config,
      rules: {
        ...config.rules,
        "starship/no-pure-modules-in-shell": ["error", { ...rest, ...extra }],
      },
    };
  },
});

const inSpa = (files: Readonly<Record<string, string>>): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.map(Record.toEntries(files), ([name, text]) => [`apps/spa/src/${name}`, text]),
  );

const CHECK_BROWSER = { checkUiBrowserPureModules: true };

const BROWSER_FILES = {
  "apps/api/src/total.ts": PURE,
  "apps/web/src/server/total.ts": PURE,
  "apps/web/src/total.ts": PURE,
  "apps/web/src/view.tsx": PURE,
  "apps/spa/src/total.ts": PURE,
};

describe("no-pure-modules-in-shell in browser code", () => {
  test(
    "Starship.thinShell() without checkUiBrowserPureModules passes browser files of a ui workspace, and still checks service files and ui.serverPaths",
    linted(shellProject(BROWSER_FILES), (diags) => {
      expect(hitsFrom(diags, RULE)).toEqual({
        "apps/api/src/total.ts": 1,
        "apps/web/src/server/total.ts": 1,
      });
    }),
  );

  test(
    "the rule checks service files and ui.serverPaths, and passes browser files, when checkUiBrowserPureModules is omitted",
    linted(withPureModuleOptions(shellProject(BROWSER_FILES)), (diags) => {
      expect(hitsFrom(diags, RULE)).toEqual({
        "apps/api/src/total.ts": 1,
        "apps/web/src/server/total.ts": 1,
      });
    }),
  );

  test(
    "checkUiBrowserPureModules: false checks the same files as the default",
    linted(
      withPureModuleOptions(shellProject(BROWSER_FILES), { checkUiBrowserPureModules: false }),
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({
          "apps/api/src/total.ts": 1,
          "apps/web/src/server/total.ts": 1,
        });
      },
    ),
  );

  test(
    "checkUiBrowserPureModules: true also checks every non-JSX browser file of a ui workspace",
    linted(withPureModuleOptions(shellProject(BROWSER_FILES), CHECK_BROWSER), (diags) => {
      expect(hitsFrom(diags, RULE)).toEqual({
        "apps/api/src/total.ts": 1,
        "apps/web/src/server/total.ts": 1,
        "apps/web/src/total.ts": 1,
        "apps/spa/src/total.ts": 1,
      });
    }),
  );

  test(
    "ambient crypto, URL, and TextEncoder leave a module pure",
    linted(
      withPureModuleOptions(
        shellProject({
          ...inSpa({
            "outbox.ts": lines(
              "export const entry = (path: string) => ({ id: crypto.randomUUID(), path });",
            ),
            "url.ts": using('new URL("https://acme.test").host'),
            "encode.ts": using('new TextEncoder().encode("a")'),
          }),
          "apps/api/src/id.ts": using("crypto.randomUUID()"),
        }),
        CHECK_BROWSER,
      ),
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({
          "apps/spa/src/outbox.ts": 1,
          "apps/spa/src/url.ts": 1,
          "apps/spa/src/encode.ts": 1,
          "apps/api/src/id.ts": 1,
        });
      },
    ),
  );

  test(
    "passes browser adapters, bundled assets, and browser globals, directly or through a relative module, but not their types or names that only look alike",
    linted(
      withPureModuleOptions(
        shellProject(
          inSpa({
            "sqlite.ts": lines(
              'import * as SQLite from "@effect/wa-sqlite";',
              'import wasm from "@effect/wa-sqlite/dist/wa-sqlite.wasm" with { type: "file" };',
              "export const open = () => [SQLite, wasm];",
            ),
            "scene-views.ts": importing("three", "Vector3"),
            "scene-hop.ts": wraps("./scene-views.ts"),
            "syntax.ts": importing("lowlight", "createLowlight"),
            "next.ts": importing("next/navigation"),
            "atoms.ts": importing("@effect/atom-react"),
            "effect-ui.ts": importing("effect/ui"),
            "effect-ui-module.ts": importing("effect/ui/Atom"),
            "d3-scale.ts": importing("d3-scale"),
            "editor.ts": importing("@codemirror/view"),
            "engine.ts": importing("./engine.wasm"),
            "font.ts": importing("./inter.woff2?url"),
            "icon.ts": importing("./icon.SVG?raw"),
            "theme.ts": 'import "./theme.css";\nexport const run = () => 1;\n',
            "codec.ts": lines(
              'import codec from "./codec.bin" with { type: "bytes" };',
              "export const run = () => codec;",
            ),
            "compile.ts": using("WebAssembly.Module"),
            "observe.ts": using("new ResizeObserver(() => undefined)"),
            "parse.ts": using("new DOMParser()"),
            "typed-three.ts": lines(
              'import type { Vector3 } from "three";',
              "export const x = (v: Vector3) => [v];",
            ),
            "typed-asset.ts": lines(
              'import type { Icon } from "./icon.svg";',
              "export const x = (v: Icon) => [v];",
            ),
            "json.ts": lines(
              'import data from "./data.json" with { type: "json" };',
              "export const run = () => data;",
            ),
            "lookalike.ts": importing("three-math"),
            "svg-name.ts": importing("./icon.svg.ts"),
            "local-image.ts": "export const run = (Image: string) => Image;\n",
          }),
        ),
        CHECK_BROWSER,
      ),
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({
          "apps/spa/src/typed-three.ts": 1,
          "apps/spa/src/typed-asset.ts": 1,
          "apps/spa/src/json.ts": 1,
          "apps/spa/src/lookalike.ts": 1,
          "apps/spa/src/svg-name.ts": 1,
          "apps/spa/src/local-image.ts": 1,
        });
      },
    ),
  );

  const custom = inSpa({
    "webgl.ts": importing("my-webgl-kit/scene"),
    "charts.ts": importing("@viz/charts"),
    "typed.ts": lines(
      'import type { Chart } from "@viz/charts";',
      "export const x = (v: Chart) => [v];",
    ),
    "other.ts": importing("tiny-math"),
  });

  test(
    "browserPackages adds package patterns whose value imports count as browser adapters",
    linted(
      withPureModuleOptions(shellProject(custom), {
        ...CHECK_BROWSER,
        browserPackages: ["my-webgl-kit", "@viz/*"],
      }),
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({
          "apps/spa/src/typed.ts": 1,
          "apps/spa/src/other.ts": 1,
        });
      },
    ),
  );

  test(
    "without browserPackages the same imports leave the modules pure",
    linted(withPureModuleOptions(shellProject(custom), CHECK_BROWSER), (diags) => {
      expect(hitsFrom(diags, RULE)).toEqual({
        "apps/spa/src/webgl.ts": 1,
        "apps/spa/src/charts.ts": 1,
        "apps/spa/src/typed.ts": 1,
        "apps/spa/src/other.ts": 1,
      });
    }),
  );

  test(
    "passes DOM and React type adapters in ui workspaces while keeping shadowed names and service files pure",
    linted(
      withPureModuleOptions(
        shellProject({
          ...inSpa({
            "scroll.ts": lines(
              "export function scroll(list: HTMLElement): boolean {",
              "  list.scrollTop += 1;",
              "  return list.scrollTop > 0;",
              "}",
            ),
            "audio-events.ts": lines(
              'import type { ComponentProps } from "react";',
              'export function audioEvents(): ComponentProps<"audio"> {',
              "  return { onPause: () => undefined };",
              "}",
            ),
            "mouse.ts": "export const pos = (e: React.MouseEvent): number => e.clientX;\n",
            "local-element.ts": lines(
              "type Element = { readonly id: string };",
              "export const id = (el: Element): string => el.id;",
            ),
            "generic-element.ts": "export const first = <Element>(el: Element): Element => el;\n",
            "unused-react-type.ts": lines(
              'import type { ComponentProps } from "react";',
              "export const add = (a: number, b: number): number => a + b;",
            ),
          }),
          "apps/api/src/dom-type.ts":
            "export const width = (el: HTMLElement): number => el.clientWidth;\n",
        }),
        CHECK_BROWSER,
      ),
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({
          "apps/spa/src/local-element.ts": 1,
          "apps/spa/src/generic-element.ts": 1,
          "apps/spa/src/unused-react-type.ts": 1,
          "apps/api/src/dom-type.ts": 1,
        });
      },
    ),
  );
});

describe("no-pure-modules-in-shell", () => {
  test(
    "flags a service file or ui server file that exports functions and reaches nothing, once, on every export form, and skips JSX, tests, testkits, and, with checkUiBrowserPureModules: false, browser files",
    linted(
      shellProject(
        {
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
        },
        { checkUiBrowserPureModules: false },
      ),
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({
          "apps/api/src/policy.ts": 1,
          "apps/api/src/anonymous.mts": 1,
          "apps/api/src/shadow.ts": 1,
          "apps/web/src/server/total.ts": 1,
        });
        expect(messageOf(diags, RULE, "apps/api/src/policy.ts")).toBe(
          "apps/api/src/policy.ts is a pure module in @acme/api (service): it exports `renamed`, `hidden`, `first`, `local` and reaches no I/O, Effect service, platform package, runtime global, or UI, so no oracle can own it here. [care] First fold a helper that one file uses into that file as a private function, when it is wiring, a CLI flag, or a label or predicate of one component. Move only what remains, by concern: a business rule to a domain package; observability or PII scrubbing, HTTP rate limits or caches, retries, polling, or sweeps, and token signing to a platform package, with serviceOnly when only services use it; a contract or pure rule that two or more workspaces use, or that browser code needs, to a shared package. Never move observability scrubbing, CLI flags, or single-component UI copy into a domain or shared (*-contracts) package. (run `starship explain starship/no-pure-modules-in-shell`) Do not add an unused import or global to make the module look like a shell. Tests guard this package: move the module cleanly and re-run `starship check`.",
        );
        expect(messageOf(diags, RULE, "apps/api/src/anonymous.mts")).toContain(
          "it exports `default`",
        );
      },
    ),
  );

  test(
    "checkUiBrowserPureModules extends the check to every non-JSX file of a ui workspace",
    linted(
      shellProject(
        {
          "apps/web/src/total.ts": PURE,
          "apps/web/src/view.tsx": PURE,
          "apps/spa/src/total.ts": PURE,
        },
        { checkUiBrowserPureModules: true },
      ),
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({
          "apps/web/src/total.ts": 1,
          "apps/spa/src/total.ts": 1,
        });
      },
    ),
  );

  test(
    "passes a file without exported functions",
    linted(
      shellProject(
        inApi({
          "constants.ts": lines(
            "export const RETRIES = 3;",
            "export const NAMES = ['a'].map((x) => x);",
            "export const LIMITS = { retries: RETRIES, nested: { names: NAMES } };",
            "declare const pipe: <A, B>(a: A, f: (a: A) => B) => B;",
            "export const PIPED = pipe(1, (x) => x + 1);",
            "declare const keyBy: <A>(rows: ReadonlyArray<A>, f: (row: A) => string) => Record<string, A>;",
            'export const BY_ID = keyBy([{ id: "a" }], (row) => row.id);',
            "export const RUN = ((x: number) => x)(1);",
          ),
          "tool.config.ts": lines(
            'import { defineConfig } from "tool";',
            "export default defineConfig(() => ({ port: 1 }));",
          ),
          "schema.ts": lines(
            'import { Schema } from "effect";',
            'import { makeFilter } from "effect/Schema";',
            "export const Id = Schema.String;",
            "export const NonEmpty = makeFilter((s: string) => s.length > 0);",
            "export type Id = typeof Id.Type;",
          ),
          "class.ts": "export class Box {\n  open(): number {\n    return 1;\n  }\n}\n",
          "local.ts": "const add = (a: number): number => a;\nexport const two = add(2);\n",
          "reexport.ts": 'export { total } from "@acme/orders";\nexport * from "@acme/orders";\n',
          "types.d.mts": "export declare const x: () => number;\n",
        }),
      ),
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({});
      },
    ),
  );

  test(
    "passes a file with any import, global, or syntax that belongs to a shell",
    linted(
      shellProject(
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
          "xhr.ts": using("new XMLHttpRequest()"),
          "xhr-global.ts": using("new window.XMLHttpRequest()"),
          "socket-pair.ts": using("new WebSocketPair()"),
          "rewriter.ts": using("new HTMLRewriter()"),
          "readable.ts": using("new ReadableStream()"),
          "writable.ts": using("new WritableStream()"),
          "transform.ts": using("new TransformStream()"),
          "self.ts": using("self.name"),
          "meta-env.ts": using("import.meta.env.MODE"),
          "meta-env-parts.ts": "const { env } = import.meta;\nexport const run = () => env;\n",
          "async-binding.ts": lines(
            "type Env = { readonly DB: { run(sql: string): Promise<number> } };",
            'export const run = async (env: Env) => env.DB.run("select 1");',
          ),
          "await.ts": "const ready = await Promise.resolve(1);\nexport const run = () => ready;\n",
          "for-await.ts": lines(
            "const seen: Array<number> = [];",
            "for await (const item of [Promise.resolve(1)]) {",
            "  seen.push(item);",
            "}",
            "export const run = () => seen;",
          ),
          "bare-crypto.ts": importing("crypto", "createHash"),
          "bare-path.ts": importing("path", "join"),
          "bare-subpath.ts": importing("fs/promises", "readFile"),
          ...Record.fromEntries(
            Array.flatMap(
              ["Stream", "Queue", "PubSub", "Deferred", "Fiber", "Ref", "Scope", "SynchronizedRef"],
              (name) => [
                [`effect-${name}.ts`, importing("effect", name)],
                [`effect-module-${name}.ts`, importing(`effect/${name}`)],
              ],
            ),
          ),
          "typeof.ts": using('typeof window === "undefined"'),
          "generator.ts": "export function* run() {\n  yield* [1];\n}\n",
          "durable.ts":
            "declare const DurableObject: new () => object;\nexport class Room extends DurableObject {}\nexport const run = () => 1;\n",
          "handler.ts":
            "export const run = () => 1;\nconst worker = { queue: () => run() };\nexport default worker;\n",
          "handler-inline.ts": "export const run = () => 1;\nexport default { scheduled() {} };\n",
        }),
      ),
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({});
      },
    ),
  );

  test(
    "flags functions exported inside object literals and wrapped calls, and names each one",
    linted(
      shellProject(
        inApi({
          "object.ts": lines(
            "const cap = (x: number): number => x;",
            "const rules = { cap, limit: 3, deep: { decide(x: number) { return x; } } } as const;",
            "export { rules as policy };",
            "export const frozen = Object.freeze({ decide: (x: number) => x });",
          ),
          "wrapped.ts": lines(
            'import { memo } from "tiny-memo";',
            'import * as tools from "tiny-tools";',
            "const score = (x: number): number => x;",
            "export const inline = memo((x: number) => x);",
            "export const named = memo(score);",
            "export const member = tools.memoize(function (x: number) { return x; });",
          ),
          "default.ts": "export default { decide: (x: number) => x };\n",
          "alias.ts": "const a = (x: number): number => x;\nconst b = a;\nexport { b };\n",
        }),
      ),
      (diags) => {
        const names = (file: string): string | undefined => {
          const message = messageOf(diags, RULE, `apps/api/src/${file}`);
          return message === undefined
            ? undefined
            : Option.getOrUndefined(String.match(/it exports (.*?) and reaches/)(message))?.[1];
        };
        expect(names("object.ts")).toBe("`policy.cap`, `policy.deep.decide`, `frozen.decide`");
        expect(names("wrapped.ts")).toBe("`inline`, `named`, `member`");
        expect(names("default.ts")).toBe("`default.decide`");
        expect(names("alias.ts")).toBe("`b`");
      },
    ),
  );

  test(
    "passes a module that composes two isolated packages, itself or with a relative module, and flags one that uses a single package or a type of the second",
    linted(
      {
        config: starshipConfig({
          workspaces: {
            packages: {
              "@acme/api": { kind: "service" },
              "@acme/orders": { kind: "domain" },
              "@acme/pay": { kind: "vendor" },
              "@acme/model": { kind: "shared" },
            },
          },
          packs: [{ pack: "core" }, { pack: "thinShell" }],
        }),
        files: {
          "package.json": ROOT("packages/*", "apps/*"),
          "tsconfig.json": TSCONFIG,
          "apps/api/package.json": pkg("@acme/api"),
          "packages/orders/package.json": pkg("@acme/orders"),
          "packages/pay/package.json": pkg("@acme/pay"),
          "packages/model/package.json": pkg("@acme/model"),
          ...inApi({
            "two.ts": both('import { pay } from "@acme/pay";\nexport const p = pay;'),
            "relative.ts": both('import { pay } from "./pay.ts";\nexport const p = pay;'),
            "pay.ts": 'import { pay as raw } from "@acme/pay";\nexport const pay = raw;\n',
            "one.ts": both(""),
            "typed.ts": both('import type { Pay } from "@acme/pay";\nexport type P = Pay;'),
            "shared.ts": both('import { m } from "@acme/model";\nexport const p = m;'),
          }),
        },
      },
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({
          "apps/api/src/one.ts": 1,
          "apps/api/src/typed.ts": 1,
          "apps/api/src/shared.ts": 1,
        });
      },
    ),
  );

  test(
    "follows the workspace's own package name and its # subpath imports to a shell signal, and stops at pure or unknown targets",
    linted(
      shellProject({
        "apps/api/package.json": pkg("@acme/api", {
          exports: { "./env": "./src/env.ts", "./pure/*": { default: "./src/pure/*.ts" } },
          imports: {
            "#env": { worker: "./dist/env.js", default: "./src/env.ts" },
            "#lib/*": "./src/pure/*.ts",
            "#hash": "node:crypto",
            "#edge": "@acme/edge",
            "#money": "@acme/model",
          },
        }),
        ...inApi({
          "env.ts": 'import { env } from "cloudflare:workers";\nexport const use = env;\n',
          "pure/sum.ts": "export const use = 1;\n",
          "self.ts": wraps("@acme/api/env"),
          "self-pure.ts": wraps("@acme/api/pure/sum"),
          "self-unknown.ts": wraps("@acme/api/gone"),
          "hash-env.ts": wraps("#env"),
          "hash-builtin.ts": wraps("#hash"),
          "hash-platform.ts": wraps("#edge"),
          "hash-pure.ts": wraps("#lib/sum"),
          "hash-shared.ts": wraps("#money"),
          "hash-unknown.ts": wraps("#gone"),
        }),
        "apps/web/src/server/hash.ts": wraps("#env"),
      }),
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({
          "apps/api/src/self-pure.ts": 1,
          "apps/api/src/self-unknown.ts": 1,
          "apps/api/src/hash-pure.ts": 1,
          "apps/api/src/hash-shared.ts": 1,
          "apps/api/src/hash-unknown.ts": 1,
          "apps/web/src/server/hash.ts": 1,
        });
      },
    ),
  );

  test(
    "counts a value import of a platform workspace as wiring, directly or through a relative module, but not a type-only one or an import of a domain or shared workspace",
    linted(
      shellProject({
        "apps/web/src/server/binding.ts": wraps("@acme/edge/web"),
        "apps/web/src/server/hop.ts": wraps("./binding.ts"),
        "apps/web/src/server/typed.ts":
          'import type { Edge } from "@acme/edge/web";\nexport const run = (edge: Edge) => [edge];\n',
        "apps/api/src/root.ts": wraps("@acme/edge"),
        "apps/api/src/lookalike.ts": wraps("@acme/edge-tools"),
        "apps/api/src/domain.ts": wraps("@acme/orders"),
        "apps/api/src/shared.ts": wraps("@acme/model"),
      }),
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({
          "apps/web/src/server/typed.ts": 1,
          "apps/api/src/lookalike.ts": 1,
          "apps/api/src/domain.ts": 1,
          "apps/api/src/shared.ts": 1,
        });
      },
    ),
  );

  test(
    "counts a value import of a ui library as UI, and holds the library itself to the pure-module ban and the ui complexity cap",
    linted(
      shellProject(
        {
          "apps/spa/src/dialog.ts": wraps("@acme/kit/dialog"),
          "apps/spa/src/lookalike.ts": wraps("@acme/kit-tools"),
          "apps/spa/src/typed.ts":
            'import type { Dialog } from "@acme/kit";\nexport const run = (dialog: Dialog) => [dialog];\n',
          "packages/kit/src/focus.ts": wraps("react"),
          "packages/kit/src/price.ts": "export const price = (cents: number) => cents / 100;\n",
          "packages/kit/src/pick.ts": lines(
            'import { useRef } from "react";',
            `export const pick = (MODE: number) => [useRef, ${rungs(4)}];`,
          ),
        },
        CHECK_BROWSER,
      ),
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({
          "apps/spa/src/lookalike.ts": 1,
          "apps/spa/src/typed.ts": 1,
          "packages/kit/src/price.ts": 1,
        });
        expect(messageOf(diags, "starship(thin-shell)", "packages/kit/src/pick.ts")).toContain(
          "over its thin-shell ui cap of 8",
        );
      },
    ),
  );

  test(
    "follows relative value imports through the workspace, survives an import cycle, and ignores type-only imports and other workspaces",
    linted(
      shellProject({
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
      }),
      (diags) => {
        expect(hitsFrom(diags, RULE)).toEqual({
          "apps/api/src/loop-a.ts": 1,
          "apps/api/src/loop-b.ts": 1,
          "apps/api/src/typed.ts": 1,
          "apps/api/src/missing.ts": 1,
          "apps/api/src/foreign.ts": 1,
        });
      },
    ),
  );
});
