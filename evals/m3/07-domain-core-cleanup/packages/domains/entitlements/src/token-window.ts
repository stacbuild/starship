const TOKEN_MS = 3_600_000;

export function tokenExpiry(now: number): number {
  return now + TOKEN_MS;
}

export function isTokenCurrent(expiresAt: number, now: number): boolean {
  return now < expiresAt;
}
