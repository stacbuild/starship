import { String } from "effect";
import type { InstrumentedSites } from "@tanstack/oracles/oracle-gaps/mutation-switch.cjs";

export type CopySites = {
  readonly sites: InstrumentedSites;
  readonly begin: () => void;
  readonly end: () => number;
  readonly spun: () => boolean;
};

export type LeanSites = CopySites & {
  readonly touchedMutant: () => boolean;
  readonly reset: (mutant: number | null, budget: number, probes: ReadonlySet<number>) => void;
};

export const SITES = "__oracleSites$";

export const callLocalSites = (code: string): string =>
  String.replaceAll(
    "globalThis.__oracleGaps",
    SITES,
  )(String.replaceAll("globalThis.__oracleGaps.v(", "(0, ")(code));
