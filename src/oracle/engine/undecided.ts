import type { Judgement } from "@tanstack/oracles/oracle-gaps/classify.mjs";

const SURVIVING: ReadonlySet<string> = new Set(["survived", "uncovered"]);

export const isUndecided = (result: Judgement): boolean =>
  result.outcome === "timeout" ||
  (SURVIVING.has(result.outcome) &&
    (result.class === "indeterminate" || result.detectedOutcome === "timeout"));
