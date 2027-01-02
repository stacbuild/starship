import { Reporter } from "@acme/observability";
import { Clock, DateTime, Effect, Option, Result } from "effect";
import {
  MemberAccounts,
  MembershipRequests,
  type ProfileUnread,
  PublicProfiles,
  type VerificationChannel,
} from "./ports";

export type VerificationTarget = {
  readonly requestId: string;
  readonly code: string;
};

type Unread = { readonly channel: VerificationChannel; readonly failure: ProfileUnread };
const CLOSED = { status: "closed" } as const;

const bioHasCode = (bio: string, code: string): boolean =>
  bio.toLowerCase().includes(code.toLowerCase());

const waitingWith = Effect.fn("VerificationCheck.waitingWith")(function* ({
  requestId,
  code,
}: VerificationTarget) {
  const request = Option.getOrNull(yield* (yield* MembershipRequests).find(requestId));
  return request?.status === "pending" && request.verificationCode === code ? request : null;
});

const endedWithAccount = Effect.fn("VerificationCheck.endedWithAccount")(function* (
  id: string,
  memberId: string | null,
) {
  const isGone = !memberId || !(yield* (yield* MemberAccounts).exists(memberId));
  if (isGone) yield* (yield* MembershipRequests).revoke(id);
  return isGone;
});

const settleUnread = Effect.fn("VerificationCheck.settleUnread")(function* (
  requestId: string,
  unread: ReadonlyArray<Unread>,
  { over, lastTry }: { readonly over: boolean; readonly lastTry: boolean },
) {
  const reporter = yield* Reporter;
  const retryable = unread.find(({ failure }) => failure.retryable);
  if (retryable && !over && !lastTry) return yield* retryable.failure;
  for (const { channel, failure } of unread) {
    yield* reporter.exception(failure.cause, {
      tags: { operation: "membershipRequestVerification" },
      extra: { requestId, network: channel.network },
    });
  }
});

export type Try = { readonly lastTry: boolean };

export const checkVerification = Effect.fn("VerificationCheck.check")(function* (
  target: VerificationTarget,
  { lastTry }: Try,
) {
  const { requestId, code } = target;
  const request = yield* waitingWith(target);
  const expiresAt = request?.verificationExpiresAt;
  if (!request || !expiresAt || (yield* endedWithAccount(request.id, request.memberId))) {
    return CLOSED;
  }
  const isExpired = Effect.map(Clock.currentTimeMillis, (now) => Date.parse(expiresAt) <= now);

  const unread: Unread[] = [];
  let answer:
    { readonly status: "verified"; readonly via: "photo" | "video" } | typeof CLOSED | null = null;
  let isFound = false;

  for (const channel of request.verificationChannels ?? []) {
    if (isFound || (yield* isExpired)) break;
    const read = yield* (yield* PublicProfiles).readBio(channel).pipe(Effect.result);
    if (Result.isFailure(read)) {
      unread.push({ channel, failure: read.failure });
      continue;
    }
    const bio = read.success;
    isFound = bio !== null && bioHasCode(bio, code) && !(yield* isExpired);
    if (isFound) {
      const approved = yield* (yield* MembershipRequests).approve(requestId, {
        verifiedVia: channel.network,
        code,
      });
      answer = approved
        ? ({ status: "verified", via: channel.network } as const)
        : (yield* waitingWith(target))
          ? null
          : CLOSED;
    }
  }

  yield* settleUnread(requestId, unread, { over: isFound || (yield* isExpired), lastTry });
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  return answer ?? ({ status: "waiting", checkedAt, expiresAt } as const);
});

export const expireVerification = Effect.fn("VerificationCheck.expire")(function* (
  target: VerificationTarget,
) {
  const request = yield* waitingWith(target);
  if (!request || (yield* endedWithAccount(request.id, request.memberId))) return CLOSED;
  const outcome = yield* (yield* MembershipRequests).expire(target.requestId);
  return { status: outcome } as const;
});
