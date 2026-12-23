import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Option, Predicate, Result, Schema } from "effect";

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

const TsconfigFile = Schema.Struct({
  extends: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
  compilerOptions: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json)),
  files: Schema.optionalKey(Schema.Array(Schema.String)),
  include: Schema.optionalKey(Schema.Array(Schema.String)),
  references: Schema.optionalKey(Schema.Array(Schema.Struct({ path: Schema.String }))),
});

type TsconfigFile = typeof TsconfigFile.Type;

const PathMappings = Schema.Record(Schema.String, Schema.Array(Schema.String));

type Chain = {
  readonly options: Readonly<Record<string, TsconfigValue>>;
  readonly origins: Readonly<Record<string, string>>;
};

const decodeFile = Schema.decodeUnknownResult(TsconfigFile);

const decodeMappings = Schema.decodeUnknownOption(PathMappings);

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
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
  if (spec.startsWith(".") || isAbsolute(spec)) {
    const path = resolve(dir, spec);
    return [path, `${path}.json`].find(isFile);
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

function merged<V>(records: ReadonlyArray<Readonly<Record<string, V>>>): Record<string, V> {
  return Object.fromEntries(records.flatMap((record) => Object.entries(record)));
}

export function tsconfigResolver(root: string): TsconfigResolver {
  const parsed = new Map<string, Result.Result<TsconfigFile, string>>();
  const display = (path: string): string => {
    const rel = relative(root, path).replaceAll("\\", "/");
    return rel === "" ? "." : rel.startsWith("..") || isAbsolute(rel) ? path : rel;
  };

  const read = (path: string): Result.Result<TsconfigFile, string> => {
    const cached = parsed.get(path) ?? parseFile(path, display(path));
    parsed.set(path, cached);
    return cached;
  };

  const chainOf = (path: string, stack: ReadonlyArray<string>): Result.Result<Chain, string> => {
    if (stack.includes(path)) {
      return Result.fail(
        `extends cycle: ${[...stack.slice(stack.indexOf(path)), path].map(display).join(" -> ")}`,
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
      options: merged([...parents.map((parent) => parent.options), own]),
      origins: merged([
        ...parents.map((parent) => parent.origins),
        Object.fromEntries(Object.keys(own).map((key) => [key, path])),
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
      origins: Object.fromEntries(
        Object.entries(chain.success.origins).map(([key, origin]) => [key, display(origin)]),
      ),
      paths: pathsOf(chain.success),
      isSolution,
      references:
        own !== undefined && Result.isSuccess(own)
          ? (own.success.references ?? []).map(({ path }) => path)
          : [],
    };
  };
}

export function resolveTsconfig(root: string, file: string): TsconfigResolution {
  return tsconfigResolver(root)(file);
}
