import { Array, Record } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { effectDiagnostics, json, makeEffectRepo } from "./effect-tsgo.testkit.ts";
import { resolveTsconfig, tsconfigResolver } from "./index.ts";

const dirs: Array<string> = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeRepo(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), "starship-tsconfig-"));
  dirs.push(dir);
  for (const [rel, content] of Record.toEntries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

describe("resolveTsconfig", () => {
  test("merges an extends chain child over parent, replaces arrays, and names the file that set each key", () => {
    const repo = makeRepo({
      "base.json": json({
        compilerOptions: { strict: true, lib: ["es2024", "dom"], noUncheckedIndexedAccess: true },
      }),
      "tooling/mid.json": json({
        extends: "../base",
        compilerOptions: { lib: ["es2024"], noUncheckedIndexedAccess: false },
      }),
      "apps/web/tsconfig.json": json({
        extends: "../../tooling/mid.json",
        compilerOptions: { noUncheckedIndexedAccess: true },
      }),
    });

    expect(resolveTsconfig(repo, "apps/web/tsconfig.json")).toEqual({
      file: "apps/web/tsconfig.json",
      options: { strict: true, lib: ["es2024"], noUncheckedIndexedAccess: true },
      origins: {
        strict: "base.json",
        lib: "tooling/mid.json",
        noUncheckedIndexedAccess: "apps/web/tsconfig.json",
      },
      paths: undefined,
      isSolution: false,
      references: [],
    });
  });

  test("applies an extends array left to right, so the last base wins a shared key", () => {
    const repo = makeRepo({
      "a.json": json({ compilerOptions: { strict: false, isolatedModules: true } }),
      "b.json": json({ compilerOptions: { strict: true } }),
      "tsconfig.json": json({ extends: ["./a.json", "./b.json"] }),
      "reversed/tsconfig.json": json({ extends: ["../b.json", "../a.json"] }),
    });

    expect(resolveTsconfig(repo, "tsconfig.json")).toMatchObject({
      options: { strict: true, isolatedModules: true },
      origins: { strict: "b.json", isolatedModules: "a.json" },
    });
    expect(resolveTsconfig(repo, "reversed/tsconfig.json")).toMatchObject({
      options: { strict: false },
      origins: { strict: "a.json" },
    });
  });

  test("resolves package specs through exports, then spec.json, then spec/tsconfig.json", () => {
    const repo = makeRepo({
      "node_modules/@acme/exported/package.json": json({
        name: "@acme/exported",
        exports: { "./base.json": "./configs/strict.json" },
      }),
      "node_modules/@acme/exported/configs/strict.json": json({
        compilerOptions: { strict: true },
      }),
      "node_modules/@acme/suffixed/package.json": json({ name: "@acme/suffixed" }),
      "node_modules/@acme/suffixed/node.json": json({ compilerOptions: { isolatedModules: true } }),
      "node_modules/@acme/folder/package.json": json({ name: "@acme/folder" }),
      "node_modules/@acme/folder/tsconfig.json": json({
        compilerOptions: { noImplicitOverride: true },
      }),
      "tsconfig.json": json({
        extends: ["@acme/exported/base.json", "@acme/suffixed/node", "@acme/folder"],
      }),
    });

    expect(resolveTsconfig(repo, "tsconfig.json")).toMatchObject({
      options: { strict: true, isolatedModules: true, noImplicitOverride: true },
      origins: {
        strict: "node_modules/@acme/exported/configs/strict.json",
        isolatedModules: "node_modules/@acme/suffixed/node.json",
        noImplicitOverride: "node_modules/@acme/folder/tsconfig.json",
      },
    });
  });

  test("reads comments and trailing commas as JSONC", () => {
    const repo = makeRepo({
      "tsconfig.json": Array.join(
        [
          "{",
          "  // the floor",
          '  "compilerOptions": {',
          "    /* every flag */",
          '    "strict": true,',
          "  },",
          "}",
        ],
        "\n",
      ),
    });

    expect(resolveTsconfig(repo, "tsconfig.json")).toMatchObject({ options: { strict: true } });
  });

  test("fails a cycle, an unresolvable extends, a missing file, invalid JSONC, and a malformed extends", () => {
    const repo = makeRepo({
      "a.json": json({ extends: "./b.json" }),
      "b.json": json({ extends: "./a" }),
      "cyclic/tsconfig.json": json({ extends: "../a.json" }),
      "lost/tsconfig.json": json({ extends: "@acme/missing/base.json" }),
      "broken/tsconfig.json": "{ nope",
      "malformed/tsconfig.json": json({ extends: 3 }),
    });
    const resolve = tsconfigResolver(repo);

    expect(resolve("cyclic/tsconfig.json")).toEqual({
      file: "cyclic/tsconfig.json",
      error: "extends cycle: a.json -> b.json -> a.json",
    });
    expect(resolve("lost/tsconfig.json")).toEqual({
      file: "lost/tsconfig.json",
      error: 'lost/tsconfig.json extends "@acme/missing/base.json", which does not resolve',
    });
    expect(resolve("gone/tsconfig.json")).toEqual({
      file: "gone/tsconfig.json",
      error: "gone/tsconfig.json does not exist",
    });
    const broken = resolve("broken/tsconfig.json");
    expect("error" in broken ? broken.error : "").toStartWith(
      "broken/tsconfig.json is not valid JSONC",
    );
    const malformed = resolve("malformed/tsconfig.json");
    expect("error" in malformed ? malformed.error : "").toStartWith(
      "malformed/tsconfig.json has an unreadable extends or compilerOptions",
    );
  });

  test("exposes paths relative to the file that sets them, or to baseUrl when one is set", () => {
    const repo = makeRepo({
      "tooling/base.json": json({ compilerOptions: { paths: { "~/*": ["./src/*"] } } }),
      "apps/web/tsconfig.json": json({ extends: "../../tooling/base.json" }),
      "apps/api/tsconfig.json": json({
        extends: "../../tooling/base.json",
        compilerOptions: { baseUrl: "./lib" },
      }),
    });

    expect(resolveTsconfig(repo, "apps/web/tsconfig.json")).toMatchObject({
      paths: { base: "tooling", mappings: { "~/*": ["./src/*"] } },
    });
    expect(resolveTsconfig(repo, "apps/api/tsconfig.json")).toMatchObject({
      paths: { base: "apps/api/lib", mappings: { "~/*": ["./src/*"] } },
    });
  });

  test("merges @effect/language-service plugin options, diagnosticSeverity, and overrides across extends", () => {
    const repo = makeRepo({
      "base.json": json({
        compilerOptions: {
          plugins: [
            {
              name: "@effect/language-service",
              ignoreEffectSuggestionsInTscExitCode: false,
              diagnosticSeverity: { floatingEffect: "error", asyncFunction: "error" },
              overrides: [{ include: ["a.ts"], options: { effectFn: ["span"] } }],
            },
          ],
        },
      }),
      "child/tsconfig.json": json({
        extends: "../base.json",
        compilerOptions: {
          plugins: [
            {
              name: "@effect/language-service",
              diagnosticSeverity: { globalDate: "error" },
              overrides: [{ include: ["b.ts"], options: { pipeableMinArgCount: 3 } }],
            },
          ],
        },
      }),
      "cleared/tsconfig.json": json({
        extends: "../base.json",
        compilerOptions: { plugins: [{ name: "other" }] },
      }),
    });

    expect(resolveTsconfig(repo, "child/tsconfig.json")).toMatchObject({
      options: {
        plugins: [
          {
            name: "@effect/language-service",
            ignoreEffectSuggestionsInTscExitCode: false,
            diagnosticSeverity: {
              floatingEffect: "error",
              asyncFunction: "error",
              globalDate: "error",
            },
            overrides: [
              { include: ["a.ts"], options: { effectFn: ["span"] } },
              { include: ["b.ts"], options: { pipeableMinArgCount: 3 } },
            ],
          },
        ],
      },
    });
    expect(resolveTsconfig(repo, "cleared/tsconfig.json")).toMatchObject({
      options: { plugins: [{ name: "other" }] },
    });
  });
});

const PROBES = Array.join(
  [
    "export const later = async () => 1;",
    "export const pending = new Promise<number>(() => {});",
    "export const now = Date.now();",
    "export const chance = Math.random();",
    "",
  ],
  "\n",
);

const PROBE_OPTIONS = { strict: true, target: "es2024", module: "esnext", types: [] };

type Severities = Readonly<Record<string, "error" | "off">>;

const effectPlugin = (options: Readonly<Record<string, unknown>>): Record<string, unknown> => ({
  name: "@effect/language-service",
  ...options,
});

const everywhere = (diagnosticSeverity: Severities) => [
  { include: ["src/**/*.ts"], options: { diagnosticSeverity } },
];

const LEGACY = effectPlugin({
  diagnosticSeverity: { globalRandom: "error" },
  overrides: everywhere({ asyncFunction: "off" }),
});

const STRICT = effectPlugin({
  diagnosticSeverity: { asyncFunction: "error", newPromise: "error" },
});

type Entry = {
  readonly extends?: string | ReadonlyArray<string>;
  readonly plugins?: ReadonlyArray<Readonly<Record<string, unknown>>>;
};

type Shape = {
  readonly name: string;
  readonly files: Readonly<Record<string, Entry>>;
  readonly rules: ReadonlyArray<string>;
};

const SHAPES: ReadonlyArray<Shape> = [
  {
    name: "a later extends entry that only inherits its plugin replaces an earlier sibling's",
    files: {
      "legacy.json": { plugins: [LEGACY] },
      "base.json": { plugins: [STRICT] },
      "preset.json": { extends: "./base.json" },
      "tsconfig.json": { extends: ["./legacy.json", "./preset.json"] },
    },
    rules: ["asyncFunction", "newPromise"],
  },
  {
    name: "a later extends entry that sets the plugin itself keeps an earlier sibling's overrides",
    files: {
      "legacy.json": { plugins: [LEGACY] },
      "base.json": { plugins: [STRICT] },
      "tsconfig.json": { extends: ["./legacy.json", "./base.json"] },
    },
    rules: ["globalRandom", "newPromise"],
  },
  {
    name: "a later extends entry brings only the plugin fields its own file sets",
    files: {
      "legacy.json": { plugins: [LEGACY] },
      "base.json": { plugins: [STRICT] },
      "partial.json": {
        extends: "./base.json",
        plugins: [effectPlugin({ overrides: everywhere({ globalDate: "error" }) })],
      },
      "tsconfig.json": { extends: ["./legacy.json", "./partial.json"] },
    },
    rules: ["globalDate", "globalRandom"],
  },
  {
    name: "a child merges severities and appends overrides to the config it extends",
    files: {
      "hybrid.json": {
        plugins: [
          effectPlugin({
            diagnosticSeverity: { asyncFunction: "error", globalRandom: "error" },
            overrides: everywhere({ globalRandom: "off" }),
          }),
        ],
      },
      "base.json": {
        extends: "./hybrid.json",
        plugins: [
          effectPlugin({
            diagnosticSeverity: { newPromise: "error" },
            overrides: everywhere({ globalDate: "error" }),
          }),
        ],
      },
      "tsconfig.json": {
        extends: "./base.json",
        plugins: [effectPlugin({ diagnosticSeverity: { asyncFunction: "off" } })],
      },
    },
    rules: ["globalDate", "newPromise"],
  },
  {
    name: "a plugin that a null diagnosticSeverity turns off passes nothing to its child",
    files: {
      "off.json": {
        plugins: [
          effectPlugin({
            diagnosticSeverity: null,
            overrides: everywhere({ globalDate: "error" }),
          }),
        ],
      },
      "tsconfig.json": { extends: "./off.json", plugins: [STRICT] },
    },
    rules: ["asyncFunction", "newPromise"],
  },
  {
    name: "a later extends entry that inherits no Effect plugin keeps an earlier sibling's",
    files: {
      "base.json": { plugins: [STRICT] },
      "other.json": { plugins: [{ name: "other" }] },
      "preset.json": { extends: "./other.json" },
      "tsconfig.json": { extends: ["./base.json", "./preset.json"] },
    },
    rules: ["asyncFunction", "newPromise"],
  },
  {
    name: "a child that lists other plugins drops the Effect plugin it extends",
    files: {
      "base.json": { plugins: [STRICT] },
      "tsconfig.json": { extends: "./base.json", plugins: [{ name: "other" }] },
    },
    rules: [],
  },
];

const entryJson = ({ plugins, ...rest }: Entry): string =>
  json({ ...rest, compilerOptions: plugins === undefined ? {} : { plugins } });

const probeRepo = (files: Readonly<Record<string, string>>): string => {
  const dir = makeEffectRepo({
    "src/probe.ts": PROBES,
    ...files,
  });
  dirs.push(dir);
  return dir;
};

describe("resolveTsconfig agrees with effect-tsgo on the @effect/language-service plugin", () => {
  test.each([...SHAPES])("$name", async ({ files, rules }) => {
    const chained = probeRepo({
      ...Record.map(files, entryJson),
      "chain.json": entryJson(files["tsconfig.json"] ?? {}),
      "tsconfig.json": json({ extends: "./chain.json", compilerOptions: PROBE_OPTIONS }),
    });
    const resolved = resolveTsconfig(chained, "tsconfig.json");
    const flat = probeRepo({
      "tsconfig.json": json({ compilerOptions: "error" in resolved ? {} : resolved.options }),
    });

    const expected = Array.map(rules, (rule) => `src/probe.ts ${rule}`);
    const [real, ours] = await Promise.all([effectDiagnostics(chained), effectDiagnostics(flat)]);
    expect(real).toEqual(expected);
    expect(ours).toEqual(expected);
  });
});
