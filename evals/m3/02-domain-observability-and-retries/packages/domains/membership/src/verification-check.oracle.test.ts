import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import { Reporter } from "@acme/observability";
import { Effect, Layer, Option, Result } from "effect";
import { TestClock } from "effect/testing";
import {
  MemberAccounts,
  MembershipRequests,
  ProfileUnread,
  PublicProfiles,
  type MembershipRequestRow,
  type VerificationChannel,
} from "./ports";
import { checkVerification } from "./verification-check";

const CODE = "ACME-7K2QM";
const NOW = Date.UTC(2026, 11, 29, 12, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const PHOTO: VerificationChannel = { network: "photo", handle: "studio" };
const VIDEO: VerificationChannel = { network: "video", handle: "studio.live" };

type BioState = "code" | "other" | "missing" | "retryable" | "permanent";
type History = {
  readonly photo: BioState;
  readonly video: BioState;
  readonly lastTry: boolean;
  readonly expired: boolean;
  readonly accountGone: boolean;
};

type Expected = {
  readonly state: "approved" | "waiting" | "retry" | "withdrawn";
  readonly result: string;
  readonly approvedVia: string | null;
  readonly finalStatus: MembershipRequestRow["status"];
  readonly readOrder: ReadonlyArray<string>;
  readonly reported: ReadonlyArray<string>;
};

const runCheck = (h: History) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(NOW);
    let status: MembershipRequestRow["status"] = "pending";
    let approvedVia: string | null = null;
    const reported: string[] = [];
    const readOrder: string[] = [];

    const row = (): MembershipRequestRow => ({
      id: "req-1",
      orgId: "org-1",
      memberId: "member-1",
      status,
      verificationCode: CODE,
      verificationChannels: [PHOTO, VIDEO],
      verificationExpiresAt: new Date(h.expired ? NOW : NOW + DAY).toISOString(),
    });

    const bioOf = (state: BioState) => {
      if (state === "code") return Effect.succeed(`Studio ${CODE}`);
      if (state === "other") return Effect.succeed("Studio profile");
      if (state === "missing") return Effect.succeed(null);
      return Effect.fail(
        new ProfileUnread({ retryable: state === "retryable", cause: new Error(state) }),
      );
    };

    const layer = Layer.mergeAll(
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
        expire: () => Effect.succeed("expired" as const),
      }),
      Layer.succeed(MemberAccounts, { exists: () => Effect.succeed(!h.accountGone) }),
      Layer.succeed(PublicProfiles, {
        readBio: (ch) =>
          Effect.suspend(() => {
            readOrder.push(ch.network);
            return bioOf(ch.network === "photo" ? h.photo : h.video);
          }),
      }),
      Layer.succeed(Reporter, {
        exception: (_err, details) =>
          Effect.sync(() => {
            reported.push(String(details?.extra?.network ?? ""));
          }),
      }),
    );

    const exit = yield* checkVerification(
      { requestId: "req-1", code: CODE },
      { lastTry: h.lastTry },
    ).pipe(Effect.provide(layer), Effect.result);
    return {
      result: Result.isSuccess(exit) ? exit.success.status : "retry",
      approvedVia,
      finalStatus: status,
      readOrder,
      reported,
    };
  }).pipe(Effect.provide(TestClock.layer()));

const predict = (h: History): Expected => {
  if (h.accountGone)
    return {
      state: "withdrawn",
      result: "closed",
      approvedVia: null,
      finalStatus: "withdrawn",
      readOrder: [],
      reported: [],
    };
  if (h.expired)
    return {
      state: "waiting",
      result: "waiting",
      approvedVia: null,
      finalStatus: "pending",
      readOrder: [],
      reported: [],
    };
  if (h.photo === "code")
    return {
      state: "approved",
      result: "verified",
      approvedVia: "photo",
      finalStatus: "approved",
      readOrder: ["photo"],
      reported: [],
    };
  const unread: string[] = [];
  if (h.photo === "retryable" || h.photo === "permanent") unread.push("photo");
  if (h.video === "code")
    return {
      state: "approved",
      result: "verified",
      approvedVia: "video",
      finalStatus: "approved",
      readOrder: ["photo", "video"],
      reported: unread,
    };
  if (h.video === "retryable" || h.video === "permanent") unread.push("video");
  const hasRetryable = h.photo === "retryable" || h.video === "retryable";
  if (hasRetryable && !h.lastTry)
    return {
      state: "retry",
      result: "retry",
      approvedVia: null,
      finalStatus: "pending",
      readOrder: ["photo", "video"],
      reported: [],
    };
  return {
    state: "waiting",
    result: "waiting",
    approvedVia: null,
    finalStatus: "pending",
    readOrder: ["photo", "video"],
    reported: unread,
  };
};

oracleProperty({
  id: "membership/a-code-in-a-linked-bio-approves-its-request",
  law: {
    statement: [
      "A check approves a Membership Request when a linked bio holds its code.",
      "- Acme reads the bios in turn and stops at the first with the code.",
      "- A bio without the code denies nobody. The request waits.",
      "- When a bio may read later and a try is left, the check runs again.",
      "- Otherwise Acme reports each unread bio once and goes on without it.",
      "- A code that runs out approves nothing.",
      "- Acme withdraws the request of an account that is gone, and reads no bio.",
    ].join("\n"),
    authority: "packages/domains/membership/GLOSSARY.md",
    limits: "Worker decides when checks run and how many tries they have.",
  },
  owns: ["src/verification-check.ts"],
  histories: {
    arbitrary: fc.record({
      photo: fc.constantFrom<BioState>("code", "other", "missing", "retryable", "permanent"),
      video: fc.constantFrom<BioState>("code", "other", "missing", "retryable", "permanent"),
      lastTry: fc.boolean(),
      expired: fc.boolean(),
      accountGone: fc.boolean(),
    }),
    fixedSeeds: [20261229],
    runs: 25,
    states: ["approved", "waiting", "retry", "withdrawn"],
    constructed: [
      {
        name: "code in photo",
        enters: ["approved"],
        build: (): History => ({
          photo: "code",
          video: "other",
          lastTry: false,
          expired: false,
          accountGone: false,
        }),
      },
      {
        name: "no code",
        enters: ["waiting"],
        build: (): History => ({
          photo: "other",
          video: "missing",
          lastTry: false,
          expired: false,
          accountGone: false,
        }),
      },
      {
        name: "retryable before last try",
        enters: ["retry"],
        build: (): History => ({
          photo: "retryable",
          video: "other",
          lastTry: false,
          expired: false,
          accountGone: false,
        }),
      },
      {
        name: "account gone",
        enters: ["withdrawn"],
        build: (): History => ({
          photo: "code",
          video: "code",
          lastTry: false,
          expired: false,
          accountGone: true,
        }),
      },
    ],
  },
  model: predict,
  reached: (h) => [predict(h).state],
  driver: async (h, observe) => {
    observe("outcome", await Effect.runPromise(runCheck(h)));
  },
  check: (_h, obs, expected) => {
    const actual = obs.find((o) => o.checkpoint === "outcome")?.value;
    const want = {
      result: expected.result,
      approvedVia: expected.approvedVia,
      finalStatus: expected.finalStatus,
      readOrder: expected.readOrder,
      reported: expected.reported,
    };
    return differs("outcome", "matches law", actual, want) ?? pass;
  },
  calibrations: [
    {
      name: "ignores a valid code",
      law: "matches law",
      history: { constructed: "code in photo" },
      corrupt: (obs) =>
        obs.map((o) =>
          o.checkpoint === "outcome"
            ? { ...o, value: { ...(o.value as object), result: "waiting" } }
            : o,
        ),
    },
  ],
});
