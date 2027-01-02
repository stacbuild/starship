import type { Invite } from "./ports";

const DAY_MS = 86_400_000;

export function expiryAfter(now: number, days: number): number {
  return now + days * DAY_MS;
}

export function isExpired(invite: Invite, now: number): boolean {
  return invite.redeemedAt === null && invite.expiresAt <= now;
}
