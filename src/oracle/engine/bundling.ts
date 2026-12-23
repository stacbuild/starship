import { realpathSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, relative } from "node:path";
import { Refusal } from "@tanstack/oracles/oracle-gaps/ending.mjs";
import type { BunPlugin } from "bun";
import type { Bundle } from "./messages.ts";

type BundleRequest = {
  readonly file: string;
  readonly id?: string;
  readonly replaced: ReadonlyMap<string, string>;
  readonly onInstalled?: (key: string, path: string) => void;
};

export const READ_NODE_ENV = { "process.env.NODE_ENV": "process.env.NODE_ENV" };

export const INSTALLED = "/node_modules/";
const VITEST = /^(?:@vitest\/|vite(?:st)?(?:\/|$))/;
const VITE_ONLY = /\b__vite(?<name>Env|Glob)\b/;
const IMPORT =
  /^import\s*(?:(?<whole>[\w$]+)\s*,?\s*)?(?:\*\s*as\s+(?<all>[\w$]+)|\{(?<some>[^}]*)\})?\s*(?:from\s*)?"(?<path>[^"\n]+)";?$/gm;
const SCRIPT = /\.[cm]?[jt]sx?$/;
const EXPORT = /^export\s*\{[^}]*\};?$/gm;

const resolved = new Map<string, string>();

const installedKey = (path: string): string => {
  const start = path.indexOf(INSTALLED);
  return start < 0 ? path : path.slice(start + INSTALLED.length);
};

const resolveFrom = (specifier: string, importer: string): string => {
  const directory = dirname(importer);
  const key = `${directory}\0${specifier}`;
  const known = resolved.get(key) ?? realpathSync(Bun.resolveSync(specifier, directory));
  resolved.set(key, known);
  return known;
};

const leaveInstalled = (
  onInstalled: BundleRequest["onInstalled"],
  onVitest: (importer: string) => void,
): BunPlugin => ({
  name: "leave-installed-packages",
  setup: (build) => {
    build.onResolve({ filter: /^[^./#]/ }, ({ path, importer }) => {
      if (VITEST.test(path)) {
        onVitest(importer);
        return { path, external: true };
      }
      if (isBuiltin(path)) {
        return { path, external: true };
      }
      const real = resolveFrom(path, importer);
      if (!real.includes(INSTALLED)) {
        return { path: real };
      }
      onInstalled?.(installedKey(real), real);
      return { path: real, external: true };
    });
  },
});

const namedImports = (names: string): ReadonlyArray<string> =>
  names.split(",").flatMap((name) => {
    const trimmed = name.trim().replace(/\s+as\s+/, ": ");
    return trimmed === "" ? [] : [trimmed];
  });

const asFunction = (text: string): Pick<Bundle, "code" | "installed"> => {
  const installed: Array<string> = [];
  const bindings: Array<string> = [];
  for (const { groups = {} } of text.matchAll(IMPORT)) {
    const key = installedKey(groups["path"] ?? "");
    if (!installed.includes(key)) {
      installed.push(key);
    }
    const module = `installed[${installed.indexOf(key)}]`;
    const names = [
      ...(groups["whole"] === undefined ? [] : [`default: ${groups["whole"]}`]),
      ...namedImports(groups["some"] ?? ""),
    ];
    if (groups["all"] !== undefined) {
      bindings.push(`${groups["all"]} = ${module}`);
    }
    if (names.length > 0) {
      bindings.push(`{ ${names.join(", ")} } = ${module}`);
    }
  }
  const imports = bindings.length === 0 ? "" : `const ${bindings.join(", ")};\n`;
  const body = text.replace(IMPORT, "").replace(EXPORT, "").replaceAll("import.meta", "importMeta");
  return {
    installed,
    code: `(async function (installed, importMeta) { "use strict";\n${imports}${body}\n})`,
  };
};

type BuildRequest = {
  readonly files: ReadonlyArray<string>;
  readonly root: string;
  readonly replaced: ReadonlyMap<string, string>;
  readonly onInstalled?: (key: string, path: string) => void;
};

const build = async ({
  files,
  root,
  replaced,
  onInstalled,
}: BuildRequest): Promise<ReadonlyArray<Bun.BuildArtifact>> => {
  let vitestUser: string | undefined;
  const { outputs } = await Bun.build({
    entrypoints: [...files],
    root,
    naming: "[dir]/[name].[ext]",
    format: "esm",
    target: "bun",
    plugins: [
      leaveInstalled(onInstalled, (importer) => {
        vitestUser ??= importer;
      }),
    ],
    files: Object.fromEntries(replaced),
    ignoreDCEAnnotations: true,
    define: {
      ...READ_NODE_ENV,
      "import.meta.env": "__viteEnv",
      "import.meta.glob": "__viteGlob",
    },
  });
  if (vitestUser !== undefined) {
    throw new Refusal(
      `${vitestUser} imports Vitest, which the engine does not run`,
      "Import oracleProperty and fc from @stacbuild/starship/oracle, and keep other tests out of the oracle file.",
    );
  }
  return outputs;
};

const bundleOf = async (
  id: string,
  file: string,
  built: Bun.BuildArtifact | undefined,
): Promise<Bundle> => {
  const text = (await built?.text()) ?? "";
  const viteOnly = VITE_ONLY.exec(text)?.groups?.["name"]?.toLowerCase();
  if (viteOnly !== undefined) {
    throw new Refusal(
      `${file} uses import.meta.${viteOnly}, which only Vite provides`,
      "Read process.env, or pass the value in, so that the code runs without Vite.",
    );
  }
  return { id, file, ...asFunction(text) };
};

export const failingBundle = (file: string, message: string): Bundle => ({
  id: file,
  file,
  installed: [],
  code: `(async function () { throw new Error(${JSON.stringify(message)}); })`,
});

export const bundleFile = async ({
  file,
  id = file,
  ...request
}: BundleRequest): Promise<Bundle> => {
  const [built] = await build({ files: [file], root: dirname(file), ...request });
  return bundleOf(id, file, built);
};

export const bundleFiles = async (
  files: ReadonlyArray<string>,
  root: string,
  replaced: ReadonlyMap<string, string>,
): Promise<ReadonlyArray<Bundle>> => {
  const names = files.map((file) => `./${relative(root, file).replace(SCRIPT, ".js")}`);
  const isTogether =
    files.length > 1 &&
    new Set(names).size === files.length &&
    names.every((name) => !name.startsWith("./.."));
  const outputs = isTogether ? await build({ files, root, replaced }) : [];
  const byName = new Map(outputs.map((output) => [output.path, output]));
  return Promise.all(
    files.map((file, index) => {
      const built = byName.get(names[index] ?? "");
      return built === undefined ? bundleFile({ file, replaced }) : bundleOf(file, file, built);
    }),
  );
};
