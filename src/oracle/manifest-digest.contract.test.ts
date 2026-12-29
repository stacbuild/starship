import { Array, Result, Schema, String } from "effect";
import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { inputsOf } from "./package-inputs.ts";
import {
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  lines,
  run,
  scratchDirs,
  writeFiles,
} from "./runner.testkit.ts";

const STARSHIP_PACKAGE = resolve(import.meta.dir, "../..");
const scratch = scratchDirs();
afterAll(scratch.dispose);

type Manifest = Readonly<Record<string, Schema.Json | undefined>>;

const COMPILER_OPTIONS = {
  allowImportingTsExtensions: true,
  allowJs: true,
  lib: ["es2024"],
  module: "preserve",
  moduleResolution: "bundler",
  noEmit: true,
  skipLibCheck: true,
  strict: true,
  types: [],
};

const TSCONFIG = Result.getOrThrow(
  Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
    compilerOptions: COMPILER_OPTIONS,
    include: ["src"],
  }),
);

const EXPORTS = { "./limits": "./src/limits.ts", "./names": "./src/names.ts" };

const modelManifest = (manifest: Manifest = {}): string =>
  Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
      name: "@fixture/model",
      type: "module",
      exports: EXPORTS,
      ...manifest,
    }),
  );

const withExports = (exports: Manifest, manifest: Manifest = {}): string =>
  modelManifest({ exports: { ...EXPORTS, ...exports }, ...manifest });

const ADULT_BY_LIMIT = lines(
  'import { LIMIT } from "@fixture/model/limits";',
  "export function isAdult(age: number): boolean {",
  "  return age >= LIMIT;",
  "}",
);

const workspaceOf = (files: Readonly<Record<string, string>> = {}): string => {
  const root = scratch.make();
  mkdirSync(join(root, "node_modules/@stacbuild"), { recursive: true });
  mkdirSync(join(root, "node_modules/@fixture"), { recursive: true });
  symlinkSync(STARSHIP_PACKAGE, join(root, "node_modules/@stacbuild/starship"), "dir");
  symlinkSync(join(root, "packages/model"), join(root, "node_modules/@fixture/model"), "dir");
  symlinkSync(join(root, "packages/model"), join(root, "node_modules/limits-of-ages"), "dir");
  writeFiles(root, {
    "package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: "root",
        private: true,
        workspaces: ["packages/*"],
      }),
    ),
    "packages/model/package.json": modelManifest(),
    "packages/model/tsconfig.json": TSCONFIG,
    "packages/model/src/limits.ts": "export const LIMIT = 18;\n",
    "packages/model/src/names.ts": 'export const NAME = "adult";\n',
    "packages/people/package.json": Result.getOrThrow(
      Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
        name: "@fixture/people",
        type: "module",
        dependencies: { "@fixture/model": "workspace:*" },
      }),
    ),
    "packages/people/tsconfig.json": TSCONFIG,
    "packages/people/src/adult.ts": ADULT_BY_LIMIT,
    "packages/people/src/adult.oracle.test.ts": adultOracle(),
    ...files,
  });
  return root;
};

const configOf = async (root: string): Promise<string> => {
  const looked = await inputsOf({
    root,
    directory: join(root, "packages/people"),
    judged: ["src/adult.oracle.test.ts", "src/adult.ts"],
    settings: [],
    env: {},
  });
  return looked.kind === "ready" ? looked.inputs.parts.config : looked.reason;
};

const keepsKey = async (root: string, manifest: string): Promise<boolean> => {
  writeFiles(root, { "packages/model/package.json": modelManifest() });
  const before = await configOf(root);
  writeFiles(root, { "packages/model/package.json": manifest });
  return before === (await configOf(root));
};

const NEVER_USED = withExports({ "./never-used": "./src/names.ts" });

describe("the exports of a workspace package in the oracle cache key", () => {
  test("stay out of the key when no program file imports their subpath", async () => {
    const root = workspaceOf();
    expect(await keepsKey(root, NEVER_USED)).toBe(true);
    expect(await keepsKey(root, withExports({ "./names": "./src/limits.ts" }))).toBe(true);
    expect(await keepsKey(root, withExports({ "./other/*": "./src/*.ts" }))).toBe(true);
    expect(await keepsKey(root, withExports({ "./limits-more": "./src/names.ts" }))).toBe(true);
  });

  test("change the key when an imported subpath, or a pattern that could match it, changes", async () => {
    const root = workspaceOf();
    const changes: ReadonlyArray<string> = [
      withExports({ "./limits": { default: "./src/limits.ts" } }),
      withExports({ "./limits": null }),
      withExports({ "./*": "./src/*.ts" }),
      withExports({ "./lim*": "./src/lim*.ts" }),
      withExports({ "./": "./src/" }),
      modelManifest({ exports: { "./names": "./src/names.ts" } }),
      modelManifest({ exports: "./src/limits.ts" }),
      modelManifest({ exports: { default: "./src/limits.ts" } }),
      modelManifest({ exports: undefined }),
    ];
    const kept = await Promise.all(
      Array.map(changes, (manifest) => keepsKey(workspaceOf(), manifest)),
    );
    expect(kept).toEqual(Array.map(changes, () => false));

    writeFiles(root, { "packages/model/package.json": withExports({ "./*": "./src/*.ts" }) });
    const before = await configOf(root);
    writeFiles(root, { "packages/model/package.json": withExports({ "./*": "./lib/*.ts" }) });
    expect(await configOf(root)).not.toBe(before);
  });

  test("leave every other resolution field in the key", async () => {
    const fields: ReadonlyArray<Manifest> = [
      { main: "./src/limits.ts" },
      { module: "./src/limits.ts" },
      { types: "./src/limits.ts" },
      { typesVersions: { "*": { "*": ["./src/*"] } } },
      { imports: { "#limits": "./src/limits.ts" } },
      { browser: { "./src/limits.ts": "./src/names.ts" } },
      { sideEffects: false },
      { type: "commonjs" },
    ];
    const kept = await Promise.all(
      Array.map(fields, (manifest) => keepsKey(workspaceOf(), modelManifest(manifest))),
    );
    expect(kept).toEqual(Array.map(fields, () => false));
    expect(await keepsKey(workspaceOf(), modelManifest({ scripts: { dev: "bun run" } }))).toBe(
      true,
    );
  });

  test("count a subpath that a type query, a dynamic import, another package, or an imports map names", async () => {
    const names = withExports({ "./names": { default: "./src/names.ts" } });
    const peopleManifest = {
      name: "@fixture/people",
      type: "module",
      dependencies: { "@fixture/model": "workspace:*" },
      imports: { "#names": "@fixture/model/names" },
    };
    const importers: ReadonlyArray<Readonly<Record<string, string>>> = [
      {
        "packages/people/src/name.ts":
          'export type Name = typeof import("@fixture/model/names").NAME;\n',
      },
      {
        "packages/people/src/adult.ts": `${ADULT_BY_LIMIT}export const load = () => import('@fixture/model/names');\n`,
      },
      {
        "packages/people/src/adult.ts": `${ADULT_BY_LIMIT}export { NAMES } from "@fixture/list";\n`,
        "node_modules/@fixture/list/package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "@fixture/list",
          }),
        ),
        "packages/people/tsconfig.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            compilerOptions: {
              ...COMPILER_OPTIONS,
              paths: { "@fixture/list": ["../list/src/index.ts"] },
            },
            include: ["src"],
          }),
        ),
        "packages/list/package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
            name: "@fixture/list",
          }),
        ),
        "packages/list/src/index.ts":
          'import { NAME } from "@fixture/model/names";\nexport const NAMES = [NAME];\n',
      },
      {
        "packages/people/package.json": Result.getOrThrow(
          Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(peopleManifest),
        ),
      },
    ];
    const kept = await Promise.all(
      Array.map(importers, (files) => keepsKey(workspaceOf(files), names)),
    );
    expect(kept).toEqual(Array.map(importers, () => false));
  });

  test("all count when a file that runs loads a module whose name the source does not spell out", async () => {
    const loads: ReadonlyArray<string> = [
      "export const load = (name: string) => import(name);",
      'export const load = (name: string) => import("@fixture/" + name);',
      "export const load = (name: string) => import(`@fixture/model/${name}`);",
      "export const path = (name: string) => import.meta.resolve(name);",
      'import { createRequire } from "node:module";\nexport const load = createRequire(import.meta.url);',
    ];
    const kept = await Promise.all(
      Array.map(loads, (load) =>
        keepsKey(
          workspaceOf({ "packages/people/src/adult.ts": `${ADULT_BY_LIMIT}${load}\n` }),
          NEVER_USED,
        ),
      ),
    );
    expect(kept).toEqual(Array.map(loads, () => false));

    const typedOnly = workspaceOf({
      "packages/people/src/adult.contract.test.ts": `${loads[0]}\n`,
    });
    expect(await keepsKey(typedOnly, NEVER_USED)).toBe(true);
  });

  test("count under a dependency name that is an alias of the package", async () => {
    const root = workspaceOf({
      "packages/people/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "@fixture/people",
          type: "module",
          dependencies: { "limits-of-ages": "workspace:@fixture/model@*" },
        }),
      ),
      "packages/people/src/adult.ts": String.replace(
        "@fixture/model",
        "limits-of-ages",
      )(ADULT_BY_LIMIT),
    });
    expect(await keepsKey(root, withExports({ "./limits": { default: "./src/limits.ts" } }))).toBe(
      false,
    );
    expect(await keepsKey(root, NEVER_USED)).toBe(true);
  });

  test("all count when an installed package depends on the workspace package", async () => {
    const root = workspaceOf({
      "packages/people/src/adult.ts": `import { rate } from "rates";\nvoid rate;\n${ADULT_BY_LIMIT}`,
      "node_modules/rates/package.json": Result.getOrThrow(
        Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
          name: "rates",
          version: "1.0.0",
          main: "index.js",
          peerDependencies: { "@fixture/model": "*" },
        }),
      ),
      "node_modules/rates/index.js": "export const rate = 1;\n",
    });
    expect(await keepsKey(root, NEVER_USED)).toBe(false);
  });

  test(
    "keep the kept result of a dependent after an unused subpath is added, and replace it after an imported one changes",
    async () => {
      const root = workspaceOf();
      const check = async () => {
        const { io, stderr } = capture();
        const cwd = join(root, "packages/people");
        const { packages } = await run(root, { cwd, io });
        return [
          packages[0]?.status,
          packages[0]?.reused,
          String.includes("config changed")(stderr()),
        ];
      };
      expect(await check()).toEqual(["passed", false, false]);
      writeFiles(root, { "packages/model/package.json": NEVER_USED });
      expect(await check()).toEqual(["passed", true, false]);
      writeFiles(root, {
        "packages/model/package.json": withExports({ "./limits": { default: "./src/limits.ts" } }),
      });
      expect(await check()).toEqual(["passed", false, true]);
      writeFiles(root, { "packages/model/package.json": withExports({ "./*": "./src/*.ts" }) });
      expect(await check()).toEqual(["passed", false, true]);
    },
    E2E_TIMEOUT_MS,
  );
});
