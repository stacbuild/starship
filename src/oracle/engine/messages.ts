import type { Unit } from "@tanstack/oracles/oracle-gaps/classify.mjs";

export type Bundle = {
  readonly id: string;
  readonly file: string;
  readonly code: string;
  readonly installed: ReadonlyArray<string>;
};

export type WorkerSetup = {
  readonly kind: "setup";
  readonly seedVariable: string;
  readonly seed: string | undefined;
  readonly probes: ReadonlyArray<number>;
};

export type CopyRequest = {
  readonly kind: "copy";
  readonly file: string;
  readonly bundle: string;
  readonly records: boolean;
  readonly mutant: number | null;
  readonly select: ReadonlyArray<string> | null;
  readonly ignore: ReadonlyArray<string>;
  readonly callBudget: number;
  readonly horizon: number | undefined;
};

export type WorkerRequest =
  | WorkerSetup
  | CopyRequest
  | { readonly kind: "load"; readonly bundle: Bundle }
  | { readonly kind: "drop"; readonly bundle: string };

export type FinishedCopy = { readonly unit: Unit; readonly output: string };

export type WorkerReply =
  | (FinishedCopy & { readonly kind: "finished" })
  | { readonly kind: "failed"; readonly error: string }
  | { readonly kind: "hand over"; readonly reason: string; readonly stale: boolean };
