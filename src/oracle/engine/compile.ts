import { Array, Option, Record, Result, Schema, String } from "effect";
import { mkdirSync, realpathSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join } from "node:path";
import type { BunPlugin } from "bun";
import { placeEngineFiles } from "./engine-archive.ts";
import { ENGINE_FILES, tanstackDirectory } from "./engine-files.ts";
import { GUARDED_MODULES, builtinName } from "./guards.ts";
import { INSTALLED, READ_NODE_ENV, findInstalledModules } from "./installed-imports.ts";
import { GUARDED, installedModulesSource } from "./installed-modules.ts";
import { typescriptSubset } from "./typescript-subset.ts";

const PROVIDED = "starship-engine";
const FRAMEWORK =
  /(?:(?:^|\/node_modules\/)@tanstack\/oracles(?:\/route)?|\/(?:@tanstack\/|tanstack-)oracles\/dist\/esm\/(?:index|route)\.js)$/;
const SHARED = /^(?:effect|fast-check)(?:\/|$)/;
const FRAMEWORK_OWNER =
  /(?:@stacbuild\/starship\/oracle|@tanstack\/oracles\/dist\/esm)\/index\.js$/;
const BUILTIN = new RegExp(`^(?:node:)?(?:${Array.join(GUARDED_MODULES, "|")})$`);
const PGLITE = /(?:^|\/)@electric-sql\/pglite(?:$|\/dist\/)/;
const PGLITE_ENTRY = /\/@electric-sql\/pglite\/dist\/index\.c?js$/;
const GUARDED_PGLITE = "guarded-pglite";
const PARSER = /^oxc-parser$/;
const PARSER_BINDING = /[\\/]parser\.[^\\/]+\.node$/;
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

const guardedSource = (name: string): string => {
  const members = Record.keys(process.getBuiltinModule(builtinName(name)) ?? {});
  const named = Array.filter(members, (member) => member !== "default" && IDENTIFIER.test(member));
  return Array.join(
    [
      `const builtin = process.getBuiltinModule("${builtinName(name)}");`,
      `export default ${String.startsWith("bun:")(name) ? "builtin.default" : "builtin"};`,
      `export const { ${Array.join(named, ", ")} } = builtin;`,
    ],
    "\n",
  );
};

const guardedPgliteSource = (path: string): string => {
  const pglite = Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(path),
  );
  return Array.join(
    [
      `import * as pglite from ${pglite};`,
      `export * from ${pglite};`,
      'export const PGlite = globalThis.__oracleGuardDatabase(pglite.PGlite, "PGlite");',
    ],
    "\n",
  );
};

const parserSource = (): string => {
  const loaded = Record.keys<string, unknown>(createRequire(import.meta.url).cache);
  const binding = Array.findFirst(loaded, (path) => PARSER_BINDING.test(path));
  if (Option.isNone(binding)) {
    throw new Error("oxc-parser loaded no native binding, which the engine must contain");
  }
  const [wrapper, native] = Array.map(
    [Bun.resolveSync("oxc-parser/src-js/wrap.js", import.meta.dir), binding.value],
    (path) =>
      Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(path)),
  );
  return Array.join(
    [
      `import { wrap } from ${wrapper};`,
      `import binding from ${native};`,
      "export const parseSync = (...input) => wrap(binding.parseSync(...input));",
    ],
    "\n",
  );
};

const everythingOf = (path: string): string =>
  `export * from ${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(path))};`;

const providedSources = (
  installed: ReadonlyMap<string, string>,
): ReadonlyMap<string, () => string> => {
  const oracles = tanstackDirectory();
  const library = Result.getOrThrow(
    Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(
      `${oracles}/dist/typescript/lib/typescript.cjs`,
    ),
  );
  return new Map([
    ["framework", () => everythingOf(`${oracles}/src/index.ts`)],
    ["settings", () => everythingOf(`${oracles}/src/oracle-environment.ts`)],
    ["typescript", () => `import library from ${library};\nexport default library;`],
    ["parser", parserSource],
    ["typescript-subset", () => typescriptSubset(oracles)],
    ["installed-modules", () => installedModulesSource(installed)],
  ]);
};

const engineModules = (installed: ReadonlyMap<string, string>): BunPlugin => {
  const sources = providedSources(installed);
  const own = dirname(ENGINE_FILES.main);
  const owner = Option.getOrUndefined(
    Array.findFirst([...installed], ([key]) => FRAMEWORK_OWNER.test(key)),
  )?.[1];
  return {
    name: "engine-modules",
    setup: (build) => {
      build.onResolve({ filter: /^starship-engine:/ }, ({ path }) => ({
        path: String.slice(PROVIDED.length + 1)(path),
        namespace: PROVIDED,
      }));
      build.onLoad({ filter: /.*/, namespace: PROVIDED }, ({ path }) => ({
        contents: sources.get(path)?.() ?? "",
        loader: "js",
      }));
      build.onResolve({ filter: PARSER }, ({ importer }) =>
        String.startsWith(own)(importer) ? { path: "parser", namespace: PROVIDED } : undefined,
      );
      build.onResolve({ filter: /^vitest$/ }, () => ({ path: ENGINE_FILES.vitest }));
      build.onResolve({ filter: FRAMEWORK }, () => ({ path: ENGINE_FILES.framework }));
      build.onResolve({ filter: SHARED }, ({ path, importer }) =>
        owner !== undefined &&
        (String.startsWith(own)(importer) || String.includes("@tanstack/oracles")(importer))
          ? { path: Bun.resolveSync(path, dirname(owner)) }
          : undefined,
      );
      build.onResolve({ filter: BUILTIN }, ({ path, importer }) =>
        String.includes(INSTALLED)(importer) && !String.startsWith(own)(importer)
          ? {
              path: GUARDED_MODULES.includes(path) ? path : String.replace("node:", "")(path),
              namespace: GUARDED,
            }
          : undefined,
      );
      build.onResolve({ filter: /^guarded-builtin:/ }, ({ path }) => ({
        path: String.slice(GUARDED.length + 1)(path),
        namespace: GUARDED,
      }));
      build.onResolve({ filter: PGLITE }, ({ path, importer }) => {
        const real = realpathSync(Bun.resolveSync(path, dirname(importer)));
        return PGLITE_ENTRY.test(real) && !PGLITE_ENTRY.test(importer)
          ? { path: real, namespace: GUARDED_PGLITE }
          : undefined;
      });
      build.onLoad({ filter: /.*/, namespace: GUARDED_PGLITE }, ({ path }) => ({
        contents: guardedPgliteSource(path),
        loader: "js",
        resolveDir: dirname(path),
      }));
      build.onLoad({ filter: /.*/, namespace: GUARDED }, ({ path }) => ({
        contents: guardedSource(path),
        loader: "js",
      }));
    },
  };
};

const compile = async (root: string, engine: string): Promise<void> => {
  const directory = dirname(engine);
  const staging = join(directory, `.building.${process.pid}`);
  mkdirSync(directory, { recursive: true });
  rmSync(staging, { recursive: true, force: true });
  try {
    const built = await Bun.build({
      entrypoints: [
        ENGINE_FILES.main,
        ENGINE_FILES.package,
        ENGINE_FILES.worker,
        ENGINE_FILES.owners,
      ],
      root: dirname(ENGINE_FILES.main),
      outdir: staging,
      target: "bun",
      format: "esm",
      splitting: true,
      plugins: [engineModules(await findInstalledModules(root))],
      define: READ_NODE_ENV,
      minify: { syntax: true, whitespace: true, identifiers: false },
    });
    if (!built.success) {
      const messages = Array.join(
        Array.map(built.logs, (log) => log.message),
        "\n",
      );
      throw new Error(messages === "" ? "the engine build failed" : messages);
    }
    placeEngineFiles(staging, directory, basename(engine));
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
};

const [root, engine] = process.argv.slice(2);
if (root === undefined || engine === undefined) {
  throw new Error("usage: compile.ts <workspace root> <engine file>");
}
await compile(realpathSync(root), engine);
