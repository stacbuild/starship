import { Array, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { type Account, Accounts } from "../accounts";

export const AccountsLive = Layer.effect(
  Accounts,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, owner_email TEXT NOT NULL, status TEXT NOT NULL, members INTEGER NOT NULL, balance_cents INTEGER NOT NULL, renews_at INTEGER, closes_at INTEGER)`;
    return {
      find: (id) =>
        sql<Account>`SELECT id, name, owner_email AS "ownerEmail", status, members, balance_cents AS "balanceCents", renews_at AS "renewsAt", closes_at AS "closesAt" FROM accounts WHERE id = ${id}`.pipe(
          Effect.map(Array.head),
          Effect.orDie,
        ),
      save: ({ id, status, closesAt }) =>
        sql`UPDATE accounts SET status = ${status}, closes_at = ${closesAt} WHERE id = ${id}`.pipe(
          Effect.asVoid,
          Effect.orDie,
        ),
    };
  }),
);
