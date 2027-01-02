import type { WaitlistEvent } from "@acme/waitlist-contracts";
import { Context, type Effect } from "effect";

export type Entry = {
  readonly email: string;
  readonly joinedAt: number;
};

export type Invite = {
  readonly email: string;
  readonly code: string;
  readonly expiresAt: number;
  readonly redeemedAt: number | null;
};

export class WaitlistEntries extends Context.Service<
  WaitlistEntries,
  {
    readonly list: Effect.Effect<Array<Entry>>;
    readonly add: (entry: Entry) => Effect.Effect<void>;
  }
>()("@acme/waitlist/WaitlistEntries") {}

export class WaitlistInvites extends Context.Service<
  WaitlistInvites,
  {
    readonly list: Effect.Effect<Array<Invite>>;
    readonly save: (invite: Invite) => Effect.Effect<void>;
  }
>()("@acme/waitlist/WaitlistInvites") {}

export class WaitlistOutbox extends Context.Service<
  WaitlistOutbox,
  {
    readonly append: (event: WaitlistEvent) => Effect.Effect<void>;
  }
>()("@acme/waitlist/WaitlistOutbox") {}
