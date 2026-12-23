import { parseArgs } from "@tanstack/oracles/oracle-gaps/args.mjs";
import type { GapOptions } from "@tanstack/oracles/oracle-gaps/args.mjs";
import { endRun } from "@tanstack/oracles/oracle-gaps/ending.mjs";
import type { CheckOutput } from "./check-package.ts";
import { checkPackage } from "./check-package.ts";
import type { EndedCheck, PackageCheck } from "./checks.ts";
import { HandOver, NOT_FOR_ENGINE, STALE_ENGINE, isHandOver } from "./hand-over.ts";
import type { PackageClient } from "./package-client.ts";
import { createClient } from "./package-client.ts";
import type { CheckRequest, PackageAnswer, PackageMessage } from "./package-messages.ts";

type Ended = Omit<EndedCheck, "check">;

const post = (message: PackageMessage): void => {
  postMessage(message);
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

const endWith = (error: unknown, out: string | undefined): Ended => {
  if (isHandOver(error)) {
    const [reason = ""] = error.message.split("\n");
    return { code: error.stale ? STALE_ENGINE : NOT_FOR_ENGINE, stdout: "", stderr: reason };
  }
  const { exitCode, stderr, done } = endRun(error, out);
  return { code: exitCode, stdout: done === "" ? "" : `${done}\n`, stderr };
};

const run = async (check: PackageCheck, client: PackageClient): Promise<Ended> => {
  let out: string | undefined;
  try {
    const options = parseArgs(check.args, check.directory);
    if (options.stop === true) {
      return { code: 0, stdout: "", stderr: "" };
    }
    refuseUnsupported(options);
    out = options.out;
    const output: CheckOutput = await checkPackage(options, check, client);
    return { code: 0, ...output };
  } catch (error) {
    return endWith(error, out);
  }
};

const start = async ({ check, workers }: CheckRequest): Promise<void> => {
  const client = createClient(workers, post);
  self.onmessage = ({ data }: MessageEvent<PackageAnswer>) => {
    client.receive(data);
  };
  post({ kind: "ended", ...(await run(check, client)) });
};

self.onmessage = ({ data }: MessageEvent<CheckRequest>) => {
  void start(data);
};
