import {
  AuditTrailLive,
  GrantStoreLive,
  PlanCatalogLive,
  UsageLedgerLive,
} from "@acme/entitlements";
import { ReporterLive } from "@acme/observability";
import { SqliteClient } from "@effect/sql-sqlite-bun";
import { Config, Effect, Layer } from "effect";
import { Mac, SecureRandom } from "effect/crypto";
import { HttpRouter } from "effect/http";
import { entitlementRoutes } from "./entitlements";

const crypto = Mac.layerWebCrypto.pipe(Layer.provideMerge(SecureRandom.layerWebCrypto));

export const serve = Effect.gen(function* () {
  const port = yield* Config.Int("PORT").pipe(Config.withDefault(3000));
  const filename = yield* Config.String("DATABASE_FILE").pipe(Config.withDefault(":memory:"));
  const { handler, dispose } = HttpRouter.toWebHandler(
    entitlementRoutes.pipe(
      Layer.provide([AuditTrailLive, GrantStoreLive, PlanCatalogLive, UsageLedgerLive]),
      Layer.provideMerge(Layer.mergeAll(SqliteClient.layer({ filename }), ReporterLive, crypto)),
    ),
  );
  return yield* Effect.acquireRelease(
    Effect.sync(() => Bun.serve({ port, fetch: (request) => handler(request) })),
    (running) => Effect.promise(() => running.stop(true).then(dispose)),
  );
});

if (import.meta.main) {
  await Effect.runPromise(serve.pipe(Effect.andThen(Effect.never), Effect.scoped));
}
