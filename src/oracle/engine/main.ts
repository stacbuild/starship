import { readFileSync, writeSync } from "node:fs";
import { availableParallelism } from "node:os";
import { createAnalyses } from "./analyses.ts";
import type { EndedCheck, PackageCheck } from "./checks.ts";
import { readChecks } from "./checks.ts";
import type { CheckRequest, PackageAnswer, PackageMessage } from "./package-messages.ts";
import type { Runners } from "./runners.ts";
import { startRunners } from "./runners.ts";

const STDIN = 0;
const STDOUT = 1;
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

const setVitestEnvironment = ({ env }: Pick<NodeJS.Process, "env">): void => {
  env["TEST"] = "true";
  env["VITEST"] = "true";
  env["NODE_ENV"] ??= "test";
};

const writeLine = (ended: EndedCheck): void => {
  const line = Buffer.from(`${JSON.stringify(ended)}\n`);
  for (let written = 0; written < line.length;) {
    written += writeSync(STDOUT, line, written);
  }
};

const run = (checks: ReadonlyArray<PackageCheck>): void => {
  const workers = workersFor(checks);
  const post = (check: number, answer: PackageAnswer): void => {
    packages[check]?.postMessage(answer);
  };
  const runners: Runners = startRunners(workers, (queued, reply) => {
    post(queued.package, { kind: "reply", id: queued.id, reply });
  });
  const analyses = createAnalyses(checks.length, post);
  const open = new Set(checks.keys());

  const end = (ended: EndedCheck): void => {
    if (!open.delete(ended.check)) {
      return;
    }
    writeLine(ended);
    runners.leave(ended.check);
    analyses.leave(ended.check);
    if (open.size === 0) {
      process.exit(0);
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
      case "find owners":
        analyses.owners(check, message.request);
        return;
      case "find types":
        analyses.types(check, message.projects);
        return;
      case "ended": {
        const { code, stdout, stderr } = message;
        end({ check, code, stdout, stderr });
      }
    }
  };

  const packages = checks.map((check, index) => {
    const thread = new Worker(new URL("./package.ts", import.meta.url).href);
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

setVitestEnvironment(process);
const checks = readChecks(readFileSync(STDIN, "utf8"));
if (checks.length > 0) {
  run(checks);
}
