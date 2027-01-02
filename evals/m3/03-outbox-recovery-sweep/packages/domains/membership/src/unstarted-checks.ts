import { Clock, Context, Effect } from "effect";
import { type OutboxFailure, sweep } from "./recovery";

export type UnstartedCheck = {
  readonly id: string;
  readonly code: string;
  readonly expiresAt: string | null;
};

export class VerificationOutbox extends Context.Service<
  VerificationOutbox,
  {
    readonly unstarted: (
      limit: number,
    ) => Effect.Effect<ReadonlyArray<UnstartedCheck>, OutboxFailure>;
    readonly dispatchStart: (id: string, code: string) => Effect.Effect<void, OutboxFailure>;
    readonly expireNow: (id: string, code: string) => Effect.Effect<void, OutboxFailure>;
  }
>()("@acme/membership/VerificationOutbox") {}

export const recoverChecks = Effect.fn("VerificationCheck.recover")(function* () {
  const now = yield* Clock.currentTimeMillis;
  const outbox = yield* VerificationOutbox;
  const items = yield* outbox.unstarted(100);
  const recover = Effect.fnUntraced(function* (item: UnstartedCheck) {
    const isRunning = item.expiresAt !== null && Date.parse(item.expiresAt) > now;
    yield* isRunning
      ? outbox.dispatchStart(item.id, item.code)
      : outbox.expireNow(item.id, item.code);
    return isRunning;
  });
  const { finished, failed } = yield* sweep("membershipVerificationStart", items, recover);
  const started = finished.filter((isRunning) => isRunning).length;
  return { started, expired: finished.length - started, failed };
});
