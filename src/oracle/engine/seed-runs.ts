import { Array } from "effect";
import { passOf } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { Pass } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { Refusal } from "@tanstack/oracles/oracle-gaps/ending.mjs";
import type { FinishedCopy } from "./messages.ts";
import type { PackageClient } from "./package-client.ts";
import { isRefusal } from "./refusals.ts";
import type { OracleFile } from "./unmutated.ts";

export type SeedRun = { readonly seed: string; readonly copy: FinishedCopy; readonly pass: Pass };

type SeedRunsInput = {
  readonly client: PackageClient;
  readonly file: OracleFile;
  readonly seeds: ReadonlyArray<string>;
};

const refusedCopy = (file: string, { message, fix }: Refusal): FinishedCopy => ({
  unit: {
    file,
    timedOut: false,
    seconds: 0,
    duration: 0,
    setupErrors: [`refused: ${message}. ${fix}`],
    hooks: [],
    tests: [],
    unhandled: [],
    rows: [],
    killed: false,
  },
  output: "",
  recorded: [],
});

export const hasFailed = ({ pass }: Pick<SeedRun, "pass">): boolean => pass.failed.size > 0;

export const runOnSeeds = async ({
  client,
  file,
  seeds,
}: SeedRunsInput): Promise<ReadonlyArray<SeedRun>> => {
  const { file: path } = file;
  const [{ unit }] = file.runs();
  if (hasFailed({ pass: passOf([[unit]]) })) {
    return [];
  }
  const runOn = async (seed: string): Promise<FinishedCopy | undefined> => {
    try {
      return await client.copy(
        { kind: "whole", file: path, bundle: path, select: null, records: false, seed },
        unit.seconds * 1000,
      ).done;
    } catch (error) {
      if (isRefusal(error)) {
        return refusedCopy(path, error);
      }
      throw error;
    }
  };
  const runs = await Promise.all(
    Array.map(seeds, async (seed) => {
      const copy = await runOn(seed);
      return copy === undefined ? [] : [{ seed, copy, pass: passOf([[copy.unit]]) }];
    }),
  );
  return Array.flatten(runs);
};
