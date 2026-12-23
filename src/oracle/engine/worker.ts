import "./install-guards.ts";
import "./framework.ts";
import fc from "fast-check";
import { installClocks } from "./clocks.ts";
import { recordUnhandled, runCopy } from "./copy.ts";
import { stackOf } from "./error-text.ts";
import { handOverReason, isHandOver } from "./hand-over.ts";
import type { LoadedFile } from "./loading.ts";
import { loadFile } from "./loading.ts";
import type { CopyRequest, WorkerReply, WorkerRequest, WorkerSetup } from "./messages.ts";
import { installObservers } from "./observing.ts";
import { capturedOutput } from "./output.ts";
import { createRecording } from "./recording.ts";

const DEFAULT_SEED = 20_251_102;

const loaded = new Map<string, Promise<LoadedFile>>();
let probes: ReadonlySet<number> = new Set();

const reply = (message: WorkerReply): void => {
  postMessage(message);
};

const setUp = ({ seedVariable, seed, ...setup }: WorkerSetup): void => {
  probes = new Set(setup.probes);
  if (seed === undefined) {
    delete process.env[seedVariable];
  } else {
    process.env[seedVariable] = seed;
  }
  const configured = fc.readConfigureGlobal();
  fc.configureGlobal({ ...configured, seed: configured.seed ?? DEFAULT_SEED });
};

const run = async (request: CopyRequest): Promise<WorkerReply> => {
  const { file, bundle, mutant, records, select, ignore, horizon } = request;
  const code = await loaded.get(bundle);
  if (code === undefined) {
    return { kind: "failed", error: `the worker has no bundle ${bundle}` };
  }
  const recording = records ? createRecording(probes) : undefined;
  code.lean.reset(mutant, request.callBudget, probes);
  const unit = await runCopy({
    file,
    load: code.load,
    counter: recording ?? code.lean,
    recording,
    mutated: mutant !== null,
    select,
    ignore,
    horizon,
  });
  const reason = handOverReason();
  return reason === undefined
    ? { kind: "finished", unit, output: capturedOutput() }
    : { kind: "hand over", reason, stale: false };
};

const answer = async (request: CopyRequest): Promise<void> => {
  try {
    reply(await run(request));
  } catch (error) {
    reply(
      isHandOver(error)
        ? { kind: "hand over", reason: error.message, stale: error.stale }
        : { kind: "failed", error: stackOf(error) },
    );
  }
};

const receive = (request: WorkerRequest): void => {
  switch (request.kind) {
    case "setup":
      setUp(request);
      return;
    case "load": {
      const file = loadFile(request.bundle);
      file.catch(() => undefined);
      loaded.set(request.bundle.id, file);
      return;
    }
    case "drop":
      loaded.delete(request.bundle);
      return;
    case "copy":
      void answer(request);
  }
};

installClocks();
installObservers();
recordUnhandled();
self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  receive(data);
};
