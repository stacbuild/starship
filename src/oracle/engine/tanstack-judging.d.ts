declare module "@tanstack/oracles/oracle-gaps/classify.mjs" {
  import type { Mutant } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
  export type Route = string | undefined;
  export type LawVerdict = {
    readonly property: string;
    readonly law: string;
    readonly checkpoint: string;
    readonly route: Route;
  };
  export type ShownOperand = ReadonlyArray<string>;
  export type TestRow = {
    readonly key: string;
    readonly background?: true;
    readonly hash?: string;
    readonly count?: number;
    readonly observed?: string | undefined;
    readonly hits?: ReadonlyArray<number>;
    readonly infected?: ReadonlyArray<number>;
    readonly operands?: ReadonlyArray<readonly [number, readonly [ShownOperand, ShownOperand]]>;
    readonly outcomes?: ReadonlyArray<readonly [number, readonly [boolean, boolean]]>;
    readonly calls?: number;
    readonly verdicts?: ReadonlyArray<LawVerdict>;
    readonly route?: Route;
    readonly clocked?: true;
    readonly work?: number | undefined;
    readonly ms?: number;
    readonly state?: "pass" | "fail" | "skip";
    readonly message?: string;
  };
  export type TestResult = {
    readonly key: string;
    readonly fullName: string;
    readonly names?: ReadonlyArray<string>;
    readonly state: "passed" | "failed" | "skipped";
    readonly message: string;
  };
  export type FinishedUnit = {
    readonly file: string;
    readonly timedOut: false;
    readonly seconds: number;
    readonly duration: number;
    readonly setupErrors: ReadonlyArray<string>;
    readonly hooks: ReadonlyArray<never>;
    readonly tests: ReadonlyArray<TestResult>;
    readonly unhandled: ReadonlyArray<string>;
    readonly rows: ReadonlyArray<readonly [string, TestRow]>;
    readonly killed: boolean;
    readonly cause?: never;
    readonly builtIn?: never;
    readonly spunBy?: never;
  };
  export type CutTest = {
    readonly key: string | undefined;
    readonly test: string | undefined;
    readonly route: Route;
    readonly clocked?: true;
  };
  export type CutUnit = {
    readonly file: string;
    readonly timedOut: true;
    readonly seconds: number;
    readonly cause: string;
    readonly spin?: boolean;
    readonly builtIn?: ReadonlyArray<CutTest> | undefined;
    readonly spunBy?: string | undefined;
    readonly earlyVerdicts?: ReadonlyArray<LawVerdict & { readonly test: string }>;
    readonly tests?: never;
    readonly rows?: never;
    readonly killed?: never;
  };
  export type Unit = FinishedUnit | CutUnit;
  export type Rows = ReadonlyMap<string, TestRow>;
  export type Pass = {
    readonly units: ReadonlyArray<Unit>;
    readonly rows: Map<string, TestRow>;
    readonly failed: ReadonlyMap<string, string>;
    readonly failing: ReadonlyMap<string, ReadonlyArray<string>>;
    readonly passing: ReadonlySet<string>;
  };
  export type Baseline = {
    readonly nondeterministic: ReadonlySet<string>;
    readonly leftOut: ReadonlySet<string>;
    readonly work: ReadonlyMap<string, number>;
  };
  export type Targets = {
    readonly oracleKeys: ReadonlyArray<string>;
    readonly testKeys: ReadonlyArray<string>;
    readonly oracleTargets: ReadonlyArray<string>;
    readonly testTargets: ReadonlyArray<string>;
  };
  export type Judgement = {
    readonly outcome: string;
    readonly class?: string;
    readonly detectedOutcome?: string;
    readonly by?: ReadonlyArray<string>;
    readonly laws?: ReadonlyArray<string>;
    readonly randomAlso?: boolean;
    readonly changedTests?: ReadonlyArray<string>;
  };
  export const reproducibleRoutes: ReadonlySet<string>;
  export function outcomeOf(
    units: ReadonlyArray<Unit>,
    nondeterministic?: ReadonlySet<string>,
  ): Judgement;
  export function passOf(contexts: ReadonlyArray<ReadonlyArray<Unit>>): Pass;
  export function baselineOf(first: Rows, second: Rows, failing: ReadonlyArray<string>): Baseline;
  export function targetsOf(
    mutant: Mutant,
    baseline: Baseline,
    owners: ReadonlySet<string>,
    oracleFiles: ReadonlySet<string>,
  ): Targets;
  export function judgeMutant(
    mutant: Mutant,
    run: {
      readonly owners: ReadonlySet<string>;
      readonly listed: ReadonlySet<string>;
      readonly targets: Targets;
      readonly units: ReadonlyArray<Unit>;
      readonly baseline: Baseline;
    },
  ): Judgement;
  export function judgeAuthored(
    units: ReadonlyArray<Unit>,
    baseline: Baseline,
    listed: ReadonlySet<string>,
  ): Judgement;
  export function blockersOf(
    owners: ReadonlySet<string>,
    first: Pass,
    targets: Targets | undefined,
    baseline: Baseline,
    units: ReadonlyArray<Unit>,
  ): ReadonlyArray<string>;
  export function blockedOr(judged: Judgement, blockers: ReadonlyArray<string>): Judgement;
}

declare module "@tanstack/oracles/oracle-gaps/plan.mjs" {
  import type { Baseline, Rows, Targets, Unit } from "@tanstack/oracles/oracle-gaps/classify.mjs";
  import type { OwnershipSnapshot } from "@tanstack/oracles/oracle-gaps/owners.mjs";
  export const MUTANT_LIMIT_MS: number;
  export function sourceOwnersOf(
    snapshot: OwnershipSnapshot,
    sources: ReadonlyArray<string>,
  ): ReadonlySet<string>;
  export function firstPassOwners(selection: {
    readonly oracleFiles: ReadonlySet<string>;
    readonly sourced: boolean;
    readonly only: boolean;
    readonly sourceOwners: ReadonlySet<string>;
    readonly mutantOwners: ReadonlySet<string>;
  }): ReadonlySet<string>;
  export function firstPassFiles(selection: {
    readonly testFiles: ReadonlyArray<string>;
    readonly oracleFiles: ReadonlySet<string>;
    readonly owners: ReadonlySet<string>;
    readonly ordinary: boolean;
  }): ReadonlyArray<string>;
  export function judgingFiles(selection: {
    readonly files: ReadonlyArray<string>;
    readonly oracleFiles: ReadonlySet<string>;
    readonly failed: ReadonlySet<string>;
    readonly broken: ReadonlySet<string>;
    readonly ordinary: boolean;
  }): ReadonlyArray<string>;
  export function callBudget(mostCalls: number | undefined): number;
  export function backstopMs(hangLimit: number, seconds: number): number;
  export function workBudget(mostCalls: ReadonlyArray<number | undefined>): number;
  export function mostCallsOf(passes: ReadonlyArray<Rows>): ReadonlyMap<string, number>;
  export function valueChangesOf(
    passes: ReadonlyArray<Rows>,
  ): ReadonlyMap<string, ReadonlySet<number>>;
  export function changesNothing(
    number: number,
    targets: Targets,
    evidence: {
      readonly unmutated: ReadonlyMap<string, Unit>;
      readonly valueChanges: ReadonlyMap<string, ReadonlySet<number>>;
      readonly nondeterministic: ReadonlySet<string>;
    },
  ): boolean;
  export function cutByTime(unit: Unit): boolean;
  export function countOnly(unit: Unit, work: Baseline["work"]): Unit;
  export function lawCut(unit: Unit, failingLaws: ReadonlySet<string>): boolean;
  export function countedCopies(
    copies: ReadonlyArray<{ readonly file: string; readonly unit: Unit }>,
    rules: {
      readonly budget: number;
      readonly work: Baseline["work"];
      readonly failingLaws: ReadonlySet<string>;
      readonly kills: (unit: Unit) => boolean;
    },
  ): Promise<{ readonly units: ReadonlyArray<Unit>; readonly overBudget: boolean }>;
  export function judgeSequence(selection: {
    readonly tests: ReadonlyArray<{ readonly key: string; readonly ms: number }>;
    readonly reaching: ReadonlyArray<string>;
    readonly background: boolean;
  }): ReadonlyArray<ReadonlyArray<string>> | null;
}

declare module "@tanstack/oracles/oracle-gaps/report.mjs" {
  import type { Judgement, TestResult } from "@tanstack/oracles/oracle-gaps/classify.mjs";
  import type { Mutant } from "@tanstack/oracles/oracle-gaps/schemata.mjs";
  import type { TypecheckReport } from "@tanstack/oracles/oracle-gaps/typecheck.mjs";
  export type MutantCut = {
    readonly ran: number;
    readonly of: number;
    readonly next: string;
    readonly file?: string;
    readonly names?: ReadonlyArray<string>;
  };
  export type JudgedMutant = Judgement & {
    readonly oracleFiles?: ReadonlyArray<string>;
    readonly ordinaryFiles?: ReadonlyArray<string>;
    readonly id: string;
    readonly key?: string;
    readonly source: string;
    readonly number?: number;
    readonly schema?: boolean;
    readonly position?: number;
    readonly original?: string;
    readonly replacement?: string;
    readonly function?: string;
    readonly probeGuard?: boolean;
    readonly cut?: MutantCut | undefined;
  };
  export type BaselineFile = {
    readonly file: string;
    readonly ordinary: boolean;
    readonly replays: boolean;
    readonly failure: string | undefined;
    readonly laws: ReadonlyArray<string> | undefined;
    readonly tests: ReadonlyArray<TestResult>;
  };
  type Report = {
    readonly results: ReadonlyArray<JudgedMutant>;
    readonly run: { readonly id: string; readonly inputs: string };
    readonly excluded: ReadonlyArray<never>;
    readonly baseline: ReadonlyArray<BaselineFile>;
    readonly typecheck: TypecheckReport;
  };
  export function authoredKey(source: string, id: string): string;
  export function keyAndSelect(
    mutants: ReadonlyArray<Mutant>,
    selection: {
      readonly only: ReadonlySet<string> | undefined;
      readonly sample: number | undefined;
      readonly sources: ReadonlyArray<string>;
    },
  ): ReadonlyArray<Mutant>;
  export function gapsOf(results: ReadonlyArray<JudgedMutant>): ReadonlyArray<JudgedMutant>;
  export function renderReport(report: Report): string;
  export function renderStdout(
    report: Report & {
      readonly pkg: string;
      readonly paths: { readonly report: string; readonly results: string };
    },
  ): string;
}

declare module "@tanstack/oracles/oracle-gaps/stream.mjs" {
  import type { BaselineFile, JudgedMutant } from "@tanstack/oracles/oracle-gaps/report.mjs";
  export function streamLine(kind: string, text: string): string;
  export function escapeControls(text: string): string;
  export function gapLine(result: JudgedMutant): string;
  export function progressLine(progress: {
    readonly judged: number;
    readonly total: number;
    readonly gaps: number;
  }): string;
  export function baselineLines(files: ReadonlyArray<BaselineFile>): ReadonlyArray<string>;
  export function replayLines(
    words: ReadonlyArray<string>,
    platform: string,
  ): ReadonlyArray<string>;
  export function verdictLine(files: ReadonlyArray<BaselineFile>): string;
  export function blockedLines(files: ReadonlyArray<BaselineFile>): ReadonlyArray<string>;
}

declare module "@tanstack/oracles/oracle-gaps/paths.mjs" {
  export function posix(path: string): string;
  export function realPathOf(path: string): string;
  export function relativeWithin(dir: string, file: string): string | undefined;
}

declare module "@tanstack/oracles/oracle-gaps/mutation-switch.cjs" {
  export type Operand = string | number | bigint | boolean;
  export type InstrumentedSites = {
    readonly m: (id: number) => boolean;
    readonly v: <Value>(value: Value) => Value;
    readonly cmp: (id: number, a: Operand, b: Operand, op: string) => boolean;
    readonly not: <Value>(id: number, value: Value) => Value | boolean;
    readonly b: (id: number, value: boolean) => boolean;
    readonly chain: <Value>(id: number, value: Value, inner?: number | string) => Value;
    readonly open: (key: string) => void;
    readonly ran: (key: string) => ReadonlyArray<never>;
    readonly cond: <Value>(idTrue: number, idFalse: number, value: Value) => Value | boolean;
  };
  export default function mutationSwitch(listener: {
    readonly active: number | null;
    readonly hit: (id: number) => void;
    readonly infect: (id: number) => void;
    readonly operand: (id: number, a: Operand, b: Operand) => void;
    readonly outcome: (id: number, value: boolean) => void;
  }): InstrumentedSites;
}
