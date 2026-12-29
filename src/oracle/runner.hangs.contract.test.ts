import { Array, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  fixturePackage,
  lines,
  run,
  scratchDirs,
} from "./runner.testkit.ts";

const TWO_GATES = lines(
  "export async function isAdult(age: number) {",
  "  const first = Promise.withResolvers<void>();",
  "  first.resolve();",
  "  await first.promise;",
  "  const adult = age >= 18;",
  "  const second = Promise.withResolvers<void>();",
  "  second.resolve();",
  "  await second.promise;",
  "  return adult;",
  "}",
);

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

describe("starship oracle cuts a mutant whose promise never settles", () => {
  test(
    "in modules that an earlier search loaded, long before the time limit of a search",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": TWO_GATES,
        "src/adult.oracle.test.ts": String.replace(
          "isAdult(age)",
          "await isAdult(age)",
        )(String.replace("driver: (age, observe)", "driver: async (age, observe)")(adultOracle())),
      });
      const { packages } = await run(root, {
        cwd: pkg,
        io: capture().io,
        contexts: 1,
        allowGaps: true,
      });
      expect(Array.map(packages[0]?.gaps ?? [], ({ original }) => original)).toEqual([
        "Promise.withResolvers<void>()",
        "Promise.withResolvers<void>()",
      ]);
      expect(packages[0]?.killed).toBe(4);
    },
    E2E_TIMEOUT_MS,
  );
});
