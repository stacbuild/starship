import "./install-guards.ts";
import { relative } from "node:path";
import fc from "fast-check";
import { oracleProperty } from "./framework.ts";
import type { CaseTable } from "./case-table.ts";
import { watchCases } from "./case-watch.ts";
import { installClocks } from "./clocks.ts";
import { recordUnhandled, runCopy } from "./copy.ts";
import { allowSqlite } from "./database-guards.ts";
import { stackOf } from "./error-text.ts";
import { enterReader, onFileRead } from "./file-reads.ts";
import { installHistories } from "./histories.ts";
import { rememberGlobals } from "./isolation.ts";
import { keepModules } from "./kept-modules.ts";
import type { LoadedFile } from "./loading.ts";
import { loadFile } from "./loading.ts";
import type {
  CancelSignal,
  CaseSearch,
  FileRead,
  FinishedCopy,
  MutantCopy,
  PackageSetup,
  RunnerRequest,
  SharedRun,
  TaskReply,
  WholeRun,
} from "./messages.ts";
import { installObservers } from "./observing.ts";
import { captureOutput, capturedOutput } from "./output.ts";
import { enterPackage } from "./package-directory.ts";
import { startMeter } from "./meter.ts";
import { createRecording } from "./recording.ts";
import { readSeedAgain } from "./replay-settings.ts";
import { forgetRefusedCall, refusedCall } from "./refused-calls.ts";
import type { SearchedFile } from "./search.ts";
import { searchCases } from "./search.ts";
import { claimTest } from "./shared-run.ts";
import { isStale } from "./stale-engine.ts";

type OpenPackage = PackageSetup & { readonly probeSites: ReadonlySet<number> };

type OpenBundle = {
  readonly file: string;
  readonly owner: OpenPackage;
  readonly code: LoadedFile;
  searched: SearchedFile | undefined;
};

type RunnerTask = Extract<RunnerRequest, { readonly kind: "task" }>;

const DEFAULT_SEED = 20_251_102;

const packages = new Map<number, OpenPackage>();
const bundles = new Map<string, OpenBundle>();
let entered: OpenPackage | undefined;
let cancelSignal: CancelSignal | undefined;
let hasRun = false;

const isCancelled = (): boolean =>
  cancelSignal !== undefined && Atomics.load(cancelSignal, 0) !== 0;

const setSeed = ({ seedVariable }: OpenPackage, seed: string | undefined): void => {
  if (seed === undefined) {
    delete process.env[seedVariable];
  } else {
    process.env[seedVariable] = seed;
  }
};

const enter = (owner: OpenPackage): void => {
  if (entered === owner) {
    return;
  }
  if (entered !== undefined) {
    delete process.env[entered.seedVariable];
  }
  entered = owner;
  enterPackage(owner.directory);
  allowSqlite(owner.allowsSqlite);
  setSeed(owner, owner.seed);
};

const openBundle = async ({ task, bundle, ...request }: RunnerTask): Promise<OpenBundle> => {
  const known = bundles.get(task.bundle);
  if (known !== undefined) {
    return known;
  }
  const owner = packages.get(request.package);
  if (bundle === undefined || owner === undefined) {
    throw new Error(`the worker has no bundle ${task.bundle}`);
  }
  enter(owner);
  const opened = {
    file: bundle.file,
    owner,
    code: await loadFile(bundle),
    searched: undefined,
  };
  bundles.set(bundle.id, opened);
  return opened;
};

const runUnmutated = async (
  { file, owner, code }: OpenBundle,
  task: WholeRun | SharedRun,
): Promise<TaskReply> => {
  forgetRefusedCall();
  const records = task.kind === "share" || task.records;
  const recording = records ? createRecording(owner.probeSites) : undefined;
  code.lean.reset(null, Infinity, owner.probeSites);
  const ran = await runCopy({
    file,
    load: code.load,
    counter: recording ?? code.lean,
    recording,
    mutated: false,
    stopsAtKill: false,
    select: task.kind === "share" ? null : task.select,
    ignore: [],
    horizon: undefined,
    claim: task.kind === "share" ? (tests) => claimTest(task.counters, tests) : undefined,
    isCancelled,
  });
  const refused = refusedCall();
  return refused === undefined
    ? { kind: "finished", copy: { ...ran, output: capturedOutput() } }
    : {
        kind: "refused",
        cause: `${relative(owner.directory, file)} ${refused.call}`,
        fix: refused.fix,
      };
};

const runOnSeed = async (opened: OpenBundle, task: WholeRun): Promise<TaskReply> => {
  const { owner } = opened;
  setSeed(owner, task.seed);
  try {
    if (hasRun) {
      readSeedAgain();
    }
    return await runUnmutated(opened, task);
  } finally {
    setSeed(owner, owner.seed);
    readSeedAgain();
  }
};

const runMutant = async (
  { file, owner, code }: OpenBundle,
  { mutant, callBudget, stopsAtKill, select, ignore, horizon }: MutantCopy,
): Promise<FinishedCopy> => {
  code.lean.reset(mutant, callBudget, owner.probeSites);
  const ran = await runCopy({
    file,
    load: code.load,
    counter: code.lean,
    recording: undefined,
    mutated: true,
    claim: undefined,
    stopsAtKill,
    select,
    ignore,
    horizon,
    isCancelled,
  });
  return { ...ran, output: capturedOutput() };
};

const searchedFile = (
  { file, owner, code }: OpenBundle,
  table: CaseTable | undefined,
): SearchedFile => {
  if (table === undefined) {
    throw new Error(`the worker has no cases of ${file}`);
  }
  return {
    table,
    keep: (request) => keepModules({ file, code, probes: owner.probeSites, ...request }),
    kept: undefined,
  };
};

const search = async (
  opened: OpenBundle,
  task: CaseSearch,
  cases: CaseTable | undefined,
): Promise<TaskReply> => {
  opened.searched ??= searchedFile(opened, cases);
  const watch = watchCases(task.horizon);
  captureOutput();
  const restore = rememberGlobals();
  try {
    return {
      kind: "searched",
      search: await searchCases(opened.searched, task, watch, isCancelled),
    };
  } finally {
    restore();
    watch.stop();
  }
};

const run = async (request: RunnerTask): Promise<TaskReply> => {
  const { task } = request;
  enterReader(task.file);
  const opened = await openBundle(request);
  enter(opened.owner);
  switch (task.kind) {
    case "share":
      return runUnmutated(opened, task);
    case "whole":
      return task.seed === undefined ? runUnmutated(opened, task) : runOnSeed(opened, task);
    case "copy":
      return { kind: "finished", copy: await runMutant(opened, task) };
    case "search":
      return search(opened, task, request.cases);
  }
};

const answer = async (request: RunnerTask): Promise<TaskReply> => {
  try {
    return await run(request);
  } catch (error) {
    return isStale(error)
      ? { kind: "stale", missing: error.message }
      : { kind: "failed", error: stackOf(error) };
  }
};

const receive = async (request: RunnerRequest): Promise<void> => {
  switch (request.kind) {
    case "signal":
      cancelSignal = request.signal;
      return;
    case "package":
      packages.set(request.package, {
        ...request.setup,
        probeSites: new Set(request.setup.probes),
      });
      return;
    case "drop":
      bundles.delete(request.bundle);
      return;
    case "task": {
      const spent = startMeter();
      const reply = await answer(request);
      hasRun = true;
      postMessage({ ...reply, spent: spent() });
    }
  }
};

const tellRead = (path: string | undefined): void => {
  const read: FileRead = { kind: "read", path };
  postMessage(read);
};

if (typeof oracleProperty !== "function") {
  throw new Error("the oracle framework did not load");
}
onFileRead(tellRead);
installClocks();
installObservers();
installHistories();
recordUnhandled();
const configured = fc.readConfigureGlobal();
fc.configureGlobal({ ...configured, seed: configured.seed ?? DEFAULT_SEED });
self.onmessage = ({ data }: MessageEvent<RunnerRequest>) => {
  void receive(data);
};
