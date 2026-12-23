import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { Option, Schema } from "effect";
import { sourcesKey } from "./engine/build.ts";
import type { Environment } from "./environment.ts";
import { installedPackages } from "./installed-packages.ts";
import { SCHEMA_MISTAKES } from "./schema-mistakes.ts";

type InputsRequest = {
  readonly root: string;
  readonly directory: string;
  readonly judged: ReadonlyArray<string>;
  readonly settings: ReadonlyArray<string>;
  readonly env: Environment;
};

export type PackageInputs = {
  readonly key: string;
  readonly files: ReadonlyArray<string>;
};

const INSTALLED = "/node_modules/";
const CONFIGS: ReadonlyArray<string> = ["package.json", "tsconfig.json"];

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

const decodeExtending = Schema.decodeUnknownOption(Extending);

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

const withBases = (configs: ReadonlyArray<string>): ReadonlySet<string> => {
  const known = new Set(configs);
  for (const config of known) {
    for (const base of extendedBy(config).filter((path) => !path.includes(INSTALLED))) {
      known.add(base);
    }
  }
  return known;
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
  ...request
}: InputsRequest): Promise<PackageInputs | undefined> => {
  const root = realpathSync(request.root);
  const directory = realpathSync(request.directory);
  const config = join(directory, "tsconfig.json");
  const listed = existsSync(config) ? await typeProgram(config) : [];
  const program = listed?.filter((path) => !path.includes(INSTALLED)) ?? [];
  const known = new Set(program);
  if (listed === undefined || !judged.every((file) => known.has(join(directory, file)))) {
    return undefined;
  }
  const configs = [...directoriesUpTo(root, program)].flatMap((path) =>
    CONFIGS.map((name) => join(path, name)),
  );
  const files = [
    ...new Set([
      ...program,
      ...withBases(configs),
      join(directory, SCHEMA_MISTAKES),
      join(root, "bunfig.toml"),
    ]),
  ].toSorted();
  const key = sha256(
    sourcesKey(root),
    JSON.stringify([
      relative(root, directory),
      judged,
      settings,
      settingsOfEnv(env),
      installedPackages(listed.filter((path) => path.includes(INSTALLED))),
    ]),
    ...files.map((file) => `${relative(root, file)} ${digestOf(file)}`),
  );
  return { key, files };
};
