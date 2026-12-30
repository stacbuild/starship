import { isExpired } from "./invite-window";
import type { Invite } from "./ports";

export function hasSeat(invites: Array<Invite>, seats: number, now: number): boolean {
  return invites.filter((invite) => !isExpired(invite, now)).length < seats;
}
