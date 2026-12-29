import { Array, Option, String } from "effect";
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  ADULT,
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  fixturePackage,
  run,
  scratchDirs,
} from "./runner.testkit.ts";

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

describe("runOracle reports each failing oracle", () => {
  test(
    "fails when production violates the law, and prints a replay line for `bun test`",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": String.replace("age >= 18", "age > 18")(ADULT),
        "src/adult.oracle.test.ts": adultOracle(),
      });
      const output = capture();
      const result = await run(root, { cwd: pkg, io: output.io });
      expect(result.exitCode).toBe(1);
      const report = result.packages[0];
      const kinds = new Set(Array.map(report?.failures ?? [], (failure) => failure.kind));
      expect(kinds.has("law")).toBe(true);
      expect(report?.failures[0]?.detail).toContain("OracleViolation");

      const replay = Option.getOrUndefined(
        Array.findFirst(report?.replays ?? [], (line) => String.startsWith("replay: ")(line)),
      );
      expect(replay).toBeDefined();
      expect(output.stdout()).toContain(replay ?? "");
      expect(replay).toStartWith(`replay: cd ${pkg} && bun test ./src/adult.oracle.test.ts -t `);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "fails when a constructed history never enters the state it declares",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": adultOracle({ minorAge: 30 }),
      });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(1);
      const failures = result.packages[0]?.failures ?? [];
      expect(failures.length).toBeGreaterThan(0);
      expect(Array.every(failures, (failure) => failure.kind === "reach")).toBe(true);
      expect(failures[0]?.detail).toContain("did not enter minor");
    },
    E2E_TIMEOUT_MS,
  );
});
