import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Option, Schema } from "effect";

export const ORACLE_PEERS: ReadonlyArray<string> = [
  "@tanstack/oracles",
  "vitest",
  "fast-check",
  "esbuild",
];

const Versions = Schema.Record(Schema.String, Schema.String);

const OwnManifest = Schema.Struct({
  dependencies: Schema.optionalKey(Versions),
  peerDependencies: Schema.optionalKey(Versions),
});

const RANGE_PREFIX = /^[\^~]/;

export function oraclePeerInstalled(name: string): boolean {
  try {
    Bun.resolveSync(`${name}/package.json`, import.meta.dir);
    return true;
  } catch {
    return false;
  }
}

export function missingOraclePeers(
  installed: (name: string) => boolean = oraclePeerInstalled,
): ReadonlyArray<string> {
  return ORACLE_PEERS.filter((name) => !installed(name));
}

function testedVersions(): ReadonlyMap<string, string> {
  const manifest = Option.getOrUndefined(
    Schema.decodeOption(Schema.fromJsonString(OwnManifest))(
      readFileSync(fileURLToPath(import.meta.resolve("@stacbuild/starship/package.json")), "utf8"),
    ),
  );
  const ranges = { ...manifest?.dependencies, ...manifest?.peerDependencies };
  return new Map(
    ORACLE_PEERS.flatMap((name): ReadonlyArray<readonly [string, string]> => {
      const range = ranges[name];
      return range === undefined ? [] : [[name, range.replace(RANGE_PREFIX, "")]];
    }),
  );
}

function installCommand(): string {
  const versions = testedVersions();
  const specs = ORACLE_PEERS.map((name) => {
    const version = versions.get(name);
    return version === undefined ? name : `${name}@${version}`;
  });
  return `bun add --dev --exact ${specs.join(" ")}`;
}

export function oraclePeerInstallCommand(missing: ReadonlyArray<string>): string | undefined {
  return missing.length === 0 ? undefined : installCommand();
}

export function oraclePeersProblem(missing: ReadonlyArray<string>): string {
  return [
    `starship oracle: ${missing.join(", ")} ${missing.length === 1 ? "is" : "are"} not installed. Oracles run on @tanstack/oracles, vitest, fast-check, and esbuild, which @stacbuild/starship declares as optional peer dependencies so repositories without Starship.oracle() skip them. Install the versions Starship is tested with:`,
    `  ${installCommand()}`,
  ].join("\n");
}
