import { dirname, relative, resolve } from "node:path";
import { Refusal } from "@tanstack/oracles/oracle-gaps/ending.mjs";
import { INSTALLED, READ_NODE_ENV, installedKey, leaveInstalled } from "./installed-imports.ts";
import type { Bundle } from "./messages.ts";

type BundleRequest = {
  readonly file: string;
  readonly id?: string;
  readonly replaced: ReadonlyMap<string, string>;
  readonly onInstalled?: (key: string, path: string) => void;
  readonly onLoaded?: OnLoaded | undefined;
};

type OnLoaded = (paths: ReadonlyArray<string>) => void;

const VITE_ONLY = /\b__vite(?<name>Env|Glob)\b/;
const IMPORT =
  /^import\s*(?:(?<whole>[\w$]+)\s*,?\s*)?(?:\*\s*as\s+(?<all>[\w$]+)|\{(?<some>[^}]*)\})?\s*(?:from\s*)?"(?<path>[^"\n]+)";?$/gm;
const SCRIPT = /\.[cm]?[jt]sx?$/;
const EXPORT = /^export\s*\{[^}]*\};?$/gm;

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
  readonly onLoaded?: OnLoaded | undefined;
};

const build = async ({
  files,
  root,
  replaced,
  onInstalled,
  onLoaded,
}: BuildRequest): Promise<ReadonlyArray<Bun.BuildArtifact>> => {
  let vitestUser: string | undefined;
  const { outputs, metafile } = await Bun.build({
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
    metafile: onLoaded !== undefined,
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
  onLoaded?.(
    Object.keys(metafile?.inputs ?? {})
      .map((path) => resolve(path))
      .filter((path) => !path.includes(INSTALLED)),
  );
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
  onLoaded?: OnLoaded,
): Promise<ReadonlyArray<Bundle>> => {
  const names = files.map((file) => `./${relative(root, file).replace(SCRIPT, ".js")}`);
  const isTogether =
    files.length > 1 &&
    new Set(names).size === files.length &&
    names.every((name) => !name.startsWith("./.."));
  const outputs = isTogether ? await build({ files, root, replaced, onLoaded }) : [];
  const byName = new Map(outputs.map((output) => [output.path, output]));
  return Promise.all(
    files.map((file, index) => {
      const built = byName.get(names[index] ?? "");
      return built === undefined
        ? bundleFile({ file, replaced, onLoaded })
        : bundleOf(file, file, built);
    }),
  );
};
