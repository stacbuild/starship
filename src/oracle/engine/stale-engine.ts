export const STALE_ENGINE = 79;

export class StaleEngine extends Error {
  override readonly name = "StaleEngine";
}

export const isStale = (error: unknown): error is StaleEngine =>
  Error.isError(error) && error.name === "StaleEngine";
