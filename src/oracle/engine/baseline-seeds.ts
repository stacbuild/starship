import { Array } from "effect";
import { seedOf } from "./randomness.ts";

export const BASELINE_SEEDS = "--baseline-seeds";
const SEED = "--seed";

const valueOf = (args: ReadonlyArray<string>, flag: string): string | undefined => {
  const at = args.indexOf(flag);
  return at < 0 ? undefined : args[at + 1];
};

const spread = (text: string): number => {
  let hash = seedOf(text);
  hash = Math.imul(hash ^ (hash >>> 16), 0x85_eb_ca_6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2_b2_ae_35);
  return hash ^ (hash >>> 16);
};

export const extraSeedsIn = (args: ReadonlyArray<string>): ReadonlyArray<string> => {
  const count = Number(valueOf(args, BASELINE_SEEDS) ?? 1);
  const primary = Number(valueOf(args, SEED) ?? 0);
  const seeds = new Set([primary]);
  for (let index = 1; seeds.size < count; index += 1) {
    seeds.add(spread(`${primary}:${index}`));
  }
  return Array.map([...seeds].slice(1), String);
};

export const withoutBaselineSeeds = (args: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.filter(args, (arg, at) => arg !== BASELINE_SEEDS && args[at - 1] !== BASELINE_SEEDS);
