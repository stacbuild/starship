import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { type Invite, WaitlistInvites } from "../ports";

export const WaitlistInvitesLive = Layer.effect(
  WaitlistInvites,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS waitlist_invites (code TEXT PRIMARY KEY, email TEXT NOT NULL, expires_at INTEGER NOT NULL, redeemed_at INTEGER)`;
    return {
      list: sql<Invite>`SELECT code, email, expires_at AS "expiresAt", redeemed_at AS "redeemedAt" FROM waitlist_invites ORDER BY rowid`.pipe(
        Effect.map((rows) => [...rows]),
        Effect.orDie,
      ),
      save: ({ code, email, expiresAt, redeemedAt }) =>
        sql`INSERT INTO waitlist_invites (code, email, expires_at, redeemed_at) VALUES (${code}, ${email}, ${expiresAt}, ${redeemedAt}) ON CONFLICT (code) DO UPDATE SET redeemed_at = excluded.redeemed_at`.pipe(
          Effect.asVoid,
          Effect.orDie,
        ),
    };
  }),
);
