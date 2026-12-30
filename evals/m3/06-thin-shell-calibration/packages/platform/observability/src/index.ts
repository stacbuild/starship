import { Context, Effect, Layer } from "effect";

type ReportDetails = {
  readonly tags?: Record<string, string>;
  readonly extra?: Record<string, string>;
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
