import { describe, expect, test } from "bun:test";
import { Effect, Layer } from "effect";
import {
  MembershipEvents,
  sendVerificationCheckNow,
  sendVerificationStart,
} from "@acme/membership";
import { workerMembershipFunctions } from "./verification";

describe("membership verification events contract (LOCKED)", () => {
  test("worker registers both event triggers with exact event names", () => {
    expect(
      workerMembershipFunctions.map((fn) => ({
        id: fn.id,
        events: fn.triggers.map((t) => t.event),
      })),
    ).toEqual([
      {
        id: "membership-request-verification",
        events: ["membership-request/verification.started"],
      },
      {
        id: "membership-request-verification-check",
        events: ["membership-request/verification.check-requested"],
      },
    ]);
  });

  test("domain sends start and check-now events with exact wire names, payload, and dedupe id", async () => {
    const sent: Array<{ name: string; data: unknown; id?: string }> = [];
    const layer = Layer.succeed(MembershipEvents, {
      send: (ev) =>
        Effect.sync(() => {
          sent.push({ name: ev.name, data: ev.data, ...(ev.id ? { id: ev.id } : {}) });
        }),
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* sendVerificationStart({ requestId: "req-1", code: "ACME-4F7K2" });
        yield* sendVerificationCheckNow("req-1");
      }).pipe(Effect.provide(layer)),
    );

    expect(sent).toEqual([
      {
        name: "membership-request/verification.started",
        data: { requestId: "req-1", code: "ACME-4F7K2" },
        id: "membership-verification:req-1:ACME-4F7K2",
      },
      {
        name: "membership-request/verification.check-requested",
        data: { requestId: "req-1" },
      },
    ]);
  });
});
