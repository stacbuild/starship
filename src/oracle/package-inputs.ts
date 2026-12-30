import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { Array, Function, Option, Order, Record, Result, Schema, String } from "effect";
import { digestOf, sha256 } from "./digests.ts";
import { FRAMEWORK_OWNER, starshipKey, starshipPackageRoot } from "./engine/build.ts";
import type { RunModules } from "./engine/installed-imports.ts";
import { findRunModules } from "./engine/installed-imports.ts";
import type { Environment } from "./environment.ts";
import type { DependencyContext } from "./installed-packages.ts";
import { dependencyContext, resolvedPackageClosure } from "./installed-packages.ts";
import { manifestDigests } from "./manifest-digest.ts";
import { SCHEMA_MISTAKES } from "./schema-mistakes.ts";

type InputsRequest = {
  readonly root: string;
  readonly directory: string;
  readonly judged: ReadonlyArray<string>;
  readonly settings: ReadonlyArray<string>;
  readonly env: Environment;
  readonly context?: DependencyContext;
};

export type InputParts = {
  readonly engine: string;
  readonly dependencies: string;
  readonly sources: string;
  readonly config: string;
  readonly settings: string;
  readonly env: string;
};

export type PackageInputs = {
  readonly key: string;
  readonly packageId: string;
  readonly files: ReadonlyArray<string>;
  readonly parts: InputParts;
  readonly run: RunModules;
};

type PackageInputsLookup =
  | { readonly kind: "ready"; readonly inputs: PackageInputs }
  | { readonly kind: "unkeyed"; readonly reason: string };

const INSTALLED = "/node_modules/";
const PACKAGE_ID_LENGTH = 16;

const MACHINE_ENV: ReadonlySet<string> = new Set([
  "APPDATA",
  "CI",
  "COLORTERM",
  "COMSPEC",
  "FORCE_COLOR",
  "GITHUB_ACTIONS",
  "HOME",
  "HOMEDRIVE",
  "HOMEPATH",
  "LANG",
  "LANGUAGE",
  "LOCALAPPDATA",
  "LOGNAME",
  "NO_COLOR",
  "PATH",
  "PATHEXT",
  "PROGRAMDATA",
  "SHELL",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "TEMP",
  "TERM",
  "TMP",
  "TMPDIR",
  "USER",
  "USERPROFILE",
  "WINDIR",
]);

const LOCALE = "LC_";

const Extending = Schema.Struct({
  extends: Schema.optionalKey(Schema.Union([Schema.String, Schema.Array(Schema.String)])),
});

const DeclaredManifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.optionalKey(Schema.String),
    dependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    devDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    peerDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
    optionalDependencies: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  }),
);

const decodeExtending = Schema.decodeUnknownOption(Extending);
const decodeDeclaredManifest = Schema.decodeUnknownOption(DeclaredManifest);

export const isWithin: {
  (directory: string): (path: string) => boolean;
  (path: string, directory: string): boolean;
} = Function.dual(
  2,
  (path: string, directory: string): boolean =>
    path === directory || String.startsWith(`${directory}${sep}`)(path),
);

const canonicalPath = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const declaredIn = (directory: string): typeof DeclaredManifest.Type | undefined => {
  try {
    return Option.getOrUndefined(
      decodeDeclaredManifest(readFileSync(join(directory, "package.json"), "utf8")),
    );
  } catch {
    return undefined;
  }
};

const declaredDependencyNames = (directory: string): ReadonlySet<string> => {
  const manifest = declaredIn(directory);
  return new Set([
    ...Record.keys(manifest?.dependencies ?? {}),
    ...Record.keys(manifest?.devDependencies ?? {}),
    ...Record.keys(manifest?.peerDependencies ?? {}),
    ...Record.keys(manifest?.optionalDependencies ?? {}),
  ]);
};

const typeProgram = async (config: string): Promise<ReadonlyArray<string> | undefined> => {
  const child = Bun.spawn(
    [process.execPath, "check", "-p", config, "--no-script", "--no-pretty", "--listFilesOnly"],
    {
      env: { ...process.env, BUN_BE_BUN: "1" },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    },
  );
  const listed = await new Response(child.stdout).text();
  return (await child.exited) === 0
    ? Array.filter(String.split(listed, "\n"), (line) => isAbsolute(line))
    : undefined;
};

const directoriesUpTo = (root: string, files: Iterable<string>): ReadonlySet<string> => {
  const directories = new Set([root]);
  for (const file of files) {
    let directory = dirname(file);
    while (!directories.has(directory) && !String.startsWith("..")(relative(root, directory))) {
      directories.add(directory);
      directory = dirname(directory);
    }
  }
  return directories;
};

const resolveConfig = (specifier: string, from: string): string | undefined => {
  for (const name of [specifier, `${specifier}.json`]) {
    try {
      return Bun.resolveSync(name, dirname(from));
    } catch {
      continue;
    }
  }
  return undefined;
};

const extendedBy = (config: string): ReadonlyArray<string> => {
  try {
    const parsed = decodeExtending(Bun.JSONC.parse(readFileSync(config, "utf8")));
    return Option.match(parsed, {
      onNone: () => [],
      onSome: ({ extends: bases = [] }) =>
        Array.flatMap([bases].flat(), (base) => {
          const resolved = resolveConfig(base, config);
          return resolved === undefined ? [] : [resolved];
        }),
    });
  } catch {
    return [];
  }
};

type ConfigGraph = {
  readonly local: ReadonlySet<string>;
  readonly installed: ReadonlySet<string>;
};

const withBases = (root: string, configs: ReadonlyArray<string>): ConfigGraph => {
  const seen = new Set(configs);
  const local = new Set<string>();
  const installed = new Set<string>();
  for (const config of seen) {
    const canonical = canonicalPath(config);
    if (!String.includes(INSTALLED)(canonical) && isWithin(canonical, root)) {
      local.add(canonical);
    } else {
      installed.add(config);
    }
    for (const base of extendedBy(config)) {
      seen.add(base);
    }
  }
  return { local, installed };
};

const settingsOfEnv = (env: InputsRequest["env"]): ReadonlyArray<string> =>
  Array.sort(
    Array.map(
      Array.filter(
        Record.toEntries(env),
        ([name, value]) =>
          value !== undefined &&
          !MACHINE_ENV.has(String.toUpperCase(name)) &&
          !String.startsWith(LOCALE)(String.toUpperCase(name)),
      ),
      ([name, value]) => `${name}=${value}`,
    ),
    Order.String,
  );

export const inputsOf = async ({
  judged,
  settings,
  env,
  context,
  ...request
}: InputsRequest): Promise<PackageInputsLookup> => {
  const root = realpathSync(request.root);
  const directory = realpathSync(request.directory);
  const config = join(directory, "tsconfig.json");
  if (!existsSync(config)) {
    return { kind: "unkeyed", reason: "no tsconfig.json" };
  }
  const judgedPaths = Array.map(judged, (file) => join(directory, file));
  const [listed, runModules] = await Promise.all([
    typeProgram(config),
    findRunModules(judgedPaths),
  ]);
  const runtimeInstalled = runModules.installed;
  if (listed === undefined) {
    return { kind: "unkeyed", reason: "tsconfig.json check failed" };
  }
  const starshipRoot = starshipPackageRoot();
  const program = Array.filter(
    listed,
    (path) =>
      !String.includes(INSTALLED)(path) && (isWithin(path, root) || !isWithin(path, starshipRoot)),
  );
  const known = new Set(program);
  if (!Array.every(judgedPaths, (file) => known.has(file))) {
    return { kind: "unkeyed", reason: "tsconfig.json omits an oracle or source file" };
  }
  const directories = [...directoriesUpTo(root, program)];
  const tsconfigs = Array.map(directories, (path) => join(path, "tsconfig.json"));
  const manifests = Array.sort(
    Array.map(directories, (path) => join(path, "package.json")),
    Order.String,
  );
  const { local: localConfigs, installed: installedConfigs } = withBases(root, tsconfigs);

  const sourceFiles = Array.sort(
    [...new Set([...program, join(directory, SCHEMA_MISTAKES)])],
    Order.String,
  );
  const configFiles = Array.sort(
    [...new Set([...localConfigs, join(root, "bunfig.toml")])],
    Order.String,
  );
  const files = Array.sort([...new Set([...sourceFiles, ...configFiles])], Order.String);

  const resolvedContext = context ?? dependencyContext([root]);
  const owner = Option.getOrUndefined(
    Array.findFirst([...runtimeInstalled], ([key]) => FRAMEWORK_OWNER.test(key)),
  )?.[1];
  const extraDirs = owner === undefined ? [] : [dirname(owner)];
  const dependencySeeds = [
    ...Array.filter(listed, (path) => String.includes(INSTALLED)(path)),
    ...runtimeInstalled.values(),
    ...installedConfigs,
  ];
  const reached = new Set<string>();
  const dependencies = resolvedPackageClosure(dependencySeeds, {
    context: resolvedContext,
    platformIndependent: true,
    extraSearchDirs: [directory],
    skipDirectories: new Set([starshipRoot]),
    allowOptionalPeers: declaredDependencyNames(directory),
    onVisit: (visited) => {
      reached.add(visited);
    },
  });
  const digests = manifestDigests({
    manifests,
    read: [...program, ...localConfigs, ...installedConfigs],
    run: runModules.local,
    isRunKnown: runModules.isComplete,
    installed: reached,
  });

  const parts: InputParts = {
    engine: starshipKey(root, {
      context: resolvedContext,
      platformIndependent: true,
      extraDirs,
    }),
    dependencies: Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(
      dependencies,
    ).pipe(Result.getOrThrow, sha256),
    sources: sha256(
      Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(judged)),
      ...Array.map(sourceFiles, (file) => `${relative(root, file)} ${digestOf(file)}`),
    ),
    config: sha256(
      ...Array.map(configFiles, (file) => `${relative(root, file)} ${digestOf(file)}`),
      ...Array.map(
        manifests,
        (file) => `${relative(root, file)} ${digests.get(file) ?? "missing"}`,
      ),
    ),
    settings: Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(settings).pipe(
      Result.getOrThrow,
      sha256,
    ),
    env: Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))(settingsOfEnv(env)).pipe(
      Result.getOrThrow,
      sha256,
    ),
  };
  const relativeDir = relative(root, directory);
  const key = sha256(
    relativeDir,
    parts.engine,
    parts.dependencies,
    parts.sources,
    parts.config,
    parts.settings,
    parts.env,
  );
  const packageId = String.slice(
    0,
    PACKAGE_ID_LENGTH,
  )(sha256(declaredIn(root)?.name ?? "", declaredIn(directory)?.name ?? "", relativeDir));

  return { kind: "ready", inputs: { key, packageId, files, parts, run: runModules } };
};
