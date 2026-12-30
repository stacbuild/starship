import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { type Entry, WaitlistEntries } from "../ports";

export const WaitlistEntriesLive = Layer.effect(
  WaitlistEntries,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS waitlist_entries (email TEXT PRIMARY KEY, joined_at INTEGER NOT NULL)`;
    return {
      list: sql<Entry>`SELECT email, joined_at AS "joinedAt" FROM waitlist_entries ORDER BY joined_at, rowid`.pipe(
        Effect.map((rows) => [...rows]),
        Effect.orDie,
      ),
      add: ({ email, joinedAt }) =>
        sql`INSERT INTO waitlist_entries (email, joined_at) VALUES (${email}, ${joinedAt}) ON CONFLICT DO NOTHING`.pipe(
          Effect.asVoid,
          Effect.orDie,
        ),
    };
  }),
);
