import { Context, Effect, Layer } from "effect";

export type ReportDetails = {
  readonly tags?: Record<string, unknown>;
  readonly extra?: Record<string, unknown>;
};

export class Reporter extends Context.Service<
  Reporter,
  {
    readonly exception: (error: unknown, details?: ReportDetails) => Effect.Effect<void>;
  }
>()("@acme/observability/Reporter") {}

export const ReporterLive = Layer.succeed(Reporter, {
  exception: (error, details) => Effect.logError("exception", error, details ?? {}),
});
