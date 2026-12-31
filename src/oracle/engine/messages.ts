import type { LawVerdict, Route, TestRow, Unit } from "@tanstack/oracles/oracle-gaps/classify.mjs";
import type { CaseTable } from "./case-table.ts";
import type { Spent } from "./meter.ts";

export type Bundle = {
  readonly id: string;
  readonly file: string;
  readonly code: string;
  readonly installed: ReadonlyArray<string>;
};

export type PackageSetup = {
  readonly directory: string;
  readonly seedVariable: string;
  readonly seed: string | undefined;
  readonly probes: ReadonlyArray<number>;
  readonly allowsSqlite: boolean;
};

type OnBundle = { readonly file: string; readonly bundle: string };

export type SharedCounters = Int32Array<SharedArrayBuffer>;

export type CancelSignal = Int32Array<SharedArrayBuffer>;

export type SharedRun = OnBundle & {
  readonly kind: "share";
  readonly counters: SharedCounters;
  readonly isFirst: boolean;
};

export type WholeRun = OnBundle & {
  readonly kind: "whole";
  readonly select: ReadonlyArray<string> | null;
  readonly records: boolean;
  readonly seed?: string;
};

export type MutantCopy = OnBundle & {
  readonly kind: "copy";
  readonly mutant: number;
  readonly select: ReadonlyArray<string> | null;
  readonly ignore: ReadonlyArray<string>;
  readonly callBudget: number;
  readonly horizon: number;
  readonly stopsAtKill: boolean;
};

export type SearchedMutant = {
  readonly number: number;
  readonly from: number;
  readonly hints: ReadonlyArray<number>;
};

export type CaseSearch = OnBundle & {
  readonly kind: "search";
  readonly mutants: ReadonlyArray<SearchedMutant>;
  readonly tries: number;
  readonly until: number;
  readonly checksWork: boolean;
  readonly callBudget: number;
  readonly horizon: number;
};

export type Task = SharedRun | WholeRun | MutantCopy | CaseSearch;

type RecordedHistories = {
  readonly changed: Int32Array;
  readonly calls: Int32Array;
  readonly observed: ReadonlyArray<string>;
};

export type RecordedTest = {
  readonly key: string;
  readonly position: number;
  readonly outside: Int32Array;
  readonly histories: RecordedHistories | undefined;
};

export type FinishedCopy = {
  readonly unit: Unit;
  readonly output: string;
  readonly recorded: ReadonlyArray<RecordedTest>;
};

export type Rejection = {
  readonly mutant: number;
  readonly place: number;
  readonly byWork: boolean;
  readonly calls: number;
  readonly row: Pick<TestRow, "clocked" | "observed">;
  readonly route: Route;
  readonly verdicts: ReadonlyArray<LawVerdict>;
  readonly message: string;
};

export type LeftMutant = { readonly mutant: number; readonly next: number | undefined };

export type FinishedSearch = {
  readonly rejected: ReadonlyArray<Rejection>;
  readonly left: ReadonlyArray<LeftMutant>;
  readonly unclear: ReadonlyArray<number>;
  readonly notStarted: ReadonlyArray<number>;
  readonly tried: number;
  readonly spent: ReadonlyArray<Spent & { readonly mutant: number }>;
};

type TaskOutcome =
  | { readonly kind: "finished"; readonly copy: FinishedCopy }
  | { readonly kind: "searched"; readonly search: FinishedSearch }
  | { readonly kind: "nothing left" }
  | { readonly kind: "failed"; readonly error: string }
  | { readonly kind: "refused"; readonly cause: string; readonly fix: string }
  | { readonly kind: "stale"; readonly missing: string };

export type TaskReply = TaskOutcome & { readonly spent?: Spent };

export type FileRead = { readonly kind: "read"; readonly path: string | undefined };

export type RunnerRequest =
  | { readonly kind: "signal"; readonly signal: CancelSignal }
  | { readonly kind: "package"; readonly package: number; readonly setup: PackageSetup }
  | { readonly kind: "drop"; readonly bundle: string }
  | {
      readonly kind: "task";
      readonly package: number;
      readonly task: Task;
      readonly bundle: Bundle | undefined;
      readonly cases: CaseTable | undefined;
    };
