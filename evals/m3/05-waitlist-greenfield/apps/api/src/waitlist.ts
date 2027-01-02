import { clientAddress } from "@acme/http-kit";
import { Reporter } from "@acme/observability";
import {
  Waitlist,
  WaitlistEntriesLive,
  WaitlistInvitesLive,
  WaitlistOutboxLive,
} from "@acme/waitlist";
import { InviteRequest, JoinRequest, RedeemRequest } from "@acme/waitlist-contracts";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

const REFUSAL_STATUS = { unknown: 404, redeemed: 409, expired: 410 } as const;

const badRequest = () => Effect.succeed(HttpServerResponse.empty({ status: 400 }));

const routes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const reporter = yield* Reporter;
    const waitlist = yield* Waitlist;

    yield* router.addGlobalMiddleware((app) =>
      Effect.tapDefect(app, (defect) => reporter.exception(defect, { tags: { app: "api" } })),
    );

    yield* router.add(
      "POST",
      "/waitlist",
      Effect.fn("Api.join")(
        function* (request) {
          const { email } = yield* HttpServerRequest.schemaBodyJson(JoinRequest);
          const { isNew, ...entry } = yield* waitlist.join(email, clientAddress(request));
          return yield* HttpServerResponse.json(entry, { status: isNew ? 201 : 200 });
        },
        Effect.catchTags({
          SchemaError: badRequest,
          JoinRefused: ({ retryAfterSeconds }) =>
            Effect.succeed(
              HttpServerResponse.empty({
                status: 429,
                headers: { "retry-after": `${retryAfterSeconds}` },
              }),
            ),
        }),
      ),
    );

    yield* router.add(
      "POST",
      "/waitlist/invites",
      Effect.gen(function* () {
        const { emails } = yield* HttpServerRequest.schemaBodyJson(InviteRequest);
        return yield* HttpServerResponse.json({ invites: yield* waitlist.invite([...emails]) });
      }).pipe(Effect.catchTag("SchemaError", badRequest)),
    );

    yield* router.add(
      "POST",
      "/waitlist/redemptions",
      Effect.gen(function* () {
        const { code } = yield* HttpServerRequest.schemaBodyJson(RedeemRequest);
        return yield* HttpServerResponse.json(yield* waitlist.redeem(code));
      }).pipe(
        Effect.catchTags({
          SchemaError: badRequest,
          InviteRefused: ({ reason }) =>
            HttpServerResponse.json({ reason }, { status: REFUSAL_STATUS[reason] }),
        }),
      ),
    );
  }),
);

export const waitlistRoutes = routes.pipe(
  Layer.provide(Waitlist.layer),
  Layer.provide([WaitlistEntriesLive, WaitlistInvitesLive, WaitlistOutboxLive]),
);
