import { Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { UsageLedger, UsageUnread } from "../ports";

export const UsageLedgerLive = Layer.effect(
  UsageLedger,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS usage_records (account_id TEXT NOT NULL, meter TEXT NOT NULL, amount INTEGER NOT NULL)`;
    return {
      totals: (accountId) =>
        sql<{
          readonly meter: string;
          readonly total: number;
        }>`SELECT meter, SUM(amount) AS total FROM usage_records WHERE account_id = ${accountId} GROUP BY meter`.pipe(
          Effect.map((rows) => new Map(rows.map(({ meter, total }) => [meter, total]))),
          Effect.mapError((cause) => new UsageUnread({ retryable: true, cause })),
        ),
      record: (accountId, meter, amount) =>
        sql`INSERT INTO usage_records (account_id, meter, amount) VALUES (${accountId}, ${meter}, ${amount})`.pipe(
          Effect.asVoid,
          Effect.orDie,
        ),
    };
  }),
);
