import { createHmac, timingSafeEqual } from "node:crypto";
import { mergeLimits } from "@acme/entitlements-contracts";
import type * as Sentry from "@sentry/core";
import { Clock, Context, Effect, Layer, Option, Result, Schema } from "effect";
import { uniteFeatures } from "./features";
import { remainingOf } from "./meters";
import { AuditTrail, GrantStore, type Plan, PlanCatalog, UsageLedger } from "./ports";
import { isTokenCurrent, tokenExpiry } from "./token-window";

const PLAN_TTL_MS = 60_000;
const USAGE_ATTEMPTS = 3;
const USAGE_DELAY_MS = 100;

const Token = Schema.fromJsonString(
  Schema.Struct({
    accountId: Schema.String,
    features: Schema.Array(Schema.String),
    expiresAt: Schema.Int,
  }),
);

export class AccountUnknown extends Schema.TaggedError<
  AccountUnknown,
  { readonly brand: unique symbol }
>()("AccountUnknown", { accountId: Schema.String }) {}

export class SpendRefused extends Schema.TaggedError<
  SpendRefused,
  { readonly brand: unique symbol }
>()("SpendRefused", {
  reason: Schema.Literals(["not-included", "over-limit"]),
  remaining: Schema.Int,
}) {}

export function signBody(body: string): string {
  const secret = process.env["ENTITLEMENT_SECRET"] ?? "development";
  return createHmac("sha256", secret).update(body).digest("base64url");
}

export function usageCrash(
  accountId: string,
): Required<Pick<Sentry.ScopeContext, "tags" | "extra">> {
  return { tags: { operation: "readUsage" }, extra: { accountId } };
}

export class Entitlements extends Context.Service<Entitlements>()(
  "@acme/entitlements/Entitlements",
  {
    make: Effect.gen(function* () {
      const catalog = yield* PlanCatalog;
      const grants = yield* GrantStore;
      const ledger = yield* UsageLedger;
      const audit = yield* AuditTrail;
      const plans = new Map<string, { plan: Option.Option<Plan>; readAt: number }>();

      const planOf = Effect.fn("Entitlements.planOf")(function* (id: string) {
        const now = yield* Clock.currentTimeMillis;
        const kept = plans.get(id);
        if (kept !== undefined && now - kept.readAt < PLAN_TTL_MS) {
          return kept.plan;
        }
        const plan = yield* catalog.find(id);
        plans.set(id, { plan, readAt: now });
        return plan;
      });

      const usageOf = Effect.fn("Entitlements.usageOf")(function* (accountId: string) {
        for (let attempt = 1; ; attempt++) {
          const read = yield* Effect.result(ledger.totals(accountId));
          if (Result.isSuccess(read)) {
            return read.success;
          }
          if (!read.failure.retryable || attempt === USAGE_ATTEMPTS) {
            return yield* read.failure;
          }
          yield* Effect.sleep(USAGE_DELAY_MS * attempt);
        }
      });

      const metersOf = Effect.fn("Entitlements.metersOf")(function* (accountId: string) {
        const grant = yield* grants.find(accountId);
        if (Option.isNone(grant)) {
          return yield* new AccountUnknown({ accountId });
        }
        const ids = [grant.value.plan, ...grant.value.addOns];
        const found = (yield* Effect.forEach(ids, planOf)).flatMap(Option.toArray);
        const limits = mergeLimits(found.map((plan) => plan.limits));
        const used = yield* usageOf(accountId);
        const remaining = remainingOf(limits, used);
        return { features: uniteFeatures(found), limits, used, remaining };
      });

      const read = Effect.fn("Entitlements.read")(function* (accountId: string) {
        const { features, limits, used, remaining } = yield* metersOf(accountId);
        const expiresAt = tokenExpiry(yield* Clock.currentTimeMillis);
        const json = yield* Schema.encodeEffect(Token)({ accountId, features, expiresAt }).pipe(
          Effect.orDie,
        );
        const body = Buffer.from(json).toString("base64url");
        const meters = [...limits].map(([meter, limit]) => ({
          meter,
          limit,
          used: used.get(meter) ?? 0,
          remaining: remaining.get(meter) ?? 0,
        }));
        return { accountId, features, meters, token: `${body}.${signBody(body)}` };
      });

      const spend = Effect.fn("Entitlements.spend")(function* (
        accountId: string,
        meter: string,
        amount: number,
      ) {
        const left = (yield* metersOf(accountId)).remaining.get(meter);
        if (left === undefined) {
          return yield* new SpendRefused({ reason: "not-included", remaining: 0 });
        }
        if (amount > left) {
          return yield* new SpendRefused({ reason: "over-limit", remaining: left });
        }
        yield* ledger.record(accountId, meter, amount);
        yield* audit.append({ accountId, meter, amount, at: yield* Clock.currentTimeMillis });
        return { remaining: left - amount };
      });

      const verify = Effect.fn("Entitlements.verify")(function* (token: string) {
        const [body = "", signature = ""] = token.split(".");
        const given = Buffer.from(signature);
        const expected = Buffer.from(signBody(body));
        if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
          return Option.none();
        }
        const json = Buffer.from(body, "base64url").toString();
        const claims = yield* Effect.option(Schema.decodeEffect(Token)(json));
        const now = yield* Clock.currentTimeMillis;
        return claims.pipe(
          Option.filter(({ expiresAt }) => isTokenCurrent(expiresAt, now)),
          Option.map(({ accountId, features }) => ({ accountId, features })),
        );
      });

      return { read, spend, verify };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make);
}
