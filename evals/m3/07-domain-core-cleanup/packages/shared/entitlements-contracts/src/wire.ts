import { Schema } from "effect";

const MeterView = Schema.Struct({
  meter: Schema.String,
  limit: Schema.Int,
  used: Schema.Int,
  remaining: Schema.Int,
});

export const EntitlementsView = Schema.Struct({
  accountId: Schema.String,
  features: Schema.Array(Schema.String),
  meters: Schema.Array(MeterView),
  token: Schema.String,
});

export type EntitlementsView = typeof EntitlementsView.Type;

export const SpendRequest = Schema.Struct({ meter: Schema.String, amount: Schema.Int });

export const VerifyRequest = Schema.Struct({ token: Schema.String });

export const TokenClaims = Schema.Struct({
  accountId: Schema.String,
  features: Schema.Array(Schema.String),
});
