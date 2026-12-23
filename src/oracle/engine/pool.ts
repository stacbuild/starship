import { HandOver } from "./hand-over.ts";
import type {
  Bundle,
  CopyRequest,
  FinishedCopy,
  WorkerReply,
  WorkerRequest,
  WorkerSetup,
} from "./messages.ts";

export type TimeLimit = { readonly ms: number; readonly cause: string };

type Asked = {
  readonly file: string;
  readonly since: number;
  readonly limit: TimeLimit;
  readonly finished: (copy: FinishedCopy) => void;
  readonly failed: (error: Error) => void;
};

export type Slot = {
  worker: Worker;
  bundles: Set<string>;
  asked: Asked | undefined;
  failure: Error | undefined;
};

export type Pool = {
  readonly slots: ReadonlyArray<Slot>;
  readonly setUp: (setup: WorkerSetup) => void;
  readonly provide: (bundle: Bundle) => void;
  readonly drop: (slot: Slot, bundle: string) => void;
  readonly ask: (slot: Slot, request: CopyRequest, limit: TimeLimit) => Promise<FinishedCopy>;
  readonly replace: (slot: Slot) => void;
};

const LOOK_EVERY_MS = 250;

const failSlot = (slot: Slot, error: Error): void => {
  slot.failure = error;
  slot.asked?.failed(error);
  slot.asked = undefined;
};

const receive = (slot: Slot, reply: WorkerReply): void => {
  const { asked } = slot;
  slot.asked = undefined;
  switch (reply.kind) {
    case "finished":
      asked?.finished({ unit: reply.unit, output: reply.output });
      return;
    case "hand over":
      asked?.failed(new HandOver(reply.reason, reply.stale));
      return;
    case "failed":
      asked?.failed(new Error(reply.error));
  }
};

const startWorker = (): Worker => new Worker(new URL("./worker.ts", import.meta.url).href);

const connect = (slot: Slot): void => {
  const { worker } = slot;
  worker.onmessage = ({ data }: MessageEvent<WorkerReply>) => {
    if (slot.worker === worker) {
      receive(slot, data);
    }
  };
  worker.onerror = ({ message }) => {
    if (slot.worker === worker) {
      failSlot(slot, new Error(`a worker failed: ${message}`));
    }
  };
};

const createSlot = (): Slot => {
  const slot = {
    worker: startWorker(),
    bundles: new Set<string>(),
    asked: undefined,
    failure: undefined,
  };
  connect(slot);
  return slot;
};

const post = ({ worker }: Slot, request: WorkerRequest): void => {
  worker.postMessage(request);
};

export const startPool = (size: number): Pool => {
  const slots = Array.from({ length: size }, createSlot);
  const bundles = new Map<string, Bundle>();
  let setup: WorkerSetup | undefined;

  const replace = (slot: Slot): void => {
    void slot.worker.terminate();
    slot.worker = startWorker();
    slot.bundles.clear();
    connect(slot);
    if (setup !== undefined) {
      post(slot, setup);
    }
  };

  const ask = (slot: Slot, request: CopyRequest, limit: TimeLimit): Promise<FinishedCopy> => {
    if (slot.failure !== undefined) {
      return Promise.reject(slot.failure);
    }
    const bundle = bundles.get(request.bundle);
    if (bundle !== undefined && !slot.bundles.has(bundle.id)) {
      slot.bundles.add(bundle.id);
      post(slot, { kind: "load", bundle });
    }
    const answered = Promise.withResolvers<FinishedCopy>();
    slot.asked = {
      file: request.file,
      since: performance.now(),
      limit,
      finished: answered.resolve,
      failed: answered.reject,
    };
    post(slot, request);
    return answered.promise;
  };

  const cutLate = (slot: Slot): void => {
    const { asked } = slot;
    if (asked === undefined || performance.now() - asked.since <= asked.limit.ms) {
      return;
    }
    const { file, limit, finished } = asked;
    slot.asked = undefined;
    replace(slot);
    finished({
      unit: { file, timedOut: true, seconds: limit.ms / 1000, cause: limit.cause },
      output: "",
    });
  };

  setInterval(() => {
    for (const slot of slots) {
      cutLate(slot);
    }
  }, LOOK_EVERY_MS).unref();

  return {
    slots,
    setUp: (given) => {
      setup = given;
      for (const slot of slots) {
        post(slot, given);
      }
    },
    provide: (bundle) => {
      bundles.set(bundle.id, bundle);
    },
    drop: (slot, bundle) => {
      bundles.delete(bundle);
      slot.bundles.delete(bundle);
      post(slot, { kind: "drop", bundle });
    },
    ask,
    replace,
  };
};
