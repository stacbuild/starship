import { Array, Effect, Layer, Option } from "effect";
import { SqlClient } from "effect/sql";
import { GrantStore } from "../ports";

export const GrantStoreLive = Layer.effect(
  GrantStore,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS grants (account_id TEXT NOT NULL, plan TEXT NOT NULL, is_add_on INTEGER NOT NULL)`;
    return {
      find: (accountId) =>
        sql<{
          readonly plan: string;
        }>`SELECT plan FROM grants WHERE account_id = ${accountId} ORDER BY is_add_on, plan`.pipe(
          Effect.map((rows) =>
            Option.map(Array.head(rows), ({ plan }) => ({
              accountId,
              plan,
              addOns: rows.slice(1).map((row) => row.plan),
            })),
          ),
          Effect.orDie,
        ),
    };
  }),
);
