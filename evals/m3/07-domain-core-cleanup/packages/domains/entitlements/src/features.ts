import type { Plan } from "./ports";

export function uniteFeatures(plans: Array<Plan>): Array<string> {
  return [...new Set(plans.flatMap(({ features }) => features))].sort();
}
