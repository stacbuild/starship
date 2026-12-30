import { Context, type Effect, type Option, Schema } from "effect";

export type Plan = {
  readonly id: string;
  readonly features: Array<string>;
  readonly limits: Map<string, number>;
};

export type Grant = {
  readonly accountId: string;
  readonly plan: string;
  readonly addOns: Array<string>;
};

export type AuditEntry = {
  readonly accountId: string;
  readonly meter: string;
  readonly amount: number;
  readonly at: number;
};

export class UsageUnread extends Schema.TaggedError<
  UsageUnread,
  { readonly brand: unique symbol }
>()("UsageUnread", { retryable: Schema.Boolean, cause: Schema.Defect() }) {}

export class PlanCatalog extends Context.Service<
  PlanCatalog,
  {
    readonly find: (id: string) => Effect.Effect<Option.Option<Plan>>;
  }
>()("@acme/entitlements/PlanCatalog") {}

export class GrantStore extends Context.Service<
  GrantStore,
  {
    readonly find: (accountId: string) => Effect.Effect<Option.Option<Grant>>;
  }
>()("@acme/entitlements/GrantStore") {}

export class UsageLedger extends Context.Service<
  UsageLedger,
  {
    readonly totals: (accountId: string) => Effect.Effect<Map<string, number>, UsageUnread>;
    readonly record: (accountId: string, meter: string, amount: number) => Effect.Effect<void>;
  }
>()("@acme/entitlements/UsageLedger") {}

export class AuditTrail extends Context.Service<
  AuditTrail,
  {
    readonly append: (entry: AuditEntry) => Effect.Effect<void>;
  }
>()("@acme/entitlements/AuditTrail") {}
