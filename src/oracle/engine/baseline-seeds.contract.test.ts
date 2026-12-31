import { Array } from "effect";
import { describe, expect, test } from "bun:test";
import { extraSeedsIn, withoutBaselineSeeds } from "./baseline-seeds.ts";

const seeds = (primary: string, count: number): ReadonlyArray<string> =>
  extraSeedsIn(["--seed", primary, "--baseline-seeds", `${count}`]);

describe("the seeds of the unmutated runs", () => {
  test("are none beyond the campaign seed for a count of 1 or no count", () => {
    expect(seeds("1", 1)).toEqual([]);
    expect(extraSeedsIn(["--seed", "1"])).toEqual([]);
  });

  test("are the same in every run, so a replay line stays valid", () => {
    expect(seeds("1", 5)).toEqual(["-622628995", "-23799071", "-1299786729", "2060318175"]);
  });

  test("are distinct 32-bit integers other than the campaign seed, and a larger count only adds", () => {
    for (const primary of ["0", "1", "2", "-4", "2147483647"]) {
      const many = seeds(primary, 200);
      expect(new Set([primary, ...many]).size).toBe(200);
      expect(Array.every(many, (seed) => `${Number(seed) | 0}` === seed)).toBe(true);
      expect(seeds(primary, 5)).toEqual(Array.take(many, 4));
    }
    expect(seeds("1", 5)).not.toEqual(seeds("2", 5));
  });

  test("stay out of the options that @tanstack/oracles reads", () => {
    expect(
      withoutBaselineSeeds(["--seed", "5", "--baseline-seeds", "5", "--out", "reports"]),
    ).toEqual(["--seed", "5", "--out", "reports"]);
  });
});
