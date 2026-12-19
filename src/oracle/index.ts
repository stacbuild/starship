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
  oracleProperty,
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
  useOracleClock,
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
  OracleLaw,
  OraclePropertyOptions,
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

export const runOracleEffect = <A, E>(
  effect: Effect.Effect<A, E, Scope.Scope>,
): Promise<Exit.Exit<A, E>> =>
  Effect.runPromiseExit(effect.pipe(Effect.scoped, Effect.provide(TestClock.layer())));
