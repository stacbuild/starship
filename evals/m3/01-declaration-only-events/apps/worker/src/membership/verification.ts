import {
  membershipVerificationCheckRequestedEvent,
  membershipVerificationStartedEvent,
} from "@acme/membership-contracts/events";

export type QueueTrigger = { readonly event: string };

export type RegisteredWorkerFn = {
  readonly id: string;
  readonly triggers: ReadonlyArray<QueueTrigger>;
};

export const workerMembershipFunctions: ReadonlyArray<RegisteredWorkerFn> = [
  { id: "membership-request-verification", triggers: [membershipVerificationStartedEvent] },
  {
    id: "membership-request-verification-check",
    triggers: [membershipVerificationCheckRequestedEvent],
  },
];
