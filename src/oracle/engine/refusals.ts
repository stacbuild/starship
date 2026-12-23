import type { Refusal } from "@tanstack/oracles/oracle-gaps/ending.mjs";

export const isRefusal = (error: unknown): error is Refusal =>
  Error.isError(error) && "fix" in error && typeof error.fix === "string";
