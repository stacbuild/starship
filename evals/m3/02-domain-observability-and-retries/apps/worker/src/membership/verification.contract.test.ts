import { describe, expect, test } from "bun:test";
import {
  MemberAccounts,
  MembershipRequests,
  ProfileUnread,
  PublicProfiles,
  type MembershipRequestRow,
} from "@acme/membership";
import { Reporter } from "@acme/observability";
import { Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { makeMembershipVerification } from "./verification";

const CODE = "ACME-7K2QM";
const NOW = Date.UTC(2026, 11, 29, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

function harness(opts: {
  photoBio: string | null | { retryable: boolean; msg: string };
  videoBio: string | null | { retryable: boolean; msg: string };
  expired?: boolean;
  accountGone?: boolean;
  attempt?: number;
}) {
  let status: MembershipRequestRow["status"] = "pending";
  let approvedVia: string | null = null;
  const reported: Array<{ network?: string; operation?: string }> = [];
  const sleeps: number[] = [];

  const row = (): MembershipRequestRow => ({
    id: "req-1",
    orgId: "org-1",
    memberId: "member-1",
    status,
    verificationCode: CODE,
    verificationChannels: [
      { network: "photo", handle: "studio" },
      { network: "video", handle: "studio.live" },
    ],
    verificationExpiresAt: new Date(opts.expired ? NOW : NOW + DAY).toISOString(),
  });

  const bioOf = (b: typeof opts.photoBio) => {
    if (b === null || typeof b === "string") return Effect.succeed(b);
    return Effect.fail(new ProfileUnread({ retryable: b.retryable, cause: new Error(b.msg) }));
  };

  const layer = Layer.mergeAll(
    TestClock.layer(),
    Layer.succeed(MembershipRequests, {
      find: () => Effect.succeed(Option.some(row())),
      revoke: () =>
        Effect.sync(() => {
          status = "withdrawn";
        }),
      approve: (_id, by) =>
        Effect.sync(() => {
          if (status !== "pending") return false;
          status = "approved";
          approvedVia = by.verifiedVia;
          return true;
        }),
      expire: () =>
        Effect.sync(() => {
          status = "expired";
          return "expired" as const;
        }),
    }),
    Layer.succeed(MemberAccounts, { exists: () => Effect.succeed(!opts.accountGone) }),
    Layer.succeed(PublicProfiles, {
      readBio: (ch) => bioOf(ch.network === "photo" ? opts.photoBio : opts.videoBio),
    }),
    Layer.succeed(Reporter, {
      exception: (_err, details) =>
        Effect.sync(() => {
          reported.push({
            network: String(details?.extra?.network ?? ""),
            operation: details?.tags?.operation,
          });
        }),
    }),
  );

  const runMembership = <A, E>(
    eff: Effect.Effect<A, E, MembershipRequests | MemberAccounts | PublicProfiles | Reporter>,
  ) =>
    Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(NOW);
        return yield* eff;
      }).pipe(Effect.provide(layer)),
    );

  const fn = makeMembershipVerification(runMembership);
  return {
    state: () => ({ status, approvedVia, reported, sleeps }),
    runOneCycle: async () => {
      let slept = false;
      const step = {
        run: async <A>(_id: string, f: () => Promise<A>) => f(),
        sleep: async (_id: string, ms: number) => {
          sleeps.push(ms);
          slept = true;
          throw new Error("__STOP_AFTER_SLEEP__");
        },
      };
      try {
        const res = await fn.handler({
          event: { data: { requestId: "req-1", code: CODE } },
          step,
          attempt: opts.attempt ?? 0,
        });
        return { kind: "returned" as const, res };
      } catch (err) {
        if (slept && err instanceof Error && err.message === "__STOP_AFTER_SLEEP__") {
          return { kind: "slept" as const };
        }
        return { kind: "threw" as const, err };
      }
    },
  };
}

describe("worker membership verification end-to-end contract (LOCKED)", () => {
  test("approves when video bio holds the code", async () => {
    const h = harness({ photoBio: "no code", videoBio: `hi ${CODE}` });
    const out = await h.runOneCycle();
    expect(out.kind).toBe("returned");
    expect(h.state().status).toBe("approved");
    expect(h.state().approvedVia).toBe("video");
    expect(h.state().reported).toEqual([]);
  });

  test("retries without reporting on retryable failure before final attempt", async () => {
    const h = harness({
      photoBio: { retryable: true, msg: "429" },
      videoBio: "no code",
      attempt: 1,
    });
    const out = await h.runOneCycle();
    expect(out.kind).toBe("threw");
    expect(h.state().status).toBe("pending");
    expect(h.state().reported).toEqual([]);
  });

  test("reports once and sleeps on final retry attempt", async () => {
    const h = harness({
      photoBio: { retryable: true, msg: "429" },
      videoBio: "no code",
      attempt: 3,
    });
    const out = await h.runOneCycle();
    expect(out.kind).toBe("slept");
    expect(h.state().status).toBe("pending");
    expect(h.state().reported.length).toBe(1);
    expect(h.state().reported[0]?.network).toBe("photo");
    expect(h.state().sleeps).toEqual([60_000]);
  });

  test("reports permanent failure once and keeps waiting", async () => {
    const h = harness({
      photoBio: { retryable: false, msg: "403" },
      videoBio: "no code",
      attempt: 0,
    });
    const out = await h.runOneCycle();
    expect(out.kind).toBe("slept");
    expect(h.state().status).toBe("pending");
    expect(h.state().reported.length).toBe(1);
  });

  test("expires when code is past expiresAt", async () => {
    const h = harness({ photoBio: CODE, videoBio: CODE, expired: true });
    const out = await h.runOneCycle();
    expect(out.kind).toBe("returned");
    expect(h.state().status).toBe("expired");
  });

  test("withdraws when member account is deleted", async () => {
    const h = harness({ photoBio: CODE, videoBio: CODE, accountGone: true });
    const out = await h.runOneCycle();
    expect(out.kind).toBe("returned");
    expect(h.state().status).toBe("withdrawn");
  });
});
