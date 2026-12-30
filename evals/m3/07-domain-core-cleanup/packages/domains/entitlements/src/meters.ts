export function remainingOf(
  limits: Map<string, number>,
  used: Map<string, number>,
): Map<string, number> {
  return new Map(
    [...limits].map(([meter, limit]) => [meter, Math.max(0, limit - (used.get(meter) ?? 0))]),
  );
}
