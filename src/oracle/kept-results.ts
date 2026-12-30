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
import { FILE_RESULTS, KeptFile, KeptFilesText } from "./engine/kept-file-schema.ts";
import type { FileInputs } from "./file-inputs.ts";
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
const FileResults = Schema.Struct({ oracleFile: KeptFile });
const Kept = Schema.fromJsonString(Schema.Union([Reports, MoreInputs, FileResults]));

type KeptEntry = typeof Kept.Type;
type Lookup = (key: string) => Promise<Option.Option<KeptEntry>>;

type Leaf = Exclude<KeptEntry, { readonly read: ReadonlyArray<string> }>;

type SearchResult = {
  readonly entry: Leaf | undefined;
  readonly read: ReadonlyArray<string>;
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

const findEntry = async (top: string, start: string, lookup: Lookup): Promise<SearchResult> => {
  let key = start;
  const read: Array<string> = [];
  for (;;) {
    const entry = Option.getOrUndefined(await lookup(key));
    if (entry === undefined || !("read" in entry)) {
      return { entry, read };
    }
    read.push(...entry.read);
    key = nextKey(top, key, entry.read);
  }
};

const anywhereIn =
  (cache: OracleCache, onRemote: () => void): Lookup =>
  async (key) => {
    const local = localEntry(cache, key);
    if (Option.isSome(local)) {
      return local;
    }
    const remote = await remoteEntry(cache, key);
    if (Option.isSome(remote)) {
      onRemote();
    }
    return remote;
  };

export const restoreResult: {
  (arg1: ResultRequest): (arg0: ResultPlace) => Promise<RestoreOutcome>;
  (arg0: ResultPlace, arg1: ResultRequest): Promise<RestoreOutcome>;
} = Function.dual(
  2,
  async ({ root, out }: ResultPlace, { cache, inputs }: ResultRequest): Promise<RestoreOutcome> => {
    const top = realpathSync(root);
    let isRemote = false;
    const anywhere = anywhereIn(cache, () => {
      isRemote = true;
    });
    const { entry, read } = await findEntry(top, resultKey(inputs), anywhere);
    if (entry === undefined || !("reports" in entry)) {
      return { kind: "miss", reason: await describeMiss(cache, inputs, read.length > 0) };
    }
    for (const [name, text] of Array.filter(Record.toEntries(entry.reports), ([name]) =>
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

type ChainedEntry = {
  readonly top: string;
  readonly start: string;
  readonly read: ReadonlyArray<string>;
  readonly leaf: () => Leaf;
};

const writeChain = (cache: OracleCache, { top, start, read, leaf }: ChainedEntry): boolean => {
  const unlisted = new Set(
    Array.map(read, (path) => {
      const short = isAbsolute(path) ? relative(top, path) : path;
      return short === "" || String.startsWith("..")(short) ? path : short;
    }),
  );
  const write = (key: string, entry: KeptEntry): void => {
    const packed = Bun.zstdCompressSync(encodeKept(entry));
    writeEntry(cache, key, packed);
    cache.upload(key, packed);
  };
  let key = start;
  for (;;) {
    const entry = Option.getOrUndefined(localEntry(cache, key));
    if (entry !== undefined && !("read" in entry)) {
      return false;
    }
    const listed = entry?.read ?? Array.sort([...unlisted], Order.String);
    if (entry === undefined) {
      if (unlisted.size === 0) {
        write(key, leaf());
        return true;
      }
      write(key, { read: listed });
    }
    for (const path of listed) {
      unlisted.delete(path);
    }
    key = nextKey(top, key, listed);
  }
};

const isChangedAfter = (startedAt: number, paths: ReadonlyArray<string>): boolean =>
  Array.some(paths, (path) => changedAt(path) > startedAt);

export const keepResult: {
  (arg1: FinishedRun): (place: ResultPlace) => void;
  (place: ResultPlace, arg1: FinishedRun): void;
} = Function.dual(
  2,
  (place: ResultPlace, { cache, inputs, read, startedAt }: FinishedRun): void => {
    const known = new Set(inputs.files);
    const others = Array.filter(read, (path) => !known.has(path));
    if (isChangedAfter(startedAt, [...inputs.files, ...others])) {
      return;
    }
    const isNew = writeChain(cache, {
      top: realpathSync(place.root),
      start: resultKey(inputs),
      read: others,
      leaf: () => ({ reports: reportsIn(place) }),
    });
    rememberInputs(cache, inputs);
    if (isNew) {
      shareInputs(cache, inputs);
      cleanDaily(cache);
    }
  },
);

export type RestoredFile = {
  readonly inputs: FileInputs;
  readonly kept: KeptFile;
  readonly read: ReadonlyArray<string>;
};

type FilesRequest = { readonly cache: OracleCache; readonly root: string };

const fileKey = ({ key }: FileInputs): string => sha256(FILE_RESULTS, key);

const readText = (path: string): string | undefined => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

const decodeKeptFiles = Schema.decodeUnknownOption(KeptFilesText);

const withRoot = (kept: KeptFile, from: string, to: string): KeptFile => ({
  ...kept,
  baseline: {
    ...kept.baseline,
    tests: Array.map(kept.baseline.tests, (test) => ({
      ...test,
      key: String.replace(from, to)(test.key),
    })),
  },
  results: Array.map(kept.results, (result) =>
    result.judgement?.changedTests === undefined
      ? result
      : {
          ...result,
          judgement: {
            ...result.judgement,
            changedTests: Array.map(result.judgement.changedTests, String.replace(from, to)),
          },
        },
  ),
});

export const restoreFiles: {
  (
    request: FilesRequest,
  ): (files: ReadonlyArray<FileInputs>) => Promise<ReadonlyArray<RestoredFile>>;
  (files: ReadonlyArray<FileInputs>, request: FilesRequest): Promise<ReadonlyArray<RestoredFile>>;
} = Function.dual(
  2,
  async (
    files: ReadonlyArray<FileInputs>,
    { cache, root }: FilesRequest,
  ): Promise<ReadonlyArray<RestoredFile>> => {
    const top = realpathSync(root);
    const lookup = anywhereIn(cache, () => undefined);
    const found = await Promise.all(
      Array.map(files, async (inputs) => {
        const { entry, read } = await findEntry(top, fileKey(inputs), lookup);
        return entry !== undefined && "oracleFile" in entry
          ? [{ inputs, kept: withRoot(entry.oracleFile, ROOT, root), read }]
          : [];
      }),
    );
    return Array.flatten(found);
  },
);

type FinishedFiles = ResultPlace & {
  readonly files: ReadonlyArray<FileInputs>;
  readonly reads: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly startedAt: number;
};

export const keepFiles: {
  (finished: FinishedFiles): (cache: OracleCache) => void;
  (cache: OracleCache, finished: FinishedFiles): void;
} = Function.dual(
  2,
  (cache: OracleCache, { root, out, files, reads, startedAt }: FinishedFiles): void => {
    const top = realpathSync(root);
    const byFile = new Map(Array.map(files, (inputs) => [inputs.file, inputs]));
    const finished = Option.getOrElse(
      decodeKeptFiles(readText(join(out, FILE_RESULTS))),
      (): ReadonlyArray<KeptFile> => [],
    );
    for (const kept of finished) {
      const inputs = byFile.get(kept.file);
      const known = new Set(inputs?.files);
      const read = Array.filter(reads[kept.file] ?? [], (path) => !known.has(path));
      if (inputs !== undefined && !isChangedAfter(startedAt, [...known, ...read])) {
        writeChain(cache, {
          top,
          start: fileKey(inputs),
          read,
          leaf: () => ({ oracleFile: withRoot(kept, root, ROOT) }),
        });
      }
    }
  },
);
