import {
  membershipVerificationCheckRequestedEvent,
  membershipVerificationStartedEvent,
} from "@acme/membership-contracts/events";
import { Effect } from "effect";
import { MembershipEvents } from "./membership-events";

export const sendVerificationStart = Effect.fn("Membership.sendVerificationStart")(
  function* (target: { readonly requestId: string; readonly code: string }) {
    const events = yield* MembershipEvents;
    const id = `membership-verification:${target.requestId}:${target.code}`;
    yield* events.send(membershipVerificationStartedEvent.create({ ...target }, { id }));
  },
);

export const sendVerificationCheckNow = Effect.fn("Membership.sendVerificationCheckNow")(function* (
  requestId: string,
) {
  const events = yield* MembershipEvents;
  yield* events.send(membershipVerificationCheckRequestedEvent.create({ requestId }));
});
