import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Option, Schema } from "effect";

const INSTALLED = "/node_modules/";

const Manifest = Schema.fromJsonString(
  Schema.Struct({ version: Schema.optionalKey(Schema.String) }),
);

const decodeManifest = Schema.decodeUnknownOption(Manifest);

const versionIn = (directory: string): string => {
  try {
    const manifest = decodeManifest(readFileSync(join(directory, "package.json"), "utf8"));
    return Option.match(manifest, {
      onNone: () => "",
      onSome: ({ version = "" }) => version,
    });
  } catch {
    return "";
  }
};

const packageOf = (path: string): readonly [name: string, directory: string] => {
  const start = path.lastIndexOf(INSTALLED) + INSTALLED.length;
  const [scope = "", unscoped = ""] = path.slice(start).split("/");
  const name = scope.startsWith("@") ? `${scope}/${unscoped}` : scope;
  return [name, `${path.slice(0, start)}${name}`];
};

export const installedPackages = (paths: Iterable<string>): ReadonlyArray<string> => {
  const directories = new Map(
    [...paths].map(packageOf).map(([name, directory]) => [directory, name]),
  );
  return [...directories].map(([directory, name]) => `${name}@${versionIn(directory)}`).toSorted();
};
