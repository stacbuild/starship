import { InviteRedeemed, InviteSent } from "@acme/waitlist-contracts";
import { Clock, Config, Context, DateTime, Effect, Layer, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { normalizeEmail } from "./email";
import { expiryAfter, isExpired } from "./invite-window";
import { WaitlistEntries, WaitlistInvites, WaitlistOutbox } from "./ports";
import { hasSeat } from "./seats";

const JOINS_PER_WINDOW = 5;
const WINDOW_MS = 60_000;

export class JoinRefused extends Schema.TaggedError<
  JoinRefused,
  { readonly brand: unique symbol }
>()("JoinRefused", { retryAfterSeconds: Schema.Int }) {}

export class InviteRefused extends Schema.TaggedError<
  InviteRefused,
  { readonly brand: unique symbol }
>()("InviteRefused", { reason: Schema.Literals(["unknown", "expired", "redeemed"]) }) {}

export type InviteOutcome = {
  readonly email: string;
  readonly status: "invited" | "already-invited" | "redeemed" | "full" | "not-on-waitlist";
  readonly code: string | null;
};

export class Waitlist extends Context.Service<Waitlist>()("@acme/waitlist/Waitlist", {
  make: Effect.gen(function* () {
    const entries = yield* WaitlistEntries;
    const invites = yield* WaitlistInvites;
    const outbox = yield* WaitlistOutbox;
    const random = yield* SecureRandom.SecureRandom;
    const seats = yield* Config.Int("WAITLIST_SEATS");
    const inviteDays = Number(process.env["WAITLIST_INVITE_DAYS"] ?? "7");
    const joins = new Map<string, Array<number>>();

    const join = Effect.fn("Waitlist.join")(function* (address: string, client: string) {
      const now = yield* Clock.currentTimeMillis;
      const recent = (joins.get(client) ?? []).filter((at) => at > now - WINDOW_MS);
      const oldest = recent[0];
      if (oldest !== undefined && recent.length >= JOINS_PER_WINDOW) {
        return yield* new JoinRefused({
          retryAfterSeconds: Math.ceil((oldest + WINDOW_MS - now) / 1000),
        });
      }
      recent.push(now);
      joins.set(client, recent);

      const email = normalizeEmail(address);
      const waiting = yield* entries.list;
      const place = waiting.findIndex((entry) => entry.email === email);
      if (place !== -1) {
        return { email, position: place + 1, isNew: false };
      }
      yield* entries.add({ email, joinedAt: now });
      return { email, position: waiting.length + 1, isNew: true };
    });

    const inviteOne = Effect.fn("Waitlist.inviteOne")(function* (address: string) {
      const now = yield* Clock.currentTimeMillis;
      const email = normalizeEmail(address);
      const waiting = yield* entries.list;
      if (!waiting.some((entry) => entry.email === email)) {
        return { email, status: "not-on-waitlist", code: null } as const;
      }
      const sent = yield* invites.list;
      const current = sent.find((invite) => invite.email === email && !isExpired(invite, now));
      if (current !== undefined) {
        return {
          email,
          status: current.redeemedAt === null ? "already-invited" : "redeemed",
          code: current.code,
        } as const;
      }
      if (!hasSeat(sent, seats, now)) {
        return { email, status: "full", code: null } as const;
      }
      const code = yield* random.uuidV4();
      const expiresAt = expiryAfter(now, inviteDays);
      yield* invites.save({ email, code, expiresAt, redeemedAt: null });
      yield* outbox.append(
        InviteSent.make({
          email,
          code,
          expiresAt: DateTime.formatIso(DateTime.makeUnsafe(expiresAt)),
        }),
      );
      return { email, status: "invited", code } as const;
    });

    const invite = Effect.fn("Waitlist.invite")(function* (emails: Array<string>) {
      const outcomes: Array<InviteOutcome> = [];
      for (const email of emails) {
        outcomes.push(yield* inviteOne(email));
      }
      return outcomes;
    });

    const redeem = Effect.fn("Waitlist.redeem")(function* (code: string) {
      const now = yield* Clock.currentTimeMillis;
      const sent = yield* invites.list;
      const found = sent.find((candidate) => candidate.code === code);
      if (found === undefined) {
        return yield* new InviteRefused({ reason: "unknown" });
      }
      if (found.redeemedAt !== null) {
        return yield* new InviteRefused({ reason: "redeemed" });
      }
      if (isExpired(found, now)) {
        return yield* new InviteRefused({ reason: "expired" });
      }
      yield* invites.save({ ...found, redeemedAt: now });
      yield* outbox.append(InviteRedeemed.make({ email: found.email, code }));
      return { email: found.email };
    });

    return { join, invite, redeem };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
