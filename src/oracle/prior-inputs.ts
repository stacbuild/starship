import { mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Option, Schema } from "effect";
import { sha256 } from "./digests.ts";
import type { OracleCache } from "./oracle-cache.ts";
import type { InputParts, PackageInputs } from "./package-inputs.ts";

const PRIOR = "prior inputs";
const LAST = "results/.last";
const PART_KEYS: ReadonlyArray<keyof InputParts> = [
  "engine",
  "dependencies",
  "sources",
  "config",
  "settings",
  "env",
];

const PriorInputs = Schema.fromJsonString(
  Schema.Struct({
    engine: Schema.String,
    dependencies: Schema.String,
    sources: Schema.String,
    config: Schema.String,
    settings: Schema.String,
    env: Schema.String,
  }),
);

const decodePrior = Schema.decodeUnknownOption(PriorInputs);
const encodePrior = Schema.encodeSync(PriorInputs);

const folderOf = ({ folder }: OracleCache): string => join(folder, LAST);

const fileOf = (cache: OracleCache, { packageId }: PackageInputs): string =>
  join(folderOf(cache), `${packageId}.json`);

const remoteKeysOf = ({ packageId, parts }: PackageInputs): ReadonlyArray<string> =>
  PART_KEYS.map((part) => sha256(PRIOR, packageId, part, parts[part]));

const changedSince = ({ parts }: PackageInputs, prior: InputParts): ReadonlyArray<string> =>
  PART_KEYS.filter((part) => parts[part] !== prior[part]);

const localPrior = (cache: OracleCache, inputs: PackageInputs): Option.Option<InputParts> => {
  try {
    return decodePrior(readFileSync(fileOf(cache, inputs), "utf8"));
  } catch {
    return Option.none();
  }
};

const remotePriors = async (
  cache: OracleCache,
  inputs: PackageInputs,
): Promise<ReadonlyArray<InputParts>> => {
  const found = await Promise.all(remoteKeysOf(inputs).map((key) => cache.download(key)));
  return found.flatMap((bytes) =>
    bytes === undefined ? [] : Option.toArray(decodePrior(new TextDecoder().decode(bytes))),
  );
};

export const changedInputs = async (
  cache: OracleCache,
  inputs: PackageInputs,
): Promise<ReadonlyArray<string> | undefined> => {
  const local = Option.toArray(localPrior(cache, inputs));
  const priors = local.length > 0 ? local : await remotePriors(cache, inputs);
  const [fewest] = priors
    .map((prior) => changedSince(inputs, prior))
    .toSorted((a, b) => a.length - b.length);
  return fewest;
};

export const rememberInputs = (cache: OracleCache, inputs: PackageInputs): void => {
  try {
    const directory = folderOf(cache);
    const path = fileOf(cache, inputs);
    const writing = `${path}.${process.pid}`;
    mkdirSync(directory, { recursive: true });
    writeFileSync(writing, encodePrior(inputs.parts));
    renameSync(writing, path);
    const usedAt = new Date();
    utimesSync(directory, usedAt, usedAt);
  } catch {
    return;
  }
};

export const shareInputs = (cache: OracleCache, inputs: PackageInputs): void => {
  const manifest = new TextEncoder().encode(encodePrior(inputs.parts));
  for (const key of remoteKeysOf(inputs)) {
    cache.upload(key, manifest);
  }
};
