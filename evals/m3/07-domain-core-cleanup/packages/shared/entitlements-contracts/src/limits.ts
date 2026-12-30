export function mergeLimits(plans: Array<Map<string, number>>): Map<string, number> {
  const merged = new Map<string, number>();
  for (const [meter, limit] of plans.flatMap((limits) => [...limits])) {
    merged.set(meter, (merged.get(meter) ?? 0) + limit);
  }
  return merged;
}
