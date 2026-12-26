import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { Option, Schema } from "effect";
import { FRAMEWORK_OWNER, starshipKey, starshipPackageRoot } from "./engine/build.ts";
import { findInstalledModulesFor } from "./engine/installed-imports.ts";
import type { Environment } from "./environment.ts";
import type { DependencyContext } from "./installed-packages.ts";
import { dependencyContext, resolvedPackageClosure } from "./installed-packages.ts";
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
};

type PackageInputsLookup =
  | { readonly kind: "ready"; readonly inputs: PackageInputs }
  | { readonly kind: "unkeyed"; readonly reason: string };

const INSTALLED = "/node_modules/";
const PACKAGE_ID_LENGTH = 16;

const RESOLUTION_FIELDS: ReadonlyArray<string> = [
  "browser",
  "exports",
  "imports",
  "main",
  "module",
  "name",
  "sideEffects",
  "type",
  "types",
  "typesVersions",
  "typings",
  "workspaces",
];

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

const PackageRecord = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));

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
const decodePackageRecord = Schema.decodeUnknownOption(PackageRecord);
const decodeDeclaredManifest = Schema.decodeUnknownOption(DeclaredManifest);

export const sha256 = (...parts: ReadonlyArray<string | Uint8Array>): string => {
  const hash = new Bun.CryptoHasher("sha256");
  for (const part of parts) {
    hash.update(part).update("\0");
  }
  return hash.digest("hex");
};

export const digestOf = (path: string): string => {
  try {
    return statSync(path).isDirectory()
      ? `directory ${sha256(...readdirSync(path).toSorted())}`
      : sha256(readFileSync(path));
  } catch {
    return "missing";
  }
};

const isWithin = (path: string, directory: string): boolean =>
  path === directory || path.startsWith(`${directory}${sep}`);

const canonicalPath = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};

const manifestResolutionDigest = (path: string): string => {
  if (!existsSync(path)) {
    return "missing";
  }
  try {
    const raw = readFileSync(path);
    const decoded = decodePackageRecord(raw.toString("utf8"));
    if (Option.isNone(decoded)) {
      return sha256(raw);
    }
    const entries = RESOLUTION_FIELDS.flatMap((field) => {
      const value = decoded.value[field];
      return value === undefined ? [] : [[field, value] as const];
    });
    return sha256(JSON.stringify(entries));
  } catch {
    return "missing";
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
    ...Object.keys(manifest?.dependencies ?? {}),
    ...Object.keys(manifest?.devDependencies ?? {}),
    ...Object.keys(manifest?.peerDependencies ?? {}),
    ...Object.keys(manifest?.optionalDependencies ?? {}),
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
    ? listed.split("\n").filter((line) => isAbsolute(line))
    : undefined;
};

const directoriesUpTo = (root: string, files: Iterable<string>): ReadonlySet<string> => {
  const directories = new Set([root]);
  for (const file of files) {
    let directory = dirname(file);
    while (!directories.has(directory) && !relative(root, directory).startsWith("..")) {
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
        [bases].flat().flatMap((base) => resolveConfig(base, config) ?? []),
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
    if (!canonical.includes(INSTALLED) && isWithin(canonical, root)) {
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
  Object.entries(env)
    .filter(
      ([name, value]) =>
        value !== undefined &&
        !MACHINE_ENV.has(name.toUpperCase()) &&
        !name.toUpperCase().startsWith(LOCALE),
    )
    .map(([name, value]) => `${name}=${value}`)
    .toSorted();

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
  const judgedPaths = judged.map((file) => join(directory, file));
  const [listed, runtimeInstalled] = await Promise.all([
    typeProgram(config),
    findInstalledModulesFor(judgedPaths),
  ]);
  if (listed === undefined) {
    return { kind: "unkeyed", reason: "tsconfig.json check failed" };
  }
  const starshipRoot = starshipPackageRoot();
  const program = listed.filter(
    (path) => !path.includes(INSTALLED) && (isWithin(path, root) || !isWithin(path, starshipRoot)),
  );
  const known = new Set(program);
  if (!judgedPaths.every((file) => known.has(file))) {
    return { kind: "unkeyed", reason: "tsconfig.json omits an oracle or source file" };
  }
  const directories = [...directoriesUpTo(root, program)];
  const tsconfigs = directories.map((path) => join(path, "tsconfig.json"));
  const manifests = directories.map((path) => join(path, "package.json")).toSorted();
  const { local: localConfigs, installed: installedConfigs } = withBases(root, tsconfigs);

  const sourceFiles = [...new Set([...program, join(directory, SCHEMA_MISTAKES)])].toSorted();
  const configFiles = [...new Set([...localConfigs, join(root, "bunfig.toml")])].toSorted();
  const files = [...new Set([...sourceFiles, ...configFiles])].toSorted();

  const resolvedContext = context ?? dependencyContext([root]);
  const owner = [...runtimeInstalled].find(([key]) => FRAMEWORK_OWNER.test(key))?.[1];
  const extraDirs = owner === undefined ? [] : [dirname(owner)];
  const dependencySeeds = [
    ...listed.filter((path) => path.includes(INSTALLED)),
    ...runtimeInstalled.values(),
    ...installedConfigs,
  ];
  const dependencies = resolvedPackageClosure(dependencySeeds, {
    context: resolvedContext,
    platformIndependent: true,
    extraSearchDirs: [directory],
    skipDirectories: new Set([starshipRoot]),
    allowOptionalPeers: declaredDependencyNames(directory),
  });

  const parts: InputParts = {
    engine: starshipKey(root, {
      context: resolvedContext,
      platformIndependent: true,
      extraDirs,
    }),
    dependencies: sha256(JSON.stringify(dependencies)),
    sources: sha256(
      JSON.stringify(judged),
      ...sourceFiles.map((file) => `${relative(root, file)} ${digestOf(file)}`),
    ),
    config: sha256(
      ...configFiles.map((file) => `${relative(root, file)} ${digestOf(file)}`),
      ...manifests.map((file) => `${relative(root, file)} ${manifestResolutionDigest(file)}`),
    ),
    settings: sha256(JSON.stringify(settings)),
    env: sha256(JSON.stringify(settingsOfEnv(env))),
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
  const packageId = sha256(
    declaredIn(root)?.name ?? "",
    declaredIn(directory)?.name ?? "",
    relativeDir,
  ).slice(0, PACKAGE_ID_LENGTH);

  return { kind: "ready", inputs: { key, packageId, files, parts } };
};
