import { Schema } from "effect";

export const JoinRequest = Schema.Struct({ email: Schema.String });

export const InviteRequest = Schema.Struct({ emails: Schema.Array(Schema.String) });

export const RedeemRequest = Schema.Struct({ code: Schema.String });

export const InviteSent = Schema.TaggedStruct("waitlist/invite.sent", {
  email: Schema.String,
  code: Schema.String,
  expiresAt: Schema.String,
});

export const InviteRedeemed = Schema.TaggedStruct("waitlist/invite.redeemed", {
  email: Schema.String,
  code: Schema.String,
});

export const WaitlistEvent = Schema.Union([InviteSent, InviteRedeemed]);

export type WaitlistEvent = typeof WaitlistEvent.Type;
