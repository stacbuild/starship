import { Array, Order, Record, String } from "effect";
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import type { EngineTimings } from "../timings.ts";
import { createAnalyses } from "./analyses.ts";
import type { EndedCheck, PackageCheck } from "./checks.ts";
import { readChecks } from "./checks.ts";
import type {
  CheckRequest,
  PackageAnswer,
  PackageMessage,
  PackageTimings,
} from "./package-messages.ts";
import { createReplies } from "./replies.ts";
import type { Runners } from "./runners.ts";
import { startRunners } from "./runners.ts";
import { createSpending } from "./spending.ts";
import { workersFor } from "./workers.ts";

const STDIN = 0;
const INTERNAL_ERROR = 3;
const SLOWEST_MUTANTS = 10;

const setTestEnvironment = ({ env }: Pick<NodeJS.Process, "env">): void => {
  env["NODE_ENV"] ??= "test";
};

const leave = (code: number): void => {
  process.exit(code);
};

const run = (checks: ReadonlyArray<PackageCheck>): void => {
  const workers = workersFor(checks);
  const post = (check: number, answer: PackageAnswer): void => {
    packages[check]?.postMessage(answer);
  };
  const inputs = Array.map(checks, () => new Set<string>());
  const fileReads = Array.map(checks, () => new Map<string, Set<string>>());
  const untraced = new Set<number>();
  const spending = Array.map(checks, createSpending);
  const directories = new Map<number, string>();
  const runners: Runners = startRunners(workers, {
    onReply: (queued, reply) => {
      post(queued.package, { kind: "reply", id: queued.id, reply });
    },
    onRead: (owner, path, oracleFile) => {
      if (path === undefined) {
        untraced.add(owner);
      } else {
        inputs[owner]?.add(path);
        const known = fileReads[owner]?.get(oracleFile) ?? new Set();
        fileReads[owner]?.set(oracleFile, known.add(path));
      }
    },
    onSpent: ({ package: owner, task }, reply) => {
      spending[owner]?.add(task, reply);
    },
  });
  const withSpending = (check: number, timings: PackageTimings): EngineTimings => {
    const directory = directories.get(check) ?? "";
    return {
      workers,
      ...timings,
      files: spending[check]?.files((file) => relative(directory, file)) ?? [],
      slowestMutants: spending[check]?.slowestMutants(SLOWEST_MUTANTS) ?? [],
    };
  };
  const analyses = createAnalyses(checks.length, post);
  const open = new Set(checks.keys());
  const replies = createReplies();

  const end = (ended: EndedCheck): void => {
    if (!open.delete(ended.check)) {
      return;
    }
    replies.send(ended);
    runners.leave(ended.check);
    analyses.leave(ended.check);
    if (open.size === 0) {
      replies.sent().then(
        () => leave(0),
        () => leave(INTERNAL_ERROR),
      );
    }
  };

  const receive = (check: number, message: PackageMessage): void => {
    switch (message.kind) {
      case "setup":
        directories.set(check, message.setup.directory);
        runners.setUp(check, message.setup);
        return;
      case "bundle":
        runners.provide(message.bundle);
        return;
      case "cases":
        runners.provideCases(message.bundle, message.table);
        return;
      case "drop":
        runners.drop(message.bundle);
        return;
      case "task": {
        const { id, cost, limit, isExclusive, task } = message;
        runners.add({ package: check, id, cost, limit, isExclusive, task });
        return;
      }
      case "cancel":
        runners.cancel(check, message.id);
        return;
      case "loaded":
        for (const path of message.paths) {
          inputs[check]?.add(path);
        }
        return;
      case "find owners":
        analyses.owners(check, message.request);
        return;
      case "find types":
        analyses.types(check, message.projects);
        return;
      case "ended": {
        const { code, stdout, stderr, isRepeatable, timings } = message;
        const isTraced = isRepeatable && !untraced.has(check);
        const traced = isTraced
          ? {
              inputs: Array.sort([...(inputs[check] ?? [])], Order.String),
              fileReads: Record.fromEntries(
                Array.map([...(fileReads[check] ?? [])], ([file, paths]) => [
                  relative(directories.get(check) ?? "", file),
                  Array.sort([...paths], Order.String),
                ]),
              ),
            }
          : {};
        const timed = timings === undefined ? {} : { timings: withSpending(check, timings) };
        end({ check, code, stdout, stderr, ...traced, ...timed });
      }
    }
  };

  const packageUrl = new URL(
    String.endsWith(".ts")(import.meta.url) ? "./package.ts" : "./package.js",
    import.meta.url,
  ).href;

  const packages = Array.map(checks, (check, index) => {
    const thread = new Worker(packageUrl);
    thread.onmessage = ({ data }: MessageEvent<PackageMessage>) => {
      receive(index, data);
    };
    thread.onerror = ({ message }) => {
      const stderr = `oracle-gaps: error the thread of this package failed: ${message}\n`;
      end({ check: index, code: INTERNAL_ERROR, stdout: "", stderr });
    };
    const request: CheckRequest = { kind: "check", check, workers };
    thread.postMessage(request);
    return thread;
  });
};

setTestEnvironment(process);
const checks = readChecks(readFileSync(STDIN, "utf8"));
if (checks.length > 0) {
  run(checks);
}
