import { event } from "@acme/event-contracts";

export const membershipVerificationStartedEvent = event<{ requestId: string; code: string }>()(
  "membership-request/verification.started",
);

export const membershipVerificationCheckRequestedEvent = event<{ requestId: string }>()(
  "membership-request/verification.check-requested",
);
