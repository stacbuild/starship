import {
  type MemberAccounts,
  type MembershipRequests,
  type PublicProfiles,
  type VerificationTarget,
  checkVerification,
  expireVerification,
} from "@acme/membership";
import type { Reporter } from "@acme/observability";
import type { WorkerFunction } from "@acme/worker-runtime";
import { Effect } from "effect";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const CHECK_WAITS_MS = [
  ...[1, 2, 3, 5, 10, 20, 30].map((m) => m * MINUTE),
  ...[1, 2, 4, 8, 12].map((h) => h * HOUR),
];
const LAST_CHECK_WAIT_MS = 24 * HOUR;
const RETRIES = 3;

export type MembershipRunner = <A, E>(
  effect: Effect.Effect<A, E, MembershipRequests | MemberAccounts | PublicProfiles | Reporter>,
) => Promise<A>;

export const makeMembershipVerification = (
  runMembership: MembershipRunner,
): WorkerFunction<VerificationTarget, unknown> => ({
  id: "membership-request-verification",
  triggerEvent: "membership-request/verification.started",
  retries: RETRIES,
  handler: async ({ event, step, attempt }) => {
    const target = event.data;
    for (let check = 0; ; check++) {
      const result = await step.run(`check-${check}`, () =>
        runMembership(checkVerification(target, { lastTry: attempt >= RETRIES })),
      );
      if (result.status !== "waiting") return result;
      const remainingMs = Date.parse(result.expiresAt) - Date.parse(result.checkedAt);
      if (remainingMs <= 0) {
        return await step.run("expire", () => runMembership(expireVerification(target)));
      }
      await step.sleep(
        `wait-${check}`,
        Math.min(CHECK_WAITS_MS[check] ?? LAST_CHECK_WAIT_MS, remainingMs),
      );
    }
  },
});
