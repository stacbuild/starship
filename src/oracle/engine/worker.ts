import "./install-guards.ts";
import "./framework.ts";
import fc from "fast-check";
import type { CaseTable } from "./case-table.ts";
import { watchCases } from "./case-watch.ts";
import { installClocks } from "./clocks.ts";
import { recordUnhandled, runCopy } from "./copy.ts";
import { stackOf } from "./error-text.ts";
import { enterOwner, handOverReason, isHandOver } from "./hand-over.ts";
import { installHistories } from "./histories.ts";
import { rememberGlobals } from "./isolation.ts";
import { keepModules } from "./kept-modules.ts";
import type { LoadedFile } from "./loading.ts";
import { loadFile } from "./loading.ts";
import type {
  CaseSearch,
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
import { createRecording } from "./recording.ts";
import type { SearchedFile } from "./search.ts";
import { searchCases } from "./search.ts";
import { claimTest } from "./shared-run.ts";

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

const enter = (owner: OpenPackage): void => {
  if (entered === owner) {
    return;
  }
  if (entered !== undefined) {
    delete process.env[entered.seedVariable];
  }
  entered = owner;
  enterPackage(owner.directory);
  enterOwner(owner.directory);
  if (owner.seed === undefined) {
    delete process.env[owner.seedVariable];
  } else {
    process.env[owner.seedVariable] = owner.seed;
  }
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
): Promise<FinishedCopy> => {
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
  });
  return { ...ran, output: capturedOutput() };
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
    return { kind: "searched", search: await searchCases(opened.searched, task, watch) };
  } finally {
    restore();
    watch.stop();
  }
};

const run = async (request: RunnerTask): Promise<TaskReply> => {
  const opened = await openBundle(request);
  enter(opened.owner);
  const { task } = request;
  switch (task.kind) {
    case "share":
    case "whole":
      return { kind: "finished", copy: await runUnmutated(opened, task) };
    case "copy":
      return { kind: "finished", copy: await runMutant(opened, task) };
    case "search":
      return search(opened, task, request.cases);
  }
};

const answer = async (request: RunnerTask): Promise<TaskReply> => {
  try {
    const reply = await run(request);
    const reason = handOverReason();
    return reason === undefined ? reply : { kind: "hand over", reason, stale: false };
  } catch (error) {
    return isHandOver(error)
      ? { kind: "hand over", reason: error.message, stale: error.stale }
      : { kind: "failed", error: stackOf(error) };
  }
};

const receive = async (request: RunnerRequest): Promise<void> => {
  switch (request.kind) {
    case "package":
      packages.set(request.package, {
        ...request.setup,
        probeSites: new Set(request.setup.probes),
      });
      return;
    case "drop":
      bundles.delete(request.bundle);
      return;
    case "task":
      postMessage(await answer(request));
  }
};

installClocks();
installObservers();
installHistories();
recordUnhandled();
const configured = fc.readConfigureGlobal();
fc.configureGlobal({ ...configured, seed: configured.seed ?? DEFAULT_SEED });
self.onmessage = ({ data }: MessageEvent<RunnerRequest>) => {
  void receive(data);
};
