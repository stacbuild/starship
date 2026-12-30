import { Effect, Layer, Option } from "effect";
import { SqlClient } from "effect/sql";
import { PlanCatalog } from "../ports";

export const PlanCatalogLive = Layer.effect(
  PlanCatalog,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`CREATE TABLE IF NOT EXISTS plan_features (plan TEXT NOT NULL, feature TEXT NOT NULL)`;
    yield* sql`CREATE TABLE IF NOT EXISTS plan_limits (plan TEXT NOT NULL, meter TEXT NOT NULL, amount INTEGER NOT NULL)`;
    return {
      find: Effect.fnUntraced(function* (id) {
        const features = yield* sql<{
          readonly feature: string;
        }>`SELECT feature FROM plan_features WHERE plan = ${id}`;
        const limits = yield* sql<{
          readonly meter: string;
          readonly amount: number;
        }>`SELECT meter, amount FROM plan_limits WHERE plan = ${id} ORDER BY rowid`;
        return Option.liftPredicate(
          {
            id,
            features: features.map(({ feature }) => feature),
            limits: new Map(limits.map(({ meter, amount }) => [meter, amount])),
          },
          (plan) => plan.features.length + plan.limits.size > 0,
        );
      }, Effect.orDie),
    };
  }),
);
