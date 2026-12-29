import { Context, type Effect } from "effect";

export type ReportDetails = {
  readonly tags?: Record<string, string>;
  readonly extra?: Record<string, unknown>;
};

export class Reporter extends Context.Service<
  Reporter,
  {
    readonly exception: (error: unknown, details?: ReportDetails) => Effect.Effect<void>;
  }
>()("@acme/observability/Reporter") {}
