import { mkdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import type { BunPlugin } from "bun";
import { INSTALLED, READ_NODE_ENV } from "./bundling.ts";
import { ENGINE_FILES } from "./engine-files.ts";
import { GUARDED_MODULES } from "./guards.ts";
import { GUARDED, findInstalledModules, installedModulesSource } from "./installed-modules.ts";
import { typescriptSubset } from "./typescript-subset.ts";

const PROVIDED = "starship-engine";
const FRAMEWORK =
  /(?:^|\/node_modules\/)@tanstack\/oracles(?:\/dist\/esm\/index\.js|(?:\/dist\/esm)?\/route(?:\.js)?)?$/;
const SHARED = /^(?:effect|fast-check)(?:\/|$)/;
const FRAMEWORK_OWNER =
  /(?:@stacbuild\/starship\/oracle|@tanstack\/oracles\/dist\/esm)\/index\.js$/;
const BUILTIN = new RegExp(`^(?:node:)?(?:${GUARDED_MODULES.join("|")})$`);
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

const guardedSource = (name: string): string => {
  const members = Object.keys(process.getBuiltinModule(`node:${name}`) ?? {});
  const named = members.filter((member) => member !== "default" && IDENTIFIER.test(member));
  return [
    `const builtin = process.getBuiltinModule("node:${name}");`,
    "export default builtin;",
    `export const { ${named.join(", ")} } = builtin;`,
  ].join("\n");
};

const providedSources = (
  installed: ReadonlyMap<string, string>,
): ReadonlyMap<string, () => string> => {
  const oracles = dirname(
    realpathSync(Bun.resolveSync("@tanstack/oracles/package.json", dirname(ENGINE_FILES.compile))),
  );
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
          ? { path: path.replace("node:", ""), namespace: GUARDED }
          : undefined,
      );
      build.onResolve({ filter: /^guarded-builtin:/ }, ({ path }) => ({
        path: path.slice(GUARDED.length + 1),
        namespace: GUARDED,
      }));
      build.onLoad({ filter: /.*/, namespace: GUARDED }, ({ path }) => ({
        contents: guardedSource(path),
        loader: "js",
      }));
    },
  };
};

const compile = async (root: string, engine: string, aot: boolean): Promise<void> => {
  const building = `${engine}.${process.pid}`;
  mkdirSync(dirname(engine), { recursive: true });
  const quick = { outfile: building, autoloadPackageJson: true, autoloadTsconfig: true };
  const native = { ...quick, aot: true, aotAllowCodeFromDisk: true };
  try {
    await Bun.build({
      entrypoints: [
        ENGINE_FILES.main,
        ENGINE_FILES.package,
        ENGINE_FILES.worker,
        ENGINE_FILES.owners,
      ],
      root: dirname(ENGINE_FILES.main),
      target: "bun",
      format: "esm",
      plugins: [engineModules(await findInstalledModules(root))],
      define: READ_NODE_ENV,
      minify: { syntax: true, whitespace: true, identifiers: false },
      compile: aot ? native : quick,
    });
    renameSync(building, engine);
  } finally {
    rmSync(building, { force: true });
  }
};

const [root, engine, mode] = process.argv.slice(2);
if (root === undefined || engine === undefined) {
  throw new Error("usage: compile.ts <workspace root> <engine file> [--aot]");
}
await compile(realpathSync(root), engine, mode === "--aot");
