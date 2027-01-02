import { mkdirSync, readFileSync, renameSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Array, Function, Option, Order, Result, Schema } from "effect";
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
const encodePrior = (parts: InputParts): string =>
  Result.getOrThrow(Schema.encodeResult(PriorInputs)(parts));

const folderOf = ({ folder }: OracleCache): string => join(folder, LAST);

const fileOf = (cache: OracleCache, { packageId }: PackageInputs): string =>
  join(folderOf(cache), `${packageId}.json`);

const remoteKeysOf = ({ packageId, parts }: PackageInputs): ReadonlyArray<string> =>
  Array.map(PART_KEYS, (part) => sha256(PRIOR, packageId, part, parts[part]));

const changedSince = ({ parts }: PackageInputs, prior: InputParts): ReadonlyArray<string> =>
  Array.filter(PART_KEYS, (part) => parts[part] !== prior[part]);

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
  const found = await Promise.all(Array.map(remoteKeysOf(inputs), (key) => cache.download(key)));
  return Array.flatMap(found, (bytes) =>
    bytes === undefined ? [] : Option.toArray(decodePrior(new TextDecoder().decode(bytes))),
  );
};

export const changedInputs: {
  (inputs: PackageInputs): (cache: OracleCache) => Promise<ReadonlyArray<string> | undefined>;
  (cache: OracleCache, inputs: PackageInputs): Promise<ReadonlyArray<string> | undefined>;
} = Function.dual(
  2,
  async (cache: OracleCache, inputs: PackageInputs): Promise<ReadonlyArray<string> | undefined> => {
    const local = Option.toArray(localPrior(cache, inputs));
    const priors = local.length > 0 ? local : await remotePriors(cache, inputs);
    const [fewest] = Array.sort(
      Array.map(priors, (prior) => changedSince(inputs, prior)),
      Order.make<ReadonlyArray<string>>((a, b) => {
        const diff = a.length - b.length;
        return diff < 0 ? -1 : diff > 0 ? 1 : 0;
      }),
    );
    return fewest;
  },
);

export const rememberInputs: {
  (inputs: PackageInputs): (cache: OracleCache) => void;
  (cache: OracleCache, inputs: PackageInputs): void;
} = Function.dual(2, (cache: OracleCache, inputs: PackageInputs): void => {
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
});

export const shareInputs: {
  (inputs: PackageInputs): (cache: OracleCache) => void;
  (cache: OracleCache, inputs: PackageInputs): void;
} = Function.dual(2, (cache: OracleCache, inputs: PackageInputs): void => {
  const manifest = new TextEncoder().encode(encodePrior(inputs.parts));
  for (const key of remoteKeysOf(inputs)) {
    cache.upload(key, manifest);
  }
});
