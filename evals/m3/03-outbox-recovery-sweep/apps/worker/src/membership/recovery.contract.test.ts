import { describe, expect, test } from "bun:test";
import { OutboxFailure, VerificationOutbox, type UnstartedCheck } from "@acme/membership";
import { Reporter } from "@acme/observability";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { makeRecoverMembershipChecks } from "./recovery";

const NOW = Date.UTC(2026, 11, 29, 12, 0, 0);
const HOUR = 60 * 60 * 1000;

describe("worker outbox recovery sweep contract (LOCKED)", () => {
  test("dispatches live checks, expires past checks, isolates failures, and reports once per failure", async () => {
    const items: ReadonlyArray<UnstartedCheck> = [
      { id: "req-live", code: "ACME-11111", expiresAt: new Date(NOW + HOUR).toISOString() },
      { id: "req-fail", code: "ACME-22222", expiresAt: new Date(NOW + HOUR).toISOString() },
      { id: "req-old", code: "ACME-33333", expiresAt: new Date(NOW - HOUR).toISOString() },
    ];
    const started: string[] = [];
    const expired: string[] = [];
    const reported: Array<{ operation?: string; requestId?: unknown }> = [];

    const layer = Layer.mergeAll(
      TestClock.layer(),
      Layer.succeed(VerificationOutbox, {
        unstarted: () => Effect.succeed(items),
        dispatchStart: (id) =>
          id === "req-fail"
            ? Effect.fail(new OutboxFailure({ cause: new Error("bus down") }))
            : Effect.sync(() => {
                started.push(id);
              }),
        expireNow: (id) =>
          Effect.sync(() => {
            expired.push(id);
          }),
      }),
      Layer.succeed(Reporter, {
        exception: (_err, details) =>
          Effect.sync(() => {
            reported.push({
              operation: details?.tags?.operation,
              requestId: details?.extra?.requestId,
            });
          }),
      }),
    );

    const job = makeRecoverMembershipChecks((eff) =>
      Effect.runPromise(
        Effect.gen(function* () {
          yield* TestClock.setTime(NOW);
          return yield* eff;
        }).pipe(Effect.provide(layer)),
      ),
    );

    const summary = await job.run();
    expect(summary).toEqual({ started: 1, expired: 1, failed: 1 });
    expect(started).toEqual(["req-live"]);
    expect(expired).toEqual(["req-old"]);
    expect(reported).toEqual([{ operation: "membershipVerificationStart", requestId: "req-fail" }]);
  });
});
