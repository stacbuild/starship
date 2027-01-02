import { Array, Order, Record, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pack, StarshipConfig, StarshipKind } from "../core/index.ts";
import {
  CORE_RULE_META,
  EFFECT_HYBRID_RULES,
  EFFECT_STRICT_RULES,
  Starship,
} from "../core/index.ts";
import { effectDiagnostics, json, makeEffectRepo, PRESETS } from "./effect-tsgo.testkit.ts";
import type { TsconfigFinding } from "./index.ts";
import { checkTsconfigs, typecheckProjects } from "./index.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRepo(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-tsconfig-check-"));
  dirs.push(dir);
  for (const [rel, content] of Record.toEntries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

const FLOOR = json({
  compilerOptions: {
    strict: true,
    noUncheckedIndexedAccess: true,
    exactOptionalPropertyTypes: true,
    verbatimModuleSyntax: true,
    isolatedModules: true,
    noImplicitOverride: true,
    noFallthroughCasesInSwitch: true,
  },
});

const severities = (rules: ReadonlyArray<string>): Record<string, string> =>
  Record.fromEntries(Array.map(rules, (rule) => [rule, "error"]));

const EFFECT_HYBRID_PLUGIN = {
  plugins: [
    {
      name: "@effect/language-service",
      diagnostics: true,
      includeSuggestionsInTsc: true,
      ignoreEffectErrorsInTscExitCode: false,
      ignoreEffectWarningsInTscExitCode: false,
      ignoreEffectSuggestionsInTscExitCode: false,
      diagnosticSeverity: severities(EFFECT_HYBRID_RULES),
    },
  ],
};

const EFFECT_STRICT_PLUGIN = {
  plugins: [
    {
      name: "@effect/language-service",
      diagnostics: true,
      includeSuggestionsInTsc: true,
      ignoreEffectErrorsInTscExitCode: false,
      ignoreEffectWarningsInTscExitCode: false,
      ignoreEffectSuggestionsInTscExitCode: false,
      diagnosticSeverity: severities(EFFECT_STRICT_RULES),
    },
  ],
};

const ROOT = json({ name: "root", private: true, workspaces: ["packages/*"] });

const configOf = (
  names: ReadonlyArray<string>,
  packs: ReadonlyArray<Pack> = [Starship.core()],
  kinds: Readonly<Record<string, StarshipKind>> = {},
): StarshipConfig =>
  Starship.define({
    workspaces: {
      packages: Record.fromEntries(
        Array.map(names, (name) => [name, { kind: kinds[name] ?? "tooling" }]),
      ),
    },
    packs: [...packs],
  });

const pkg = (name: string): string => json({ name });

function rulesOf(findings: ReadonlyArray<TsconfigFinding>): ReadonlyArray<string> {
  return Array.map(findings, (finding) => `${finding.rule} ${finding.file}`);
}

const extendingLegacy = (preset: string): string =>
  json({ extends: ["../../tsconfig/function.json", join(PRESETS, preset)] });

const relaxing = (
  include: ReadonlyArray<string>,
  rule: string,
  preset = "effect.base.json",
): string =>
  json({
    extends: join(PRESETS, preset),
    compilerOptions: {
      plugins: [
        {
          name: "@effect/language-service",
          overrides: [{ include, options: { diagnosticSeverity: { [rule]: "off" } } }],
        },
      ],
    },
  });

describe("checkTsconfigs", () => {
  test("checks every tsconfig.json and tsconfig.*.json of a declared workspace, nested ones included", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "floor.json": FLOOR,
      "packages/app/package.json": pkg("@x/app"),
      "packages/app/tsconfig.json": json({ extends: "../../floor.json" }),
      "packages/app/tsconfig.build.json": json({ extends: "./tsconfig.json" }),
      "packages/app/src/core/tsconfig.json": json({ extends: "../../tsconfig.json" }),
      "packages/app/src/index.ts": "export {};\n",
      "packages/app/strict.json": json({ compilerOptions: { strict: false } }),
    });

    const report = checkTsconfigs(repo, configOf(["@x/app"]));
    expect(report.findings).toEqual([]);
    expect(report.checked).toEqual([
      "packages/app/src/core/tsconfig.json",
      "packages/app/tsconfig.build.json",
      "packages/app/tsconfig.json",
    ]);
  });

  test("reports a strict sub-flag weakened to false, naming the value and the file that set it", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "floor.json": FLOOR,
      "packages/app/package.json": pkg("@x/app"),
      "packages/app/tsconfig.json": json({
        extends: "../../floor.json",
        compilerOptions: { strictNullChecks: false, noImplicitAny: true },
      }),
    });

    expect(checkTsconfigs(repo, configOf(["@x/app"])).findings).toEqual([
      {
        level: "fail",
        rule: "starship/tsconfig-floor",
        file: "packages/app/tsconfig.json",
        detail:
          "packages/app/tsconfig.json: strictNullChecks resolves to false, set in packages/app/tsconfig.json; strict mode requires it on",
        meta: CORE_RULE_META["starship/tsconfig-floor"],
      },
    ]);
  });

  test("reports an unset or false floor flag unless Starship.tsconfig({ relax }) lists it", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "floor.json": FLOOR,
      "packages/app/package.json": pkg("@x/app"),
      "packages/app/tsconfig.json": json({
        extends: "../../floor.json",
        compilerOptions: { noUncheckedIndexedAccess: false },
      }),
      "packages/bare/package.json": pkg("@x/bare"),
      "packages/bare/tsconfig.json": json({ compilerOptions: {} }),
    });

    const strict = checkTsconfigs(repo, configOf(["@x/app"]));
    expect(Array.map(strict.findings, (finding) => finding.detail)).toEqual([
      "packages/app/tsconfig.json: noUncheckedIndexedAccess resolves to false, set in packages/app/tsconfig.json; the floor requires true",
    ]);
    const relaxed = checkTsconfigs(
      repo,
      configOf(
        ["@x/app"],
        [Starship.core(), Starship.tsconfig({ relax: ["noUncheckedIndexedAccess"] })],
      ),
    );
    expect(relaxed.findings).toEqual([]);
    const bare = checkTsconfigs(repo, configOf(["@x/bare"]));
    expect(bare.findings).toHaveLength(7);
    expect(bare.findings[0]?.detail).toBe(
      "packages/bare/tsconfig.json: strict is unset; the floor requires true",
    );
  });

  test("reports a workspace with TypeScript and no tsconfig.json, skipping nested workspaces and undeclared ones", () => {
    const repo = makeRepo({
      "package.json": json({ name: "root", workspaces: ["packages/*", "packages/*/nested"] }),
      "packages/app/package.json": pkg("@x/app"),
      "packages/app/src/index.ts": "export {};\n",
      "packages/docs/package.json": pkg("@x/docs"),
      "packages/docs/README.md": "# docs\n",
      "packages/outer/package.json": pkg("@x/outer"),
      "packages/outer/nested/package.json": pkg("@x/nested"),
      "packages/outer/nested/src/index.ts": "export {};\n",
      "packages/free/package.json": pkg("@x/free"),
      "packages/free/index.ts": "export {};\n",
    });

    const report = checkTsconfigs(repo, configOf(["@x/app", "@x/docs", "@x/outer"]));
    expect(rulesOf(report.findings)).toEqual([
      "starship/tsconfig-missing packages/app/tsconfig.json",
    ]);
    expect(report.findings[0]?.detail).toBe(
      "@x/app holds TypeScript files but has no packages/app/tsconfig.json",
    );
  });

  test("skips solution-style tsconfigs (files: [] with no include) while still checking referenced configs", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "floor.json": FLOOR,
      "packages/web/package.json": pkg("@x/web"),
      "packages/web/src/main.ts": "export const x = 1;\n",
      "packages/web/tsconfig.json": json({
        files: [],
        references: [{ path: "./tsconfig.app.json" }],
      }),
      "packages/web/tsconfig.app.json": json({
        extends: "../../floor.json",
        include: ["src"],
      }),
    });

    const report = checkTsconfigs(repo, configOf(["@x/web"]));
    expect(report.findings).toEqual([]);
    expect(report.checked).toEqual(["packages/web/tsconfig.app.json"]);
  });

  test("skips tsconfigs and TypeScript files that Starship.tsconfig({ exclude }) names", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "floor.json": FLOOR,
      "packages/app/package.json": pkg("@x/app"),
      "packages/app/tsconfig.json": json({ extends: "../../floor.json" }),
      "packages/app/legacy/tsconfig.json": json({ compilerOptions: { strict: false } }),
      "packages/gen/package.json": pkg("@x/gen"),
      "packages/gen/out/types.ts": "export {};\n",
    });

    const config = configOf(
      ["@x/app", "@x/gen"],
      [
        Starship.core(),
        Starship.tsconfig({ exclude: ["packages/app/legacy", "packages/gen/out/**"] }),
      ],
    );
    const report = checkTsconfigs(repo, config);
    expect(report.findings).toEqual([]);
    expect(report.checked).toEqual(["packages/app/tsconfig.json"]);
  });

  test("with Starship.effect(), enforces strict Effect plugin rules by workspace kind and blocks bypasses", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "floor.json": FLOOR,
      "effect-hybrid.json": json({
        extends: "./floor.json",
        compilerOptions: EFFECT_HYBRID_PLUGIN,
      }),
      "effect-strict.json": json({
        extends: "./floor.json",
        compilerOptions: EFFECT_STRICT_PLUGIN,
      }),
      "packages/plain/package.json": pkg("@x/plain"),
      "packages/plain/tsconfig.json": json({ extends: "../../floor.json" }),
      "packages/tool/package.json": pkg("@x/tool"),
      "packages/tool/tsconfig.json": json({ extends: "../../effect-hybrid.json" }),
      "packages/ui/package.json": pkg("@x/ui"),
      "packages/ui/tsconfig.json": json({ extends: "../../effect-hybrid.json" }),
      "packages/api/package.json": pkg("@x/api"),
      "packages/api/tsconfig.json": json({ extends: "../../effect-strict.json" }),
      "packages/bad-api/package.json": pkg("@x/bad-api"),
      "packages/bad-api/tsconfig.json": json({ extends: "../../effect-hybrid.json" }),
      "packages/disabled/package.json": pkg("@x/disabled"),
      "packages/disabled/tsconfig.json": json({
        extends: "../../effect-strict.json",
        compilerOptions: {
          plugins: [{ name: "@effect/language-service", diagnostics: false }],
        },
      }),
      "packages/weak-override/package.json": pkg("@x/weak-override"),
      "packages/weak-override/tsconfig.json": json({
        extends: "../../effect-strict.json",
        compilerOptions: {
          plugins: [
            {
              name: "@effect/language-service",
              overrides: [
                {
                  include: ["src/**"],
                  options: { diagnosticSeverity: { floatingEffect: "off" } },
                },
              ],
            },
          ],
        },
      }),
    });
    const names = [
      "@x/plain",
      "@x/tool",
      "@x/ui",
      "@x/api",
      "@x/bad-api",
      "@x/disabled",
      "@x/weak-override",
    ];
    const kinds: Readonly<Record<string, StarshipKind>> = {
      "@x/plain": "tooling",
      "@x/tool": "tooling",
      "@x/ui": "ui",
      "@x/api": "service",
      "@x/bad-api": "service",
      "@x/disabled": "service",
      "@x/weak-override": "service",
    };

    expect(checkTsconfigs(repo, configOf(names, [Starship.core()], kinds)).findings).toEqual([]);
    const report = checkTsconfigs(
      repo,
      configOf(names, [Starship.core(), Starship.effect()], kinds),
    );
    expect(rulesOf(report.findings)).toEqual([
      "starship/tsconfig-effect-plugin packages/bad-api/tsconfig.json",
      "starship/tsconfig-effect-plugin packages/disabled/tsconfig.json",
      "starship/tsconfig-effect-plugin packages/plain/tsconfig.json",
      "starship/tsconfig-effect-plugin packages/weak-override/tsconfig.json",
    ]);
  });

  test("shipped effect.json and effect.hybrid.json presets satisfy their respective workspace kinds", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "packages/api/package.json": pkg("@x/api"),
      "packages/api/tsconfig.json": json({
        extends: join(process.cwd(), "tsconfig/effect.json"),
      }),
      "packages/ui/package.json": pkg("@x/ui"),
      "packages/ui/tsconfig.json": json({
        extends: join(process.cwd(), "tsconfig/effect.hybrid.json"),
      }),
      "packages/domain-hybrid/package.json": pkg("@x/domain-hybrid"),
      "packages/domain-hybrid/tsconfig.json": json({
        extends: join(process.cwd(), "tsconfig/effect.hybrid.json"),
      }),
    });
    const report = checkTsconfigs(
      repo,
      configOf(["@x/api", "@x/ui", "@x/domain-hybrid"], [Starship.core(), Starship.effect()], {
        "@x/api": "service",
        "@x/ui": "ui",
        "@x/domain-hybrid": "domain",
      }),
    );
    expect(rulesOf(report.findings)).toEqual([
      "starship/tsconfig-effect-plugin packages/domain-hybrid/tsconfig.json",
    ]);
  });

  test("judges a legacy sibling's overrides the way effect-tsgo applies them", () => {
    const legacy = json({
      compilerOptions: {
        plugins: [
          {
            name: "@effect/language-service",
            overrides: [
              {
                include: ["../tools/env/**/*.ts"],
                options: { diagnosticSeverity: { processEnv: "off", strictEffectProvide: "off" } },
              },
            ],
          },
        ],
      },
    });
    const repo = makeRepo({
      "package.json": ROOT,
      "tsconfig/function.json": legacy,
      "packages/api/package.json": pkg("@x/api"),
      "packages/api/tsconfig.json": extendingLegacy("effect.json"),
      "packages/tool/package.json": pkg("@x/tool"),
      "packages/tool/tsconfig.json": extendingLegacy("effect.hybrid.json"),
    });
    const report = checkTsconfigs(
      repo,
      configOf(["@x/api", "@x/tool"], [Starship.core(), Starship.effect()], {
        "@x/api": "service",
      }),
    );
    expect(Array.map(report.findings, ({ detail }) => detail)).toEqual([
      `packages/tool/tsconfig.json: plugins (set in ${join(PRESETS, "effect.hybrid.json")}): @effect/language-service overrides weakens required rule strictEffectProvide`,
    ]);
  });

  test("lets a workspace add test-only overrides for the two rules tests may break, and no others", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "packages/ok/package.json": pkg("@x/ok"),
      "packages/ok/tsconfig.json": relaxing(["test/**/*.test.mts"], "asyncFunction"),
      "packages/rule/package.json": pkg("@x/rule"),
      "packages/rule/tsconfig.json": relaxing(["**/*.test.ts"], "floatingEffect"),
      "packages/wide/package.json": pkg("@x/wide"),
      "packages/wide/tsconfig.json": relaxing(["**/*.test.ts", "src/**"], "asyncFunction"),
    });
    const names = ["@x/ok", "@x/rule", "@x/wide"];
    const report = checkTsconfigs(
      repo,
      configOf(
        names,
        [Starship.core(), Starship.effect()],
        Record.fromEntries(Array.map(names, (name): [string, StarshipKind] => [name, "service"])),
      ),
    );
    expect(rulesOf(report.findings)).toEqual([
      "starship/tsconfig-effect-plugin packages/rule/tsconfig.json",
      "starship/tsconfig-effect-plugin packages/wide/tsconfig.json",
    ]);
  });

  test("accepts the page-script overrides that effect.base.json and effect.hybrid.json ship", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "packages/api/package.json": pkg("@x/api"),
      "packages/api/tsconfig.json": json({ extends: join(PRESETS, "effect.base.json") }),
      "packages/tool/package.json": pkg("@x/tool"),
      "packages/tool/tsconfig.json": json({ extends: join(PRESETS, "effect.hybrid.json") }),
    });
    const report = checkTsconfigs(
      repo,
      configOf(["@x/api", "@x/tool"], [Starship.core(), Starship.effect()], {
        "@x/api": "platform",
      }),
    );
    expect(report).toEqual({
      checked: ["packages/api/tsconfig.json", "packages/tool/tsconfig.json"],
      findings: [],
    });
  });

  test("lets a page-script override relax the browser rules, and no other rule or file", () => {
    const pageScript = ["src/**/*.page-script.ts"];
    const cases: Readonly<Record<string, string>> = {
      fetch: relaxing(pageScript, "globalFetch"),
      promise: relaxing(["**/*.page-script.mts", "**/*.page-script.cts"], "newPromise"),
      builtin: relaxing(pageScript, "nodeBuiltinImport"),
      env: relaxing(pageScript, "processEnv"),
      booleans: relaxing(pageScript, "strictBooleanExpressions"),
      errors: relaxing(pageScript, "extendsNativeError"),
      mixed: relaxing([...pageScript, "src/foo.ts"], "globalFetch"),
      tests: relaxing(["**/*.test.ts"], "globalFetch"),
    };
    const repo = makeRepo({
      "package.json": ROOT,
      ...Record.fromEntries(
        Array.flatMap(Record.toEntries(cases), ([name, tsconfig]): Array<[string, string]> => [
          [`packages/${name}/package.json`, pkg(`@x/${name}`)],
          [`packages/${name}/tsconfig.json`, tsconfig],
        ]),
      ),
      "packages/hybrid/package.json": pkg("@x/hybrid"),
      "packages/hybrid/tsconfig.json": relaxing(
        pageScript,
        "strictBooleanExpressions",
        "effect.hybrid.json",
      ),
    });
    const strict = Array.map(Record.keys(cases), (name) => `@x/${name}`);
    const report = checkTsconfigs(
      repo,
      configOf(
        [...strict, "@x/hybrid"],
        [Starship.core(), Starship.effect()],
        Record.fromEntries(Array.map(strict, (name): [string, StarshipKind] => [name, "platform"])),
      ),
    );
    expect(
      Record.fromEntries(
        Array.map(report.findings, ({ file, detail }): [string, string | undefined] => [
          file ?? "",
          String.split(detail, "overrides weakens required rule ")[1],
        ]),
      ),
    ).toEqual({
      "packages/booleans/tsconfig.json": "strictBooleanExpressions",
      "packages/builtin/tsconfig.json": "nodeBuiltinImport",
      "packages/env/tsconfig.json": "processEnv",
      "packages/errors/tsconfig.json": "extendsNativeError",
      "packages/hybrid/tsconfig.json": "strictBooleanExpressions",
      "packages/mixed/tsconfig.json": "globalFetch",
      "packages/tests/tsconfig.json": "globalFetch",
    });
  });

  test("reads only the files it is given, and reports an unresolvable extends", () => {
    const repo = makeRepo({
      "package.json": ROOT,
      "packages/app/package.json": pkg("@x/app"),
      "packages/app/tsconfig.json": json({ extends: "@acme/tsconfig/base.json" }),
      "packages/app/tsconfig.test.json": json({ extends: "./tsconfig.json" }),
    });
    const config = configOf(["@x/app"]);

    expect(rulesOf(checkTsconfigs(repo, config).findings)).toEqual([
      "starship/tsconfig-unresolved packages/app/tsconfig.json",
      "starship/tsconfig-unresolved packages/app/tsconfig.test.json",
    ]);
    const given = checkTsconfigs(repo, config, {
      files: ["packages/app/package.json", "packages/app/tsconfig.test.json"],
    });
    expect(given.checked).toEqual(["packages/app/tsconfig.test.json"]);
    expect(given.findings[0]?.detail).toBe(
      'packages/app/tsconfig.test.json: packages/app/tsconfig.json extends "@acme/tsconfig/base.json", which does not resolve',
    );
  });

  test("skips node_modules/ in a single-package git repository that does not ignore it", () => {
    const repo = makeRepo({
      ".gitignore": "dist\n",
      "package.json": pkg("@x/app"),
      "tsconfig.json": FLOOR,
      "src/index.ts": "export {};\n",
      "node_modules/some-pkg/tsconfig.json": json({ extends: "../missing.json" }),
      "vendored/node_modules/some-pkg/tsconfig.json": json({ extends: "../missing.json" }),
    });
    expect(Bun.spawnSync(["git", "init", "--quiet"], { cwd: repo }).exitCode).toBe(0);

    const config = configOf(["@x/app"]);
    expect(checkTsconfigs(repo, config)).toEqual({ checked: ["tsconfig.json"], findings: [] });
    expect(typecheckProjects(repo, config)).toEqual(["tsconfig.json"]);
  });
});

const PROBE = Array.join(
  [
    'import { Context, Effect, Layer } from "effect";',
    'export class Port extends Context.Service<Port, { readonly n: number }>()("probe/Port") {}',
    "const live = Layer.effect(Port, Effect.map(Effect.succeed(1), (n) => ({ n })));",
    "export const provided = Effect.provide(Effect.map(Port, ({ n }) => n), live);",
    "export const later = async () => 1;",
    "export const floating = () => {",
    "  Effect.succeed(1);",
    "};",
    'export const mapped = Effect.fail("a").pipe(Effect.catch((e) => Effect.fail(`${e}!`)));',
    "export const doubled = [1, 2].map((n) => n * 2);",
    "",
  ],
  "\n",
);

const PRODUCTION_FILES = ["src/orders.ts", "src/test.ts", "src/view.tsx"];

const TEST_FILES = [
  "src/orders.contract.test.ts",
  "src/orders.oracle.test.ts",
  "src/orders.test.ts",
  "src/orders.testkit.ts",
  "src/panel.test.tsx",
  "src/panel.testkit.tsx",
];

const KEPT_RULES = [
  "catchAllToMapError",
  "deterministicKeys",
  "floatingEffect",
  "preferEffectArray",
];

const UNSTABLE_ALLOWED = Array.join(
  [
    'import { Effect } from "effect";',
    'import { Jwt } from "effect/jose";',
    'import { SqlClient, SqlConnection, SqlError } from "effect/sql";',
    'import { PgClient } from "@effect/sql-pg";',
    "export const reported = Effect.withErrorReporting(Effect.succeed(1));",
    "export const modules = [Jwt, SqlClient, SqlConnection, SqlError.SqlError, PgClient];",
    "",
  ],
  "\n",
);

const UNSTABLE_BANNED = Array.join(
  [
    'import { Rpc } from "effect/rpc";',
    'import { thing } from "@acme/unstable";',
    "export const modules = [Rpc.make, thing];",
    "",
  ],
  "\n",
);

const unstablePackage = (name: string, constant: string): Readonly<Record<string, string>> => ({
  [`node_modules/${name}/package.json`]: json({ name, version: "1.0.0", types: "./index.d.ts" }),
  [`node_modules/${name}/index.d.ts`]: `/** @stability unstable */\nexport declare const ${constant}: number;\n`,
});

const INSTALLS = [
  "node_modules/@stacbuild/starship",
  "node_modules/.bun/@stacbuild+starship@1.0.0/node_modules/@stacbuild/starship",
];

const PRESET_RULES: ReadonlyArray<{
  readonly preset: string;
  readonly production: ReadonlyArray<string>;
}> = [
  { preset: "effect.json", production: ["asyncFunction", "strictEffectProvide"] },
  { preset: "effect.hybrid.json", production: ["strictEffectProvide"] },
];

const BROWSER_PROBE = Array.join(
  [
    'import { Context, Effect, Layer } from "effect";',
    'import { readFileSync } from "node:fs";',
    'export class Port extends Context.Service<Port, { readonly n: number }>()("probe/Port") {}',
    "const live = Layer.effect(Port, Effect.map(Effect.succeed(1), (n) => ({ n })));",
    "export const provided = Effect.provide(Effect.map(Port, ({ n }) => n), live);",
    'export const cart = () => fetch("/cart.js");',
    "export const timer = () => setTimeout(() => {}, 1);",
    "export const now = () => Date.now();",
    "export const chance = () => Math.random();",
    "export const log = () => console.log(1);",
    "export const text = (value: unknown) => JSON.stringify(value);",
    "export const id = () => crypto.randomUUID();",
    "export const pending = () => new Promise<number>(() => {});",
    "export const later = async () => 1;",
    'export const trimmed = " a ".trim();',
    "export const doubled = [1, 2].map((n) => n * 2);",
    "export const keys = Object.keys({ a: 1 });",
    "export const pushed = Effect.gen(function* () {",
    "  const out: Array<number> = [];",
    "  for (const item of [1, 2]) {",
    "    out.push(yield* Effect.succeed(item));",
    "  }",
    "  return out;",
    "});",
    "export const aborted = Effect.gen(function* () {",
    "  const controller = new AbortController();",
    "  yield* Effect.log(controller.signal.aborted);",
    "});",
    "export const file = readFileSync;",
    "export const home = process.env.HOME;",
    'export const filled = (value: string) => (value ? "yes" : "no");',
    "export class Broken extends Error {}",
    "",
  ],
  "\n",
);

const COMMONJS_PROBE = Array.join(
  [
    "const later = async () => 1;",
    "const text = (value: unknown) => JSON.stringify(value);",
    "export = { later, text };",
    "",
  ],
  "\n",
);

const AMBIENT = Array.join(
  [
    "declare const process: { readonly env: Readonly<Record<string, string | undefined>> };",
    'declare module "node:fs" {',
    "  export const readFileSync: () => string;",
    "}",
    "",
  ],
  "\n",
);

const PAGE_SCRIPT_FILES = [
  "src/cart.page-script.mts",
  "src/cart.page-script.ts",
  "src/http/deep/cart.page-script.ts",
];

const LOOKALIKE_FILES = ["src/cart-page-script.ts", "src/cart.ts", "src/view.page-script.tsx"];

const HYBRID_BROWSER_RULES = [
  "abortControllerInEffect",
  "forLoopPushToForEach",
  "globalJson",
  "preferEffectArray",
  "preferEffectRecord",
  "preferEffectString",
  "strictEffectProvide",
];

const PAGE_SCRIPT_PRESETS: ReadonlyArray<{
  readonly preset: string;
  readonly relaxed: ReadonlyArray<string>;
  readonly kept: ReadonlyArray<string>;
  readonly commonjs: ReadonlyArray<string>;
}> = [
  {
    preset: "effect.base.json",
    relaxed: [
      ...HYBRID_BROWSER_RULES,
      "asyncFunction",
      "cryptoRandomUUID",
      "globalConsole",
      "globalDate",
      "globalFetch",
      "globalRandom",
      "globalTimers",
      "newPromise",
    ],
    kept: [
      "deterministicKeys",
      "extendsNativeError",
      "nodeBuiltinImport",
      "processEnv",
      "strictBooleanExpressions",
      "yieldInCallArgument",
    ],
    commonjs: ["asyncFunction", "globalJson"],
  },
  {
    preset: "effect.hybrid.json",
    relaxed: HYBRID_BROWSER_RULES,
    kept: [
      "deterministicKeys",
      "extendsNativeError",
      "strictBooleanExpressions",
      "yieldInCallArgument",
    ],
    commonjs: ["globalJson"],
  },
];

describe("the Effect presets under effect-tsgo", () => {
  test.each(
    Array.flatMap(INSTALLS, (install) =>
      Array.map(PRESET_RULES, (rules) => ({ install, ...rules })),
    ),
  )(
    "$preset in $install relaxes only its test-only rules, and only in test and testkit files",
    async ({ install, preset, production }) => {
      const repo = makeEffectRepo({
        ...Record.fromEntries(
          Array.map([...PRODUCTION_FILES, ...TEST_FILES], (file) => [file, PROBE]),
        ),
        "src/allowed.ts": UNSTABLE_ALLOWED,
        "src/banned.ts": UNSTABLE_BANNED,
        ...unstablePackage("@effect/sql-pg", "PgClient"),
        ...unstablePackage("@acme/unstable", "thing"),
        "tsconfig.json": json({
          extends: `./${install}/tsconfig/${preset}`,
          compilerOptions: { jsx: "preserve" },
          include: ["src"],
        }),
      });
      dirs.push(repo);
      cpSync(PRESETS, join(repo, install, "tsconfig"), { recursive: true });

      const expected = [
        "src/banned.ts unstableApiUsage",
        ...Array.flatMap(PRODUCTION_FILES, (file) =>
          Array.map([...KEPT_RULES, ...production], (rule) => `${file} ${rule}`),
        ),
        ...Array.flatMap(TEST_FILES, (file) => Array.map(KEPT_RULES, (rule) => `${file} ${rule}`)),
      ];
      expect(await effectDiagnostics(repo)).toEqual(Array.sort(expected, Order.String));
    },
  );

  test.each(
    Array.flatMap(INSTALLS, (install) =>
      Array.map(PAGE_SCRIPT_PRESETS, (rules) => ({ install, ...rules })),
    ),
  )(
    "$preset in $install relaxes the browser rules in page scripts alone, and keeps the rest",
    async ({ install, preset, relaxed, kept, commonjs }) => {
      const repo = makeEffectRepo({
        ...Record.fromEntries(
          Array.map([...PAGE_SCRIPT_FILES, ...LOOKALIKE_FILES], (file) => [file, BROWSER_PROBE]),
        ),
        "src/ambient.d.ts": AMBIENT,
        "src/dates.cts": COMMONJS_PROBE,
        "src/dates.page-script.cts": COMMONJS_PROBE,
        "tsconfig.json": json({
          extends: `./${install}/tsconfig/${preset}`,
          compilerOptions: {
            jsx: "preserve",
            lib: ["es2024", "dom"],
            module: "preserve",
            types: [],
          },
          include: ["src"],
        }),
      });
      dirs.push(repo);
      cpSync(PRESETS, join(repo, install, "tsconfig"), { recursive: true });

      const expected = [
        ...Array.flatMap(PAGE_SCRIPT_FILES, (file) => Array.map(kept, (rule) => `${file} ${rule}`)),
        ...Array.flatMap(LOOKALIKE_FILES, (file) =>
          Array.map([...kept, ...relaxed], (rule) => `${file} ${rule}`),
        ),
        ...Array.map(commonjs, (rule) => `src/dates.cts ${rule}`),
      ];
      expect(await effectDiagnostics(repo)).toEqual(Array.sort(expected, Order.String));
    },
  );
});
