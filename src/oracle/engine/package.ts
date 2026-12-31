import { parseArgs } from "@tanstack/oracles/oracle-gaps/args.mjs";
import { endRun } from "@tanstack/oracles/oracle-gaps/ending.mjs";
import { withoutBaselineSeeds } from "./baseline-seeds.ts";
import type { CheckOutput } from "./check-package.ts";
import { checkPackage } from "./check-package.ts";
import type { EndedCheck, PackageCheck } from "./checks.ts";
import type { PackageClient } from "./package-client.ts";
import { createClient } from "./package-client.ts";
import type {
  CheckRequest,
  PackageAnswer,
  PackageMessage,
  PackageTimings,
} from "./package-messages.ts";
import { STALE_ENGINE, isStale } from "./stale-engine.ts";

type Ended = Pick<EndedCheck, "code" | "stdout" | "stderr"> & {
  readonly isRepeatable: boolean;
  readonly timings?: PackageTimings;
};

const post = (message: PackageMessage): void => {
  postMessage(message);
};

const endWith = (error: unknown, out: string | undefined): Ended => {
  if (isStale(error)) {
    return { code: STALE_ENGINE, stdout: "", stderr: error.message, isRepeatable: false };
  }
  const { exitCode, stderr, done } = endRun(error, out);
  return { code: exitCode, stdout: done === "" ? "" : `${done}\n`, stderr, isRepeatable: false };
};

const run = async (check: PackageCheck, client: PackageClient): Promise<Ended> => {
  let out: string | undefined;
  try {
    const options = parseArgs(withoutBaselineSeeds(check.args), check.directory);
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
