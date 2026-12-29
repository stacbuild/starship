import { recoverChecks, type VerificationOutbox } from "@acme/membership";
import type { Reporter } from "@acme/observability";
import type { ScheduledJob } from "@acme/worker-runtime";
import type { Effect } from "effect";

export type RecoveryRunner = <A, E>(
  effect: Effect.Effect<A, E, VerificationOutbox | Reporter>,
) => Promise<A>;

export const makeRecoverMembershipChecks = (
  run: RecoveryRunner,
): ScheduledJob<{
  readonly started: number;
  readonly expired: number;
  readonly failed: number;
}> => ({
  id: "recover-membership-checks",
  cron: "*/5 * * * *",
  run: () => run(recoverChecks()),
});
