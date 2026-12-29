import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Array, Function, Option, Predicate, Record, Result, Schema, String } from "effect";

export type TsconfigValue = Schema.Json;

export type TsconfigPaths = {
  readonly base: string;
  readonly mappings: Readonly<Record<string, ReadonlyArray<string>>>;
};

export type ResolvedChain = {
  readonly file: string;
  readonly options: Readonly<Record<string, TsconfigValue>>;
  readonly origins: Readonly<Record<string, string>>;
  readonly paths: TsconfigPaths | undefined;
  readonly isSolution: boolean;
  readonly references: ReadonlyArray<string>;
};

export type UnresolvedChain = { readonly file: string; readonly error: string };

export type TsconfigResolution = ResolvedChain | UnresolvedChain;

export type TsconfigResolver = (file: string) => TsconfigResolution;

type JsonObject = Readonly<Record<string, Schema.Json>>;

const TsconfigFile = Schema.Struct({
  extends: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  compilerOptions: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  files: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  include: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  references: Schema.Struct({ path: Schema.String }).pipe(Schema.Array, Schema.optionalKey),
});

type TsconfigFile = typeof TsconfigFile.Type;

const PathMappings = Schema.Record(Schema.String, Schema.Array(Schema.String));

type Layer = {
  readonly options: Readonly<Record<string, TsconfigValue>>;
  readonly ownPlugins: TsconfigValue | undefined;
};

type Chain = Layer & {
  readonly origins: Readonly<Record<string, string>>;
};

const decodeFile = Schema.decodeUnknownResult(TsconfigFile);

const decodeMappings = Schema.decodeUnknownOption(PathMappings);

const isJsonObject = (value: Schema.Json | undefined): value is JsonObject =>
  Predicate.isObject(value);

const isJsonArray = (value: Schema.Json | undefined): value is ReadonlyArray<Schema.Json> =>
  Array.isArray(value);

const isEffectPlugin = (value: Schema.Json): value is JsonObject =>
  isJsonObject(value) && value.name === "@effect/language-service";

function mergeJsonObjects(parent: JsonObject, child: JsonObject): Record<string, Schema.Json> {
  return Record.fromEntries([...Record.toEntries(parent), ...Record.toEntries(child)]);
}

function mergeEffectField(
  key: string,
  parent: Schema.Json | undefined,
  child: Schema.Json,
): Schema.Json {
  if (key === "diagnosticSeverity" && isJsonObject(parent) && isJsonObject(child)) {
    return mergeJsonObjects(parent, child);
  }
  if (key === "overrides" && isJsonArray(parent) && isJsonArray(child)) {
    return [...parent, ...child];
  }
  return child;
}

function mergeEffectPlugin(parent: JsonObject, child: JsonObject, own: JsonObject): JsonObject {
  return mergeJsonObjects(
    parent,
    Record.fromEntries(
      Array.flatMap(Record.toEntries(child), ([key, value]): Array<[string, Schema.Json]> =>
        own[key] === undefined ? [] : [[key, mergeEffectField(key, parent[key], value)]],
      ),
    ),
  );
}

function activeEffectPlugin(plugins: TsconfigValue | undefined): JsonObject | undefined {
  const plugin = isJsonArray(plugins)
    ? Option.getOrUndefined(Array.findFirst(plugins, isEffectPlugin))
    : undefined;
  return plugin?.diagnosticSeverity === null ? undefined : plugin;
}

function mergePlugins(
  parent: TsconfigValue | undefined,
  child: TsconfigValue,
  own: TsconfigValue | undefined,
): TsconfigValue {
  const parentEffect = activeEffectPlugin(parent);
  if (parent === undefined || parentEffect === undefined) {
    return child;
  }
  if (own === undefined) {
    return activeEffectPlugin(child) === undefined ? parent : child;
  }
  const ownEffect = isJsonArray(own)
    ? Option.getOrUndefined(Array.findFirst(own, isEffectPlugin))
    : undefined;
  return ownEffect === undefined || !isJsonArray(child)
    ? child
    : Array.map(child, (entry) =>
        isEffectPlugin(entry) ? mergeEffectPlugin(parentEffect, entry, ownEffect) : entry,
      );
}

function mergeCompilerOptions(layers: ReadonlyArray<Layer>): Record<string, TsconfigValue> {
  const out: Record<string, TsconfigValue> = {};
  for (const { options, ownPlugins } of layers) {
    for (const [key, value] of Record.toEntries(options)) {
      out[key] = key === "plugins" ? mergePlugins(out.plugins, value, ownPlugins) : value;
    }
  }
  return out;
}

function mergedOrigins(
  records: ReadonlyArray<Readonly<Record<string, string>>>,
): Record<string, string> {
  return Record.fromEntries(Array.flatMap(records, (record) => Record.toEntries(record)));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : `${error}`;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function resolvePackage(spec: string, dir: string): string | undefined {
  for (const candidate of [spec, `${spec}.json`, `${spec}/tsconfig.json`]) {
    try {
      return Bun.resolveSync(candidate, dir);
    } catch {
      continue;
    }
  }
  return undefined;
}

function locate(spec: string, dir: string): string | undefined {
  if (String.startsWith(".")(spec) || isAbsolute(spec)) {
    const path = resolve(dir, spec);
    return Option.getOrUndefined(Array.findFirst([path, `${path}.json`], isFile));
  }
  return resolvePackage(spec, dir);
}

function parseFile(path: string, shown: string): Result.Result<TsconfigFile, string> {
  if (!existsSync(path)) {
    return Result.fail(`${shown} does not exist`);
  }
  try {
    return Result.mapError(
      decodeFile(Bun.JSONC.parse(readFileSync(path, "utf8"))),
      (error) => `${shown} has an unreadable extends or compilerOptions: ${error.message}`,
    );
  } catch (error) {
    return Result.fail(`${shown} is not valid JSONC: ${messageOf(error)}`);
  }
}

export function tsconfigResolver(root: string): TsconfigResolver {
  const parsed = new Map<string, Result.Result<TsconfigFile, string>>();
  const display = (path: string): string => {
    const rel = String.replaceAll("\\", "/")(relative(root, path));
    return rel === "" ? "." : String.startsWith("..")(rel) || isAbsolute(rel) ? path : rel;
  };

  const read = (path: string): Result.Result<TsconfigFile, string> => {
    const cached = parsed.get(path) ?? parseFile(path, display(path));
    parsed.set(path, cached);
    return cached;
  };

  const chainOf = (path: string, stack: ReadonlyArray<string>): Result.Result<Chain, string> => {
    if (Array.contains(stack, path)) {
      const start = Option.getOrElse(
        Array.findFirstIndex(stack, (item) => item === path),
        () => 0,
      );
      return Result.fail(
        `extends cycle: ${Array.join(Array.map([...Array.drop(stack, start), path], display), " -> ")}`,
      );
    }
    const file = read(path);
    if (Result.isFailure(file)) {
      return Result.fail(file.failure);
    }
    const extended = file.success.extends ?? [];
    const specs = Predicate.isString(extended) ? [extended] : extended;
    const parents: Array<Chain> = [];
    for (const spec of specs) {
      const target = locate(spec, dirname(path));
      if (target === undefined) {
        return Result.fail(`${display(path)} extends "${spec}", which does not resolve`);
      }
      const parent = chainOf(target, [...stack, path]);
      if (Result.isFailure(parent)) {
        return parent;
      }
      parents.push(parent.success);
    }
    const own = file.success.compilerOptions ?? {};
    return Result.succeed({
      options: mergeCompilerOptions([...parents, { options: own, ownPlugins: own.plugins }]),
      ownPlugins: own.plugins,
      origins: mergedOrigins([
        ...Array.map(parents, (parent) => parent.origins),
        Record.fromEntries(Array.map(Record.keys(own), (key): [string, string] => [key, path])),
      ]),
    });
  };

  const pathsOf = (chain: Chain): TsconfigPaths | undefined => {
    const mappings = decodeMappings(chain.options.paths);
    const pathsOrigin = chain.origins.paths;
    if (Option.isNone(mappings) || pathsOrigin === undefined) {
      return undefined;
    }
    const baseUrl = chain.options.baseUrl;
    const baseOrigin = chain.origins.baseUrl;
    const base =
      Predicate.isString(baseUrl) && baseOrigin !== undefined
        ? resolve(dirname(baseOrigin), baseUrl)
        : dirname(pathsOrigin);
    return { base: display(base), mappings: mappings.value };
  };

  return (file) => {
    const abs = join(root, file);
    const chain = chainOf(abs, []);
    if (Result.isFailure(chain)) {
      return { file, error: chain.failure };
    }
    const own = parsed.get(abs);
    const isSolution =
      own !== undefined &&
      Result.isSuccess(own) &&
      own.success.files !== undefined &&
      own.success.files.length === 0 &&
      own.success.include === undefined;
    return {
      file,
      options: chain.success.options,
      origins: Record.fromEntries(
        Array.map(Record.toEntries(chain.success.origins), ([key, origin]): [string, string] => [
          key,
          display(origin),
        ]),
      ),
      paths: pathsOf(chain.success),
      isSolution,
      references:
        own !== undefined && Result.isSuccess(own)
          ? Array.map(own.success.references ?? [], ({ path }) => path)
          : [],
    };
  };
}

export const resolveTsconfig: {
  (file: string): (root: string) => TsconfigResolution;
  (root: string, file: string): TsconfigResolution;
} = Function.dual(2, (root: string, file: string): TsconfigResolution =>
  tsconfigResolver(root)(file),
);
