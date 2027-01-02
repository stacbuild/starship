import { Array, Function, Order, Record, Result, Schema, String } from "effect";
import { dirname, relative, resolve } from "node:path";
import { parseSync } from "oxc-parser";
import type { ImportDeclaration, ParseResult, Program } from "oxc-parser";
import { Refusal } from "@tanstack/oracles/oracle-gaps/ending.mjs";
import type { AstNode } from "../ast.ts";
import { single, walk } from "../ast.ts";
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

type Edit = { readonly start: number; readonly end: number; readonly text: string };

const VITE = "__vite";
const VITE_ONLY: ReadonlyMap<string | undefined, string> = new Map([
  [`${VITE}Env`, "env"],
  [`${VITE}Glob`, "glob"],
]);
const SCRIPT = /\.[cm]?[jt]sx?$/;

const parseBundle = (text: string): ParseResult => {
  const parsed = parseSync("bundle.js", text, { sourceType: "module" });
  const [error] = parsed.errors;
  if (error !== undefined && parsed.program.body.length === 0) {
    throw new Error(`the bundle does not parse: ${error.message}`);
  }
  return parsed;
};

const viteOnlyIn = ({ program }: ParseResult): string | undefined => {
  const root = single(program);
  if (root === undefined) {
    return undefined;
  }
  const memberNames = new Set<AstNode | null | undefined>();
  let found: string | undefined;
  walk(root, (node) => {
    if (node.computed === false) {
      memberNames.add(node.type === "MemberExpression" ? node.property : node.key);
    }
    if (node.type === "Identifier" && !memberNames.has(node)) {
      found ??= VITE_ONLY.get(node.name);
    }
    return found === undefined;
  });
  return found;
};

const bindingsOf = (
  { specifiers }: ImportDeclaration,
  module: string,
  text: string,
): ReadonlyArray<string> => {
  const whole: Array<string> = [];
  const names: Array<string> = [];
  for (const specifier of specifiers) {
    const { name } = specifier.local;
    if (specifier.type === "ImportNamespaceSpecifier") {
      whole.push(`${name} = ${module}`);
    } else if (specifier.type === "ImportDefaultSpecifier") {
      names.push(`default: ${name}`);
    } else {
      const { start, end } = specifier.imported;
      names.push(`${String.slice(start, end)(text)}: ${name}`);
    }
  }
  return names.length === 0 ? whole : [...whole, `{ ${Array.join(names, ", ")} } = ${module}`];
};

const withEdits = (text: string, edits: ReadonlyArray<Edit>): string => {
  const parts: Array<string> = [];
  let from = 0;
  for (const edit of Array.sort(
    edits,
    Order.mapInput(Order.Number, ({ start }: Edit) => start),
  )) {
    parts.push(String.slice(from, edit.start)(text), edit.text);
    from = edit.end;
  }
  return Array.join([...parts, String.slice(from)(text)], "");
};

const moduleStatements = (
  { body }: Program,
  text: string,
): Pick<Bundle, "installed"> & {
  readonly bindings: ReadonlyArray<string>;
  readonly removed: ReadonlyArray<Edit>;
} => {
  const installed: Array<string> = [];
  const bindings: Array<string> = [];
  const removed: Array<Edit> = [];
  const moduleOf = (path: string): string => {
    const key = installedKey(path);
    if (!installed.includes(key)) {
      installed.push(key);
    }
    return `installed[${installed.indexOf(key)}]`;
  };
  for (const statement of body) {
    const { type, start, end } = statement;
    if (type === "ImportDeclaration") {
      bindings.push(...bindingsOf(statement, moduleOf(statement.source.value), text));
      removed.push({ start, end, text: "" });
    } else if (type === "ExportAllDeclaration") {
      moduleOf(statement.source.value);
      removed.push({ start, end, text: "" });
    } else if (type === "ExportNamedDeclaration" || type === "ExportDefaultDeclaration") {
      if (type === "ExportNamedDeclaration" && statement.source !== null) {
        moduleOf(statement.source.value);
      }
      removed.push({ start, end: statement.declaration?.start ?? end, text: "" });
    }
  }
  return { installed, bindings, removed };
};

const asFunction = (
  { program, module }: ParseResult,
  text: string,
): Pick<Bundle, "code" | "installed"> => {
  const { installed, bindings, removed } = moduleStatements(program, text);
  const imports = bindings.length === 0 ? "" : `const ${Array.join(bindings, ", ")};\n`;
  const metas = Array.map(module.importMetas, ({ start, end }) => ({
    start,
    end,
    text: "importMeta",
  }));
  return {
    installed,
    code: `(async function (installed, importMeta) { "use strict";\n${imports}${withEdits(text, [...removed, ...metas])}\n})`,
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
    files: Record.fromEntries(replaced),
    ignoreDCEAnnotations: true,
    metafile: onLoaded !== undefined,
    define: {
      ...READ_NODE_ENV,
      "import.meta.env": `${VITE}Env`,
      "import.meta.glob": `${VITE}Glob`,
    },
  });
  if (vitestUser !== undefined) {
    throw new Refusal(
      `${vitestUser} imports Vitest, which the engine does not run`,
      "Import oracleProperty and fc from @stacbuild/starship/oracle, and keep other tests out of the oracle file.",
    );
  }
  onLoaded?.(
    Array.filter(
      Array.map(Record.keys(metafile?.inputs ?? {}), (path) => resolve(path)),
      (path) => !String.includes(INSTALLED)(path),
    ),
  );
  return outputs;
};

const bundleOf = async (
  id: string,
  file: string,
  built: Bun.BuildArtifact | undefined,
): Promise<Bundle> => {
  const text = (await built?.text()) ?? "";
  const parsed = parseBundle(text);
  const viteOnly = String.includes(VITE)(text) ? viteOnlyIn(parsed) : undefined;
  if (viteOnly !== undefined) {
    throw new Refusal(
      `${file} uses import.meta.${viteOnly}, which only Vite provides`,
      "Read process.env, or pass the value in, so that the code runs without Vite.",
    );
  }
  return { id, file, ...asFunction(parsed, text) };
};

export const failingBundle: {
  (message: string): (file: string) => Bundle;
  (file: string, message: string): Bundle;
} = Function.dual(2, (file: string, message: string): Bundle => ({
  id: file,
  file,
  installed: [],
  code: `(async function () { throw new Error(${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(message))}); })`,
}));

export const bundleFile = async ({
  file,
  id = file,
  ...request
}: BundleRequest): Promise<Bundle> => {
  const [built] = await build({ files: [file], root: dirname(file), ...request });
  return bundleOf(id, file, built);
};

export const bundleFiles: {
  (
    root: string,
    replaced: ReadonlyMap<string, string>,
    onLoaded?: OnLoaded,
  ): (files: ReadonlyArray<string>) => Promise<ReadonlyArray<Bundle>>;
  (
    files: ReadonlyArray<string>,
    root: string,
    replaced: ReadonlyMap<string, string>,
    onLoaded?: OnLoaded,
  ): Promise<ReadonlyArray<Bundle>>;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  async (
    files: ReadonlyArray<string>,
    root: string,
    replaced: ReadonlyMap<string, string>,
    onLoaded?: OnLoaded,
  ): Promise<ReadonlyArray<Bundle>> => {
    const names = Array.map(
      files,
      (file) => `./${String.replace(SCRIPT, ".js")(relative(root, file))}`,
    );
    const isTogether =
      files.length > 1 &&
      new Set(names).size === files.length &&
      Array.every(names, (name) => !String.startsWith("./..")(name));
    const outputs = isTogether ? await build({ files, root, replaced, onLoaded }) : [];
    const byName = new Map(Array.map(outputs, (output) => [output.path, output]));
    return Promise.all(
      Array.map(files, (file, index) => {
        const built = byName.get(names[index] ?? "");
        return built === undefined
          ? bundleFile({ file, replaced, onLoaded })
          : bundleOf(file, file, built);
      }),
    );
  },
);
