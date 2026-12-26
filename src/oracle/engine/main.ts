import { readFileSync } from "node:fs";
import { availableParallelism } from "node:os";
import { createAnalyses } from "./analyses.ts";
import type { EndedCheck, PackageCheck } from "./checks.ts";
import { readChecks } from "./checks.ts";
import type { CheckRequest, PackageAnswer, PackageMessage } from "./package-messages.ts";
import { createReplies } from "./replies.ts";
import type { Runners } from "./runners.ts";
import { startRunners } from "./runners.ts";

const STDIN = 0;
const INTERNAL_ERROR = 3;
const FEWEST_WORKERS = 2;
const MOST_WORKERS = 16;
const CONTEXTS = "--contexts";

const workersFor = (checks: ReadonlyArray<PackageCheck>): number => {
  const given = checks.flatMap(({ args }) => {
    const at = args.indexOf(CONTEXTS);
    return at < 0 ? [] : [Number(args[at + 1])];
  });
  return given.length > 0
    ? Math.max(...given)
    : Math.max(FEWEST_WORKERS, Math.min(MOST_WORKERS, availableParallelism()));
};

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
  const inputs = checks.map(() => new Set<string>());
  const untraced = new Set<number>();
  const runners: Runners = startRunners(workers, {
    onReply: (queued, reply) => {
      post(queued.package, { kind: "reply", id: queued.id, reply });
    },
    onRead: (owner, path) => {
      if (path === undefined) {
        untraced.add(owner);
      } else {
        inputs[owner]?.add(path);
      }
    },
  });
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
        const { id, cost, limit, task } = message;
        runners.add({ package: check, id, cost, limit, task });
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
        const { code, stdout, stderr, isRepeatable } = message;
        const isTraced = isRepeatable && !untraced.has(check);
        const traced = isTraced ? { inputs: [...(inputs[check] ?? [])].toSorted() } : {};
        end({ check, code, stdout, stderr, ...traced });
      }
    }
  };

  const packageUrl = new URL(
    import.meta.url.endsWith(".ts") ? "./package.ts" : "./package.js",
    import.meta.url,
  ).href;

  const packages = checks.map((check, index) => {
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
