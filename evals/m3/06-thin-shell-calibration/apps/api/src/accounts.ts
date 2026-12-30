import { type Account, Accounts } from "@acme/account";
import { AccountView } from "@acme/account-contracts";
import { Reporter } from "@acme/observability";
import { Clock, Effect, Option } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { scrubFields, scrubText } from "./scrub";

const DAY_MS = 86_400_000;
const NOTICE_DAYS = 14;

const viewOf = (account: Account, now: number) => ({
  id: account.id,
  name: account.name,
  status: account.status,
  members: account.members,
  balanceCents: account.balanceCents,
  daysLeft: account.closesAt === null ? null : Math.ceil((account.closesAt - now) / DAY_MS),
});

const respond = HttpServerResponse.schemaJson(AccountView);
const notFound = HttpServerResponse.empty({ status: 404 });
const refuse = (reason: string) => HttpServerResponse.json({ reason }, { status: 409 });

export const accountRoutes = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const accounts = yield* Accounts;
    const reporter = yield* Reporter;

    yield* router.add("GET", "/health", HttpServerResponse.text("ok"));

    yield* router.add(
      "GET",
      "/accounts/:id",
      Effect.gen(function* () {
        const { id = "" } = yield* HttpRouter.params;
        const found = yield* accounts.find(id);
        if (Option.isNone(found)) return notFound;
        return yield* respond(viewOf(found.value, yield* Clock.currentTimeMillis));
      }),
    );

    yield* router.add(
      "POST",
      "/accounts/:id/closure",
      Effect.fn("Api.closeAccount")(function* (request) {
        const { id = "" } = yield* HttpRouter.params;
        const now = yield* Clock.currentTimeMillis;
        const found = yield* accounts.find(id);
        if (Option.isNone(found)) return notFound;
        const account = found.value;
        if (account.status === "suspended") {
          return yield* refuse("suspended");
        } else if (account.status === "active") {
          if (account.balanceCents > 0) {
            return yield* refuse("balance-due");
          } else if (account.members > 0) {
            return yield* refuse("has-members");
          }
          const notice = now + NOTICE_DAYS * DAY_MS;
          const closesAt =
            account.renewsAt !== null && account.renewsAt > notice ? account.renewsAt : notice;
          const closing = { ...account, status: "closing" as const, closesAt };
          const isSaved = yield* accounts.save(closing).pipe(
            Effect.as(true),
            Effect.catchDefect((defect) =>
              Effect.as(
                reporter.exception(
                  new Error(scrubText(defect instanceof Error ? defect.message : String(defect))),
                  {
                    tags: { operation: "closeAccount" },
                    extra: scrubFields({
                      accountId: account.id,
                      ownerEmail: account.ownerEmail,
                      authorization: request.headers["authorization"] ?? "none",
                      referer: request.headers["referer"] ?? "none",
                    }),
                  },
                ),
                false,
              ),
            ),
          );
          if (!isSaved) return HttpServerResponse.empty({ status: 500 });
          return yield* respond(viewOf(closing, now));
        }
        return yield* respond(viewOf(account, now));
      }),
    );
  }),
);
