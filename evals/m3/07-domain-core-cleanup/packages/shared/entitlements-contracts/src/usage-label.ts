export function usageLabel({
  used,
  limit,
}: {
  readonly used: number;
  readonly limit: number;
}): string {
  return used >= limit ? `${used} of ${limit} used, none left` : `${used} of ${limit} used`;
}
