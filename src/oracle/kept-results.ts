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
import { Array, Function, Option, Order, Record, Result, Schema, String } from "effect";
import type { OracleCache } from "./oracle-cache.ts";
import { removeUnused } from "./oracle-cache.ts";
import { digestOf, sha256 } from "./digests.ts";
import type { PackageInputs } from "./package-inputs.ts";
import { changedInputs, rememberInputs, shareInputs } from "./prior-inputs.ts";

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
const REPORT_FILES: ReadonlyArray<string> = [
  "results.json",
  "results.jsonl",
  "summary.md",
  "stream.log",
  "test-output.log",
];
const OUT = "<starship-oracle-out>";
const ROOT = "<starship-oracle-root>";
const DAY_MS = 86_400_000;
const CLEANED = ".cleaned";

const Reports = Schema.Struct({ reports: Schema.Record(Schema.String, Schema.String) });
const MoreInputs = Schema.Struct({ read: Schema.Array(Schema.String) });
const Kept = Schema.fromJsonString(Schema.Union([Reports, MoreInputs]));

type KeptEntry = typeof Kept.Type;
type Lookup = (key: string) => Promise<Option.Option<KeptEntry>>;

type SearchResult = {
  readonly reports: Readonly<Record<string, string>> | undefined;
  readonly sawRead: boolean;
};

const decodeKept = Schema.decodeUnknownOption(Kept);
const encodeKept = (entry: KeptEntry): string =>
  Result.getOrThrow(Schema.encodeResult(Kept)(entry));

const changedAt = (path: string): number => statSync(path, { throwIfNoEntry: false })?.ctimeMs ?? 0;

export const startAfter = (written: ReadonlyArray<string>): number =>
  Math.max(performance.timeOrigin + performance.now(), ...Array.map(written, changedAt));

const resultKey = ({ key }: PackageInputs): string => sha256(RESULTS, key);

const folderOf = ({ folder }: OracleCache): string => join(folder, RESULTS);

const fileOf = (cache: OracleCache, key: string): string => join(folderOf(cache), `${key}.zst`);

const describeMiss = async (
  cache: OracleCache,
  inputs: PackageInputs,
  sawRead: boolean,
): Promise<string> => {
  if (sawRead) {
    return "read files changed";
  }
  const changed = await changedInputs(cache, inputs);
  if (changed === undefined) {
    return "no prior cached result";
  }
  return changed.length > 0
    ? `${Array.join(changed, ", ")} changed`
    : "no cached entry for these inputs";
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
    ...Array.map(read, (path) => `${path} ${digestOf(isAbsolute(path) ? path : join(top, path))}`),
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

export const restoreResult: {
  (arg1: ResultRequest): (arg0: ResultPlace) => Promise<RestoreOutcome>;
  (arg0: ResultPlace, arg1: ResultRequest): Promise<RestoreOutcome>;
} = Function.dual(
  2,
  async ({ root, out }: ResultPlace, { cache, inputs }: ResultRequest): Promise<RestoreOutcome> => {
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
      return { kind: "miss", reason: await describeMiss(cache, inputs, found.sawRead) };
    }
    for (const [name, text] of Array.filter(Record.toEntries(found.reports), ([name]) =>
      REPORT_FILES.includes(name),
    )) {
      writeFileSync(
        join(out, name),
        String.replaceAll(ROOT, root)(String.replaceAll(OUT, out)(text)),
      );
    }
    rememberInputs(cache, inputs);
    return { kind: "hit", source: isRemote ? "the remote cache" : "this machine" };
  },
);

const cleanDaily = (cache: OracleCache): void => {
  const stamp = join(folderOf(cache), CLEANED);
  const cleanedAt = statSync(stamp, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  if (Date.now() - cleanedAt > DAY_MS) {
    writeFileSync(stamp, "");
    removeUnused({ directory: folderOf(cache) });
  }
};

const reportsIn = ({ root, out }: ResultPlace): Readonly<Record<string, string>> =>
  Record.fromEntries(
    Array.map(REPORT_FILES, (name) => [
      name,
      String.replaceAll(
        root,
        ROOT,
      )(String.replaceAll(out, OUT)(readFileSync(join(out, name), "utf8"))),
    ]),
  );

export const keepResult: {
  (arg1: FinishedRun): (place: ResultPlace) => void;
  (place: ResultPlace, arg1: FinishedRun): void;
} = Function.dual(
  2,
  (place: ResultPlace, { cache, inputs, read, startedAt }: FinishedRun): void => {
    const known = new Set(inputs.files);
    const others = Array.filter(read, (path) => !known.has(path));
    if (Array.some([...inputs.files, ...others], (path) => changedAt(path) > startedAt)) {
      return;
    }
    const top = realpathSync(place.root);
    const unlisted = new Set(
      Array.map(others, (path) => {
        const short = relative(top, path);
        return short === "" || String.startsWith("..")(short) ? path : short;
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
        rememberInputs(cache, inputs);
        return;
      }
      const listed = entry?.read ?? Array.sort([...unlisted], Order.String);
      if (entry === undefined) {
        if (unlisted.size === 0) {
          write(key, { reports: reportsIn(place) });
          rememberInputs(cache, inputs);
          shareInputs(cache, inputs);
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
  },
);
