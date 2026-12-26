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
  readonly isConfirmed: boolean;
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
    confirmed: Schema.Boolean,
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

export const now = (): number => performance.timeOrigin + performance.now();

const resultKey = ({ key }: PackageInputs, isConfirmed: boolean): string =>
  sha256(RESULTS, key, isConfirmed ? "confirmed" : "once");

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

const partsMatch = (parts: InputParts, prior: PriorRecord): boolean =>
  PART_KEYS.every((key) => parts[key] === prior[key]);

const writePrior = (cache: OracleCache, inputs: PackageInputs, isConfirmed: boolean): void => {
  try {
    const existing = Option.getOrUndefined(readPrior(cache, inputs.packageId));
    const confirmed =
      existing !== undefined && partsMatch(inputs.parts, existing)
        ? existing.confirmed || isConfirmed
        : isConfirmed;
    const directory = priorFolderOf(cache);
    const path = priorFileOf(cache, inputs.packageId);
    const writing = `${path}.${process.pid}`;
    mkdirSync(directory, { recursive: true });
    writeFileSync(writing, encodePrior({ ...inputs.parts, confirmed }));
    renameSync(writing, path);
    const usedAt = new Date();
    utimesSync(directory, usedAt, usedAt);
  } catch {
    return;
  }
};

const describeMiss = (
  cache: OracleCache,
  inputs: PackageInputs,
  isConfirmed: boolean,
  sawRead: boolean,
): string => {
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
  if (isConfirmed && !prior.confirmed) {
    return "recheck required";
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
  { cache, inputs, isConfirmed }: ResultRequest,
): Promise<RestoreOutcome> => {
  const top = realpathSync(root);
  const confirmed = resultKey(inputs, true);
  const here: Lookup = (key) => Promise.resolve(localEntry(cache, key));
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
  const once = isConfirmed ? undefined : await findReports(top, resultKey(inputs, false), here);
  const fromConfirmed =
    once?.reports !== undefined ? undefined : await findReports(top, confirmed, anywhere);
  const reports = once?.reports ?? fromConfirmed?.reports;
  if (reports === undefined) {
    const sawRead = once?.sawRead === true || fromConfirmed?.sawRead === true;
    return { kind: "miss", reason: describeMiss(cache, inputs, isConfirmed, sawRead) };
  }
  for (const [name, text] of Object.entries(reports).filter(([name]) =>
    REPORT_FILES.includes(name),
  )) {
    writeFileSync(join(out, name), text.replaceAll(OUT, out).replaceAll(ROOT, root));
  }
  writePrior(cache, inputs, fromConfirmed?.reports !== undefined);
  return { kind: "hit", source: isRemote ? "the remote cache" : "this machine" };
};

const changedSince = (path: string, startedAt: number): boolean =>
  (statSync(path, { throwIfNoEntry: false })?.ctimeMs ?? 0) >= startedAt;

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
  { cache, inputs, isConfirmed, read, startedAt }: FinishedRun,
): void => {
  const known = new Set(inputs.files);
  const others = read.filter((path) => !known.has(path));
  if ([...inputs.files, ...others].some((path) => changedSince(path, startedAt))) {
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
  let key = resultKey(inputs, isConfirmed);
  for (;;) {
    const entry = Option.getOrUndefined(localEntry(cache, key));
    if (entry !== undefined && "reports" in entry) {
      writePrior(cache, inputs, isConfirmed);
      return;
    }
    const listed = entry?.read ?? [...unlisted].toSorted();
    if (entry === undefined) {
      if (unlisted.size === 0) {
        write(key, { reports: reportsIn(place) });
        writePrior(cache, inputs, isConfirmed);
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
