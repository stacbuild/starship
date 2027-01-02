import { WaitlistEvent } from "@acme/waitlist-contracts";
import { Effect, Layer, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { WaitlistOutbox } from "../ports";

const encodeEvent = Schema.encodeEffect(Schema.fromJsonString(WaitlistEvent));

export const WaitlistOutboxLive = Layer.effect(
  WaitlistOutbox,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS waitlist_outbox (id INTEGER PRIMARY KEY, body TEXT NOT NULL)`;
    return {
      append: (event) =>
        Effect.flatMap(
          encodeEvent(event),
          (body) => sql`INSERT INTO waitlist_outbox (body) VALUES (${body})`,
        ).pipe(Effect.asVoid, Effect.orDie),
    };
  }),
);
