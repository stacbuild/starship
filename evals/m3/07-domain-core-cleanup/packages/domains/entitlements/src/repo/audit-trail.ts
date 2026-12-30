import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { AuditTrail } from "../ports";

export const AuditTrailLive = Layer.effect(
  AuditTrail,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS audit_entries (account_id TEXT NOT NULL, meter TEXT NOT NULL, amount INTEGER NOT NULL, at INTEGER NOT NULL)`;
    return {
      append: ({ accountId, meter, amount, at }) =>
        sql`INSERT INTO audit_entries (account_id, meter, amount, at) VALUES (${accountId}, ${meter}, ${amount}, ${at})`.pipe(
          Effect.asVoid,
          Effect.orDie,
        ),
    };
  }),
);
