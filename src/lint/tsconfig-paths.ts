import { readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Array, Option, Predicate, Record, Schema, String } from "effect";

export type TsconfigPaths = {
  readonly base: string;
  readonly mappings: Readonly<Record<string, ReadonlyArray<string>>>;
};

const Tsconfig = Schema.Struct({
  extends: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  compilerOptions: Schema.optionalKey(
    Schema.Struct({
      baseUrl: Schema.String.pipe(Schema.NullOr, Schema.optionalKey),
      paths: Schema.Record(Schema.String, Schema.Array(Schema.String)).pipe(
        Schema.NullOr,
        Schema.optionalKey,
      ),
    }),
  ),
});

type Tsconfig = typeof Tsconfig.Type;

type Layer = {
  readonly dir: string;
  readonly options: NonNullable<Tsconfig["compilerOptions"]>;
};

const CONFIG_DIR_TOKEN = "${configDir}";

const decodeTsconfig = Schema.decodeUnknownOption(Tsconfig);

function parseTsconfig(path: string): Tsconfig | undefined {
  try {
    return Option.getOrUndefined(decodeTsconfig(Bun.JSONC.parse(readFileSync(path, "utf8"))));
  } catch {
    return undefined;
  }
}

const isFile = (path: string): boolean =>
  statSync(path, { throwIfNoEntry: false })?.isFile() === true;

function resolvePackage(specifier: string, dir: string): string | undefined {
  for (const candidate of [specifier, `${specifier}.json`, `${specifier}/tsconfig.json`]) {
    try {
      return Bun.resolveSync(candidate, dir);
    } catch {
      continue;
    }
  }
  return undefined;
}

function extendedFile(specifier: string, dir: string): string | undefined {
  if (!String.startsWith(".")(specifier) && !isAbsolute(specifier)) {
    return resolvePackage(specifier, dir);
  }
  const path = resolve(dir, specifier);
  return Option.getOrUndefined(Array.findFirst([path, `${path}.json`], isFile));
}

function extendsOf({ extends: extended = [] }: Tsconfig): ReadonlyArray<string> {
  return Predicate.isString(extended) ? [extended] : extended;
}

function repositoryPath(root: string, path: string): string {
  const rel = String.replaceAll("\\", "/")(relative(root, path));
  return rel === "" ? "." : rel === ".." || String.startsWith("../")(rel) ? path : rel;
}

export function tsconfigPathsReader(
  root: string,
): (workspaceDir: string) => TsconfigPaths | undefined {
  const parsed = new Map<string, Tsconfig | undefined>();
  const read = (path: string): Tsconfig | undefined => {
    if (!parsed.has(path)) {
      parsed.set(path, parseTsconfig(path));
    }
    return parsed.get(path);
  };

  const layersOf = (path: string, extending: ReadonlyArray<string>): ReadonlyArray<Layer> => {
    const file = extending.includes(path) ? undefined : read(path);
    if (file === undefined) {
      return [];
    }
    const dir = dirname(path);
    const targets = Array.flatMap(extendsOf(file), (specifier) => {
      const target = extendedFile(specifier, dir);
      return target === undefined ? [] : [target];
    });
    const inherited = Array.flatMap(targets, (target) => layersOf(target, [...extending, path]));
    return [...inherited, { dir, options: file.compilerOptions ?? {} }];
  };

  return (workspaceDir) => {
    const configDir = join(root, workspaceDir);
    const layers = layersOf(join(configDir, "tsconfig.json"), []);
    const declaring = Option.getOrUndefined(
      Array.findLast(layers, ({ options }) => options.paths !== undefined),
    );
    const mappings = Record.toEntries(declaring?.options.paths ?? {});
    if (declaring === undefined || mappings.length === 0) {
      return undefined;
    }
    const based = Option.getOrUndefined(
      Array.findLast(layers, ({ options }) => options.baseUrl !== undefined),
    );
    const baseUrl = based?.options.baseUrl ?? undefined;
    const expandConfigDir = (value: string): string =>
      String.startsWith(CONFIG_DIR_TOKEN)(value)
        ? `${configDir}${String.slice(CONFIG_DIR_TOKEN.length)(value)}`
        : value;
    const base =
      based === undefined || baseUrl === undefined
        ? declaring.dir
        : resolve(based.dir, expandConfigDir(baseUrl));
    const targetFrom = (target: string): string =>
      String.startsWith(CONFIG_DIR_TOKEN)(target)
        ? relative(base, expandConfigDir(target))
        : target;
    return {
      base: repositoryPath(root, base),
      mappings: Record.fromEntries(
        Array.map(mappings, ([pattern, targets]) => [pattern, Array.map(targets, targetFrom)]),
      ),
    };
  };
}
