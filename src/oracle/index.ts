import { oracleProperty as tanstackOracleProperty } from "@tanstack/oracles";
import type {
  OracleLaw as TanStackOracleLaw,
  OraclePropertyOptions as TanStackOraclePropertyOptions,
} from "@tanstack/oracles";

export {
  OracleCheckpointFailure,
  OracleDataError,
  OracleFailureReport,
  OracleModelError,
  OracleViolation,
  assertRegisteredOracleProperty,
  atOracleCheckpoint,
  configureOracles,
  createOracleFailureFidelity,
  differs,
  forwardCut,
  oracleCalibrationTest,
  oracleFixedSeed,
  oraclePropertyOptions,
  oracleRandomParameters,
  oracleReplayReporter,
  oracleReplayRequested,
  oracleReplaySkips,
  oracleReplayTest,
  oracleRoute,
  oracleRouteOf,
  oracleRuns,
  pass,
  readOracleRunConfig,
  recordOracleFiniteReplay,
  recordOracleReplay,
  scheduleFrom,
  validateOraclePropertyRegistry,
  violation,
  withOracleFixedHistories,
  withinTurns,
} from "@tanstack/oracles";
export type {
  Calibration,
  CalibrationHistory,
  ConstructedHistory,
  DataScheduler,
  DeclaredState,
  EnumeratedHistories,
  FixedHistory,
  GeneratedHistories,
  Observation,
  OracleConfigurationOptions,
  OracleReplayConfig,
  OracleReplayWitness,
  OracleRoute,
  ProbeHistories,
  ReadonlyHistory,
  Verdict,
} from "@tanstack/oracles";
export * as fc from "fast-check";
import { Effect } from "effect";
import type { Exit, Scope } from "effect";
import { TestClock } from "effect/testing";

export type OracleLaw = TanStackOracleLaw & { readonly feature?: string };

export type OraclePropertyOptions<THistory, TExpected, TPlan = THistory> = Omit<
  TanStackOraclePropertyOptions<THistory, TExpected, TPlan>,
  "law"
> & { readonly law: OracleLaw };

export const oracleProperty: <const THistory, TExpected, TPlan = THistory>(
  options: OraclePropertyOptions<THistory, TExpected, TPlan>,
) => void = tanstackOracleProperty;

export const runOracleEffect = <A, E>(
  effect: Effect.Effect<A, E, Scope.Scope>,
): Promise<Exit.Exit<A, E>> =>
  Effect.runPromiseExit(effect.pipe(Effect.scoped, Effect.provide(TestClock.layer())));
