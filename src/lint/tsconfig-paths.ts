import { readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Option, Predicate, Schema } from "effect";

export type TsconfigPaths = {
  readonly base: string;
  readonly mappings: Readonly<Record<string, ReadonlyArray<string>>>;
};

const Tsconfig = Schema.Struct({
  extends: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  compilerOptions: Schema.optionalKey(
    Schema.Struct({
      baseUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
      paths: Schema.optionalKey(
        Schema.NullOr(Schema.Record(Schema.String, Schema.Array(Schema.String))),
      ),
    }),
  ),
});

type Tsconfig = typeof Tsconfig.Type;

type Layer = {
  readonly dir: string;
  readonly options: NonNullable<Tsconfig["compilerOptions"]>;
};

const CONFIG_DIR = /^\$\{configDir\}/;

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
  if (!specifier.startsWith(".") && !isAbsolute(specifier)) {
    return resolvePackage(specifier, dir);
  }
  const path = resolve(dir, specifier);
  return [path, `${path}.json`].find(isFile);
}

function extendsOf({ extends: extended = [] }: Tsconfig): ReadonlyArray<string> {
  return Predicate.isString(extended) ? [extended] : extended;
}

function repositoryPath(root: string, path: string): string {
  const rel = relative(root, path).replaceAll("\\", "/");
  return rel === "" ? "." : rel === ".." || rel.startsWith("../") ? path : rel;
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
    const inherited = extendsOf(file)
      .flatMap((specifier) => extendedFile(specifier, dir) ?? [])
      .flatMap((target) => layersOf(target, [...extending, path]));
    return [...inherited, { dir, options: file.compilerOptions ?? {} }];
  };

  return (workspaceDir) => {
    const configDir = join(root, workspaceDir);
    const layers = layersOf(join(configDir, "tsconfig.json"), []);
    const declaring = layers.findLast(({ options }) => options.paths !== undefined);
    const mappings = Object.entries(declaring?.options.paths ?? {});
    if (declaring === undefined || mappings.length === 0) {
      return undefined;
    }
    const based = layers.findLast(({ options }) => options.baseUrl !== undefined);
    const baseUrl = based?.options.baseUrl ?? undefined;
    const base =
      based === undefined || baseUrl === undefined
        ? declaring.dir
        : resolve(
            based.dir,
            baseUrl.replace(CONFIG_DIR, () => configDir),
          );
    const targetFrom = (target: string): string =>
      CONFIG_DIR.test(target)
        ? relative(
            base,
            target.replace(CONFIG_DIR, () => configDir),
          )
        : target;
    return {
      base: repositoryPath(root, base),
      mappings: Object.fromEntries(
        mappings.map(([pattern, targets]) => [pattern, targets.map(targetFrom)]),
      ),
    };
  };
}
