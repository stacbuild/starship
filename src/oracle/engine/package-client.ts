import { Function } from "effect";
import { Refusal } from "@tanstack/oracles/oracle-gaps/ending.mjs";
import type { CaseTable } from "./case-table.ts";
import type {
  Bundle,
  CaseSearch,
  FinishedCopy,
  FinishedSearch,
  MutantCopy,
  PackageSetup,
  SharedRun,
  Task,
  TaskReply,
  WholeRun,
} from "./messages.ts";
import type { OwnersReply, OwnersRequest } from "./owners-request.ts";
import type { PackageAnswer, PackageMessage } from "./package-messages.ts";
import type { TimeLimit } from "./scheduler.ts";
import { StaleEngine } from "./stale-engine.ts";
import type { TypeErrors, TypeProject } from "./type-errors.ts";

type Running<Result> = {
  readonly done: Promise<Result | undefined>;
  readonly cancel: () => void;
};

type Turn = { readonly limit?: TimeLimit; readonly isExclusive?: boolean };

export type PackageClient = {
  readonly workers: number;
  readonly setUp: (setup: PackageSetup) => void;
  readonly provide: (bundle: Bundle) => void;
  readonly provideCases: (bundle: string, table: CaseTable) => void;
  readonly drop: (bundle: string) => void;
  readonly copy: (
    task: SharedRun | WholeRun | MutantCopy,
    cost: number,
    turn?: Turn,
  ) => Running<FinishedCopy>;
  readonly search: (task: CaseSearch, cost: number) => Running<FinishedSearch>;
  readonly loaded: (paths: ReadonlyArray<string>) => void;
  readonly findOwners: (request: OwnersRequest | undefined) => void;
  readonly findTypes: (projects: ReadonlyArray<TypeProject>) => void;
  readonly owners: Promise<OwnersReply>;
  readonly types: Promise<TypeErrors>;
  readonly receive: (answer: PackageAnswer) => void;
};

const UNMUTATED_LIMIT: TimeLimit = { ms: 600_000, cause: "out of time" };
const SEARCH_LIMIT: TimeLimit = { ms: 60_000, cause: "out of time" };

export const createClient: {
  (post: (message: PackageMessage) => void): (workers: number) => PackageClient;
  (workers: number, post: (message: PackageMessage) => void): PackageClient;
} = Function.dual(2, (workers: number, post: (message: PackageMessage) => void): PackageClient => {
  const waiting = new Map<number, (reply: TaskReply) => void>();
  const owners = Promise.withResolvers<OwnersReply>();
  const types = Promise.withResolvers<TypeErrors>();
  let asked = 0;

  const run = <Result>(
    task: Task,
    cost: number,
    { limit = UNMUTATED_LIMIT, isExclusive }: Turn,
    read: (reply: TaskReply) => Result | undefined,
  ): Running<Result> => {
    const id = asked;
    asked += 1;
    const { promise, resolve, reject } = Promise.withResolvers<Result | undefined>();
    waiting.set(id, (reply) => {
      waiting.delete(id);
      if (reply.kind === "failed") {
        reject(new Error(reply.error));
      } else if (reply.kind === "refused") {
        reject(new Refusal(reply.cause, reply.fix));
      } else if (reply.kind === "stale") {
        reject(StaleEngine.make({ message: reply.missing }));
      } else {
        resolve(read(reply));
      }
    });
    post({ kind: "task", id, cost, limit, isExclusive, task });
    return {
      done: promise,
      cancel: () => {
        if (waiting.delete(id)) {
          post({ kind: "cancel", id });
          resolve(undefined);
        }
      },
    };
  };

  return {
    workers,
    setUp: (setup) => {
      post({ kind: "setup", setup });
    },
    provide: (bundle) => {
      post({ kind: "bundle", bundle });
    },
    provideCases: (bundle, table) => {
      post({ kind: "cases", bundle, table });
    },
    drop: (bundle) => {
      post({ kind: "drop", bundle });
    },
    copy: (task, cost, turn = {}) =>
      run(task, cost, turn, (reply) => (reply.kind === "finished" ? reply.copy : undefined)),
    search: (task, cost) =>
      run(task, cost, { limit: SEARCH_LIMIT }, (reply) =>
        reply.kind === "searched" ? reply.search : undefined,
      ),
    loaded: (paths) => {
      post({ kind: "loaded", paths });
    },
    findOwners: (request) => {
      post({ kind: "find owners", request });
    },
    findTypes: (projects) => {
      post({ kind: "find types", projects });
    },
    owners: owners.promise,
    types: types.promise,
    receive: (answer) => {
      switch (answer.kind) {
        case "reply":
          waiting.get(answer.id)?.(answer.reply);
          return;
        case "owners":
          owners.resolve(answer.reply);
          return;
        case "types":
          types.resolve(answer.errors);
      }
    },
  };
});
