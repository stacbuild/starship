import { mkdirSync, realpathSync, rmSync } from "node:fs";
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
const BUILTIN = new RegExp(`^(?:node:)?(?:${GUARDED_MODULES.join("|")})$`);
const PGLITE = /(?:^|\/)@electric-sql\/pglite(?:$|\/dist\/)/;
const PGLITE_ENTRY = /\/@electric-sql\/pglite\/dist\/index\.c?js$/;
const GUARDED_PGLITE = "guarded-pglite";
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

const guardedSource = (name: string): string => {
  const members = Object.keys(process.getBuiltinModule(builtinName(name)) ?? {});
  const named = members.filter((member) => member !== "default" && IDENTIFIER.test(member));
  return [
    `const builtin = process.getBuiltinModule("${builtinName(name)}");`,
    `export default ${name.startsWith("bun:") ? "builtin.default" : "builtin"};`,
    `export const { ${named.join(", ")} } = builtin;`,
  ].join("\n");
};

const guardedPgliteSource = (path: string): string => {
  const pglite = JSON.stringify(path);
  return [
    `import * as pglite from ${pglite};`,
    `export * from ${pglite};`,
    'export const PGlite = globalThis.__oracleGuardDatabase(pglite.PGlite, "PGlite");',
  ].join("\n");
};

const providedSources = (
  installed: ReadonlyMap<string, string>,
): ReadonlyMap<string, () => string> => {
  const oracles = tanstackDirectory();
  const library = JSON.stringify(`${oracles}/dist/typescript/lib/typescript.cjs`);
  return new Map([
    ["framework", () => `export * from ${JSON.stringify(`${oracles}/src/index.ts`)};`],
    ["typescript", () => `import library from ${library};\nexport default library;`],
    ["typescript-subset", () => typescriptSubset(oracles)],
    ["installed-modules", () => installedModulesSource(installed)],
  ]);
};

const engineModules = (installed: ReadonlyMap<string, string>): BunPlugin => {
  const sources = providedSources(installed);
  const own = dirname(ENGINE_FILES.main);
  const owner = [...installed].find(([key]) => FRAMEWORK_OWNER.test(key))?.[1];
  return {
    name: "engine-modules",
    setup: (build) => {
      build.onResolve({ filter: /^starship-engine:/ }, ({ path }) => ({
        path: path.slice(PROVIDED.length + 1),
        namespace: PROVIDED,
      }));
      build.onLoad({ filter: /.*/, namespace: PROVIDED }, ({ path }) => ({
        contents: sources.get(path)?.() ?? "",
        loader: "js",
      }));
      build.onResolve({ filter: /^vitest$/ }, () => ({ path: ENGINE_FILES.vitest }));
      build.onResolve({ filter: FRAMEWORK }, () => ({ path: ENGINE_FILES.framework }));
      build.onResolve({ filter: SHARED }, ({ path, importer }) =>
        owner !== undefined && (importer.startsWith(own) || importer.includes("@tanstack/oracles"))
          ? { path: Bun.resolveSync(path, dirname(owner)) }
          : undefined,
      );
      build.onResolve({ filter: BUILTIN }, ({ path, importer }) =>
        importer.includes(INSTALLED) && !importer.startsWith(own)
          ? {
              path: GUARDED_MODULES.includes(path) ? path : path.replace("node:", ""),
              namespace: GUARDED,
            }
          : undefined,
      );
      build.onResolve({ filter: /^guarded-builtin:/ }, ({ path }) => ({
        path: path.slice(GUARDED.length + 1),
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
      const messages = built.logs.map((log) => log.message).join("\n");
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
