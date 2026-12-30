import { Entitlements, usageCrash } from "@acme/entitlements";
import {
  EntitlementsView,
  SpendRequest,
  TokenClaims,
  VerifyRequest,
} from "@acme/entitlements-contracts";
import { Reporter } from "@acme/observability";
import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

const empty = (status: number) => Effect.succeed(HttpServerResponse.empty({ status }));

export const entitlementRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const entitlements = yield* Entitlements;
    const reporter = yield* Reporter;

    yield* router.add(
      "GET",
      "/accounts/:id/entitlements",
      Effect.gen(function* () {
        const { id = "" } = yield* HttpRouter.params;
        return yield* entitlements.read(id).pipe(
          Effect.flatMap(HttpServerResponse.schemaJson(EntitlementsView)),
          Effect.catchTags({
            AccountUnknown: () => empty(404),
            UsageUnread: ({ cause }) =>
              Effect.andThen(reporter.exception(cause, usageCrash(id)), empty(503)),
          }),
        );
      }),
    );

    yield* router.add(
      "POST",
      "/accounts/:id/usage",
      Effect.gen(function* () {
        const { id = "" } = yield* HttpRouter.params;
        const { meter, amount } = yield* HttpServerRequest.schemaBodyJson(SpendRequest);
        return yield* entitlements.spend(id, meter, amount).pipe(
          Effect.flatMap((left) => HttpServerResponse.json(left)),
          Effect.catchTags({
            AccountUnknown: () => empty(404),
            SpendRefused: ({ reason, remaining }) =>
              HttpServerResponse.json({ reason, remaining }, { status: 409 }),
            UsageUnread: ({ cause }) =>
              Effect.andThen(reporter.exception(cause, usageCrash(id)), empty(503)),
          }),
        );
      }).pipe(Effect.catchTag("SchemaError", () => empty(400))),
    );

    yield* router.add(
      "POST",
      "/entitlements/verify",
      Effect.gen(function* () {
        const { token } = yield* HttpServerRequest.schemaBodyJson(VerifyRequest);
        return yield* Option.match(yield* entitlements.verify(token), {
          onNone: () => empty(401),
          onSome: HttpServerResponse.schemaJson(TokenClaims),
        });
      }).pipe(Effect.catchTag("SchemaError", () => empty(400))),
    );
  }),
).pipe(Layer.provide(Entitlements.layer));
