import type {
  membershipVerificationCheckRequestedEvent,
  membershipVerificationStartedEvent,
} from "@acme/membership-contracts/events";
import { Context, type Effect, Schema } from "effect";

export type MembershipEvent =
  | ReturnType<typeof membershipVerificationStartedEvent.create>
  | ReturnType<typeof membershipVerificationCheckRequestedEvent.create>;

export class EventNotSent extends Schema.TaggedError<
  EventNotSent,
  { readonly brand: unique symbol }
>()("EventNotSent", { cause: Schema.Defect() }) {}

export class MembershipEvents extends Context.Service<
  MembershipEvents,
  { readonly send: (event: MembershipEvent) => Effect.Effect<void, EventNotSent> }
>()("@acme/membership/MembershipEvents") {}
