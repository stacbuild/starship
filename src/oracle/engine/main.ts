import { writeSync } from "node:fs";
import { availableParallelism } from "node:os";
import { parseArgs } from "@tanstack/oracles/oracle-gaps/args.mjs";
import type { GapOptions } from "@tanstack/oracles/oracle-gaps/args.mjs";
import { endRun } from "@tanstack/oracles/oracle-gaps/ending.mjs";
import { checkPackage } from "./check-package.ts";
import { HandOver, NOT_FOR_ENGINE, STALE_ENGINE, isHandOver } from "./hand-over.ts";

const STDOUT = 1;
const STDERR = 2;
const FEWEST_WORKERS = 2;
const MOST_WORKERS = 16;

const end = (exitCode: number, stdout: string, stderr: string): never => {
  writeSync(STDERR, stderr);
  writeSync(STDOUT, stdout);
  process.exit(exitCode);
};

const refuseUnsupported = ({ noMutants, diffBase, auditReuse }: GapOptions): void => {
  const given = [
    ...(noMutants ? ["--no-mutants"] : []),
    ...(diffBase === undefined ? [] : ["--diff-base"]),
    ...(auditReuse === undefined ? [] : ["--audit-reuse"]),
  ];
  if (given.length > 0) {
    throw new HandOver(`the engine does not take ${given.join(", ")}`);
  }
};

const workersFor = (args: ReadonlyArray<string>, { contexts }: GapOptions): number =>
  args.some((arg) => /^--contexts(?:=|$)/.test(arg))
    ? contexts
    : Math.max(FEWEST_WORKERS, Math.min(MOST_WORKERS, availableParallelism()));

const setVitestEnvironment = ({ env }: Pick<NodeJS.Process, "env">): void => {
  env["TEST"] = "true";
  env["VITEST"] = "true";
  env["NODE_ENV"] ??= "test";
};

const run = async (args: ReadonlyArray<string>): Promise<never> => {
  let out: string | undefined;
  try {
    const options = parseArgs(args);
    if (options.stop === true) {
      return end(0, "", "");
    }
    refuseUnsupported(options);
    out = options.out;
    const { stdout, stderr } = await checkPackage(options, workersFor(args, options));
    return end(0, stdout, stderr);
  } catch (error) {
    if (isHandOver(error)) {
      const [reason] = error.message.split("\n");
      const next = error.stale ? "it is built again" : "Node runs the check";
      return end(
        error.stale ? STALE_ENGINE : NOT_FOR_ENGINE,
        "",
        `oracle-gaps: note not for this engine, so ${next}: ${reason}\n`,
      );
    }
    const { exitCode, stderr, done } = endRun(error, out);
    return end(exitCode, done === "" ? "" : `${done}\n`, stderr);
  }
};

setVitestEnvironment(process);
await run(process.argv.slice(2));
