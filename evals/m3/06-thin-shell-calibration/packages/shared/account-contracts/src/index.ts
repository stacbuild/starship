import { Schema } from "effect";

export const AccountView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: Schema.Literals(["active", "closing", "suspended"]),
  members: Schema.Int,
  balanceCents: Schema.Int,
  daysLeft: Schema.NullOr(Schema.Int),
});

export type AccountView = typeof AccountView.Type;
