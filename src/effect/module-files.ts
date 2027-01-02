import { statSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { Array, Option, Predicate, Record, Schema, String } from "effect";

const TargetTable = Schema.Record(Schema.String, Schema.Array(Schema.String));

type TargetTable = typeof TargetTable.Type;

const ModulePackage = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  exports: TargetTable,
  main: Schema.optionalKey(Schema.String),
  imports: Schema.optionalKey(TargetTable),
  paths: Schema.optionalKey(Schema.Struct({ base: Schema.String, mappings: TargetTable })),
});

type ModulePackage = typeof ModulePackage.Type;

const ModuleOptions = Schema.Struct({
  root: Schema.String,
  packages: Schema.Array(ModulePackage),
});

export type ModuleOptions = typeof ModuleOptions.Type;

export const MODULE_OPTION_SCHEMA = {
  type: "object",
  properties: {
    root: { type: "string" },
    packages: { type: "array", items: { type: "object" } },
  },
  additionalProperties: false,
};

const decodeOptions = Schema.decodeUnknownOption(ModuleOptions);

const decoded = new WeakMap<object, ModuleOptions | undefined>();

export function moduleOptions(
  options: ReadonlyArray<unknown> | undefined,
): ModuleOptions | undefined {
  const first = options?.[0];
  if (!Predicate.isObject(first)) {
    return undefined;
  }
  if (!decoded.has(first)) {
    decoded.set(first, Option.getOrUndefined(decodeOptions(first)));
  }
  return decoded.get(first);
}

const SOURCE_FILE = /(?<!\.d)\.[cm]?[jt]sx?$/;

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

const COMPILED_EXTENSION = /\.([cm]?)js(x?)$/;

const BUILD_OUTPUT = /^(?:\.\/)?(?:build|dist|lib|out)\//;

function sourceCandidates(base: string): ReadonlyArray<string> {
  const compiled = COMPILED_EXTENSION.test(extname(base));
  return [
    base,
    ...(compiled
      ? [
          String.replace(COMPILED_EXTENSION, ".$1ts$2")(base),
          String.replace(COMPILED_EXTENSION, ".tsx")(base),
        ]
      : []),
    ...Array.map(SOURCE_EXTENSIONS, (extension) => base + extension),
    ...Array.map(SOURCE_EXTENSIONS, (extension) => join(base, `index${extension}`)),
  ];
}

function isSourceFile(path: string): boolean {
  try {
    return SOURCE_FILE.test(path) && statSync(path, { throwIfNoEntry: false })?.isFile() === true;
  } catch {
    return false;
  }
}

function firstSource(bases: ReadonlyArray<string>): string | undefined {
  return Option.getOrUndefined(
    Array.findFirst(Array.flatMap(bases, sourceCandidates), isSourceFile),
  );
}

function matchedTargets(table: TargetTable | undefined, key: string): ReadonlyArray<string> {
  const entries = Record.toEntries(table ?? {});
  const exact = Option.getOrUndefined(Array.findFirst(entries, ([pattern]) => pattern === key));
  if (exact !== undefined) {
    return exact[1];
  }
  let longest = -1;
  let matched: ReadonlyArray<string> = [];
  for (const [pattern, targets] of entries) {
    const [prefix = "", suffix] = String.split(pattern, "*");
    if (
      suffix !== undefined &&
      prefix.length > longest &&
      key.length >= prefix.length + suffix.length &&
      String.startsWith(prefix)(key) &&
      String.endsWith(suffix)(key)
    ) {
      const middle = String.slice(prefix.length, key.length - suffix.length)(key);
      longest = prefix.length;
      matched = Array.map(targets, (target) => Array.join(String.split(target, "*"), middle));
    }
  }
  return matched;
}

function contains(dir: string, file: string): boolean {
  const rel = relative(dir, file);
  return rel !== ".." && !/^\.\.[\\/]/.test(rel) && !isAbsolute(rel);
}

function importingPackage(
  { root, packages }: ModuleOptions,
  fromFile: string,
): ModulePackage | undefined {
  let owner: ModulePackage | undefined;
  for (const candidate of packages) {
    if (
      contains(resolve(root, candidate.dir), fromFile) &&
      (owner === undefined || candidate.dir.length > owner.dir.length || owner.dir === ".")
    ) {
      owner = candidate;
    }
  }
  return owner;
}

function packageTargets(pkg: ModulePackage, specifier: string): ReadonlyArray<string> {
  const subpath = `.${String.slice(pkg.name.length)(specifier)}`;
  const declared =
    Record.keys(pkg.exports).length > 0
      ? matchedTargets(pkg.exports, subpath)
      : [subpath === "." ? (pkg.main ?? "index") : subpath];
  return Array.flatMap(declared, (target) => [
    target,
    String.replace(BUILD_OUTPUT, "src/")(target),
  ]);
}

type ModuleImport = {
  readonly options: ModuleOptions | undefined;
  readonly fromFile: string;
  readonly specifier: string;
};

export function importedFile({ options, fromFile, specifier }: ModuleImport): string | undefined {
  const module = String.replace(/\?.*$/, "")(specifier);
  if (/^\.{1,2}(?:\/|$)/.test(module)) {
    return firstSource([resolve(dirname(fromFile), module)]);
  }
  if (options === undefined) {
    return undefined;
  }
  const { root, packages } = options;
  const importer = importingPackage(options, fromFile);
  const aliased = firstSource(
    Array.map(matchedTargets(importer?.paths?.mappings, module), (target) =>
      resolve(root, importer?.paths?.base ?? ".", target),
    ),
  );
  if (aliased !== undefined) {
    return aliased;
  }
  if (String.startsWith("#")(module)) {
    return firstSource(
      Array.map(matchedTargets(importer?.imports, module), (target) =>
        resolve(root, importer?.dir ?? ".", target),
      ),
    );
  }
  const imported = Option.getOrUndefined(
    Array.findFirst(
      packages,
      ({ name }) => module === name || String.startsWith(`${name}/`)(module),
    ),
  );
  return imported === undefined
    ? undefined
    : firstSource(
        Array.map(packageTargets(imported, module), (target) =>
          resolve(root, imported.dir, target),
        ),
      );
}
