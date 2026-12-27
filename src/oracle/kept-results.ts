import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import { Option, Schema } from "effect";
import type { OracleCache } from "./oracle-cache.ts";
import { removeUnused } from "./oracle-cache.ts";
import type { InputParts, PackageInputs } from "./package-inputs.ts";
import { digestOf, sha256 } from "./package-inputs.ts";

type ResultPlace = {
  readonly root: string;
  readonly out: string;
};

type ResultRequest = {
  readonly cache: OracleCache;
  readonly inputs: PackageInputs;
};

type FinishedRun = ResultRequest & {
  readonly read: ReadonlyArray<string>;
  readonly startedAt: number;
};

export type ResultSource = "this machine" | "the remote cache";

type RestoreOutcome =
  | { readonly kind: "hit"; readonly source: ResultSource }
  | { readonly kind: "miss"; readonly reason: string };

const RESULTS = "results";
const LAST = ".last";
const REPORT_FILES: ReadonlyArray<string> = [
  "results.json",
  "results.jsonl",
  "summary.md",
  "stream.log",
  "test-output.log",
];
const PART_KEYS: ReadonlyArray<keyof InputParts> = [
  "engine",
  "dependencies",
  "sources",
  "config",
  "settings",
  "env",
];
const OUT = "<starship-oracle-out>";
const ROOT = "<starship-oracle-root>";
const DAY_MS = 86_400_000;
const CLEANED = ".cleaned";

const Reports = Schema.Struct({ reports: Schema.Record(Schema.String, Schema.String) });
const MoreInputs = Schema.Struct({ read: Schema.Array(Schema.String) });
const Kept = Schema.fromJsonString(Schema.Union([Reports, MoreInputs]));

const PriorRecord = Schema.fromJsonString(
  Schema.Struct({
    engine: Schema.String,
    dependencies: Schema.String,
    sources: Schema.String,
    config: Schema.String,
    settings: Schema.String,
    env: Schema.String,
  }),
);

type KeptEntry = typeof Kept.Type;
type PriorRecord = typeof PriorRecord.Type;
type Lookup = (key: string) => Promise<Option.Option<KeptEntry>>;

type SearchResult = {
  readonly reports: Readonly<Record<string, string>> | undefined;
  readonly sawRead: boolean;
};

const decodeKept = Schema.decodeUnknownOption(Kept);
const encodeKept = Schema.encodeSync(Kept);
const decodePrior = Schema.decodeUnknownOption(PriorRecord);
const encodePrior = Schema.encodeSync(PriorRecord);

const changedAt = (path: string): number => statSync(path, { throwIfNoEntry: false })?.ctimeMs ?? 0;

export const startAfter = (written: ReadonlyArray<string>): number =>
  Math.max(performance.timeOrigin + performance.now(), ...written.map(changedAt));

const resultKey = ({ key }: PackageInputs): string => sha256(RESULTS, key);

const folderOf = ({ folder }: OracleCache): string => join(folder, RESULTS);

const fileOf = (cache: OracleCache, key: string): string => join(folderOf(cache), `${key}.zst`);

const priorFolderOf = (cache: OracleCache): string => join(folderOf(cache), LAST);

const priorFileOf = (cache: OracleCache, packageId: string): string =>
  join(priorFolderOf(cache), `${packageId}.json`);

const readPrior = (cache: OracleCache, packageId: string): Option.Option<PriorRecord> => {
  try {
    return decodePrior(readFileSync(priorFileOf(cache, packageId), "utf8"));
  } catch {
    return Option.none();
  }
};

const writePrior = (cache: OracleCache, inputs: PackageInputs): void => {
  try {
    const directory = priorFolderOf(cache);
    const path = priorFileOf(cache, inputs.packageId);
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

const describeMiss = (cache: OracleCache, inputs: PackageInputs, sawRead: boolean): string => {
  if (sawRead) {
    return "read files changed";
  }
  const prior = Option.getOrUndefined(readPrior(cache, inputs.packageId));
  if (prior === undefined) {
    return "no prior cached result";
  }
  const changed = PART_KEYS.filter((key) => inputs.parts[key] !== prior[key]);
  if (changed.length > 0) {
    return `${changed.join(", ")} changed`;
  }
  return "no cached entry for these inputs";
};

const decoded = (packed: Uint8Array): Option.Option<KeptEntry> => {
  try {
    return decodeKept(Bun.zstdDecompressSync(packed).toString());
  } catch {
    return Option.none();
  }
};

const writeEntry = (cache: OracleCache, key: string, packed: Uint8Array): void => {
  const path = fileOf(cache, key);
  const writing = `${path}.${process.pid}`;
  mkdirSync(folderOf(cache), { recursive: true });
  writeFileSync(writing, packed);
  renameSync(writing, path);
};

const localEntry = (cache: OracleCache, key: string): Option.Option<KeptEntry> => {
  const path = fileOf(cache, key);
  try {
    const entry = decoded(readFileSync(path));
    const usedAt = new Date();
    utimesSync(path, usedAt, usedAt);
    return entry;
  } catch {
    return Option.none();
  }
};

const remoteEntry = async (cache: OracleCache, key: string): Promise<Option.Option<KeptEntry>> => {
  const packed = await cache.download(key);
  if (packed === undefined) {
    return Option.none();
  }
  const entry = decoded(packed);
  if (Option.isSome(entry)) {
    writeEntry(cache, key, packed);
  }
  return entry;
};

const nextKey = (top: string, key: string, read: ReadonlyArray<string>): string =>
  sha256(
    key,
    ...read.map((path) => `${path} ${digestOf(isAbsolute(path) ? path : join(top, path))}`),
  );

const findReports = async (top: string, start: string, lookup: Lookup): Promise<SearchResult> => {
  let key = start;
  let sawRead = false;
  for (;;) {
    const entry = Option.getOrUndefined(await lookup(key));
    if (entry === undefined || "reports" in entry) {
      return { reports: entry?.reports, sawRead };
    }
    sawRead = true;
    key = nextKey(top, key, entry.read);
  }
};

export const restoreResult = async (
  { root, out }: ResultPlace,
  { cache, inputs }: ResultRequest,
): Promise<RestoreOutcome> => {
  const top = realpathSync(root);
  let isRemote = false;
  const anywhere: Lookup = async (key) => {
    const local = localEntry(cache, key);
    if (Option.isSome(local)) {
      return local;
    }
    const remote = await remoteEntry(cache, key);
    isRemote ||= Option.isSome(remote);
    return remote;
  };
  const found = await findReports(top, resultKey(inputs), anywhere);
  if (found.reports === undefined) {
    return { kind: "miss", reason: describeMiss(cache, inputs, found.sawRead) };
  }
  for (const [name, text] of Object.entries(found.reports).filter(([name]) =>
    REPORT_FILES.includes(name),
  )) {
    writeFileSync(join(out, name), text.replaceAll(OUT, out).replaceAll(ROOT, root));
  }
  writePrior(cache, inputs);
  return { kind: "hit", source: isRemote ? "the remote cache" : "this machine" };
};

const cleanDaily = (cache: OracleCache): void => {
  const stamp = join(folderOf(cache), CLEANED);
  const cleanedAt = statSync(stamp, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (Date.now() - cleanedAt > DAY_MS) {
    writeFileSync(stamp, "");
    removeUnused({ directory: folderOf(cache) });
  }
};

const reportsIn = ({ root, out }: ResultPlace): Readonly<Record<string, string>> =>
  Object.fromEntries(
    REPORT_FILES.map((name) => [
      name,
      readFileSync(join(out, name), "utf8").replaceAll(out, OUT).replaceAll(root, ROOT),
    ]),
  );

export const keepResult = (
  place: ResultPlace,
  { cache, inputs, read, startedAt }: FinishedRun,
): void => {
  const known = new Set(inputs.files);
  const others = read.filter((path) => !known.has(path));
  if ([...inputs.files, ...others].some((path) => changedAt(path) > startedAt)) {
    return;
  }
  const top = realpathSync(place.root);
  const unlisted = new Set(
    others.map((path) => {
      const short = relative(top, path);
      return short === "" || short.startsWith("..") ? path : short;
    }),
  );
  const write = (key: string, entry: KeptEntry): void => {
    const packed = Bun.zstdCompressSync(encodeKept(entry));
    writeEntry(cache, key, packed);
    cache.upload(key, packed);
  };
  let key = resultKey(inputs);
  for (;;) {
    const entry = Option.getOrUndefined(localEntry(cache, key));
    if (entry !== undefined && "reports" in entry) {
      writePrior(cache, inputs);
      return;
    }
    const listed = entry?.read ?? [...unlisted].toSorted();
    if (entry === undefined) {
      if (unlisted.size === 0) {
        write(key, { reports: reportsIn(place) });
        writePrior(cache, inputs);
        cleanDaily(cache);
        return;
      }
      write(key, { read: listed });
    }
    for (const path of listed) {
      unlisted.delete(path);
    }
    key = nextKey(top, key, listed);
  }
};
