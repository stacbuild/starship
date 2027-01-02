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

type Shell = {
  readonly exitCode: number;
  readonly output: string;
};

function shell(command: string, root: string): Shell {
  const spawned = Bun.spawnSync(["/bin/sh", "-c", command], {
    env: { ...process.env, TMPDIR: join(root, "tmp") },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    exitCode: spawned.exitCode,
    output: `${spawned.stdout.toString()}${spawned.stderr.toString()}`,
  };
}

function commandOf(line: string): string {
  return String.replace(/^\s*(?:replay|Replay|Rerun): /, "")(line);
}

describe("replay lines of a failing law", () => {
  test(
    "the one starship oracle prints, and each one the failing law prints under `bun test`, run the failing law again",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": String.replace("age >= 18", "age > 18")(ADULT),
        "src/adult.oracle.test.ts": adultOracle(),
      });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(1);
      const replay = Option.getOrUndefined(
        Array.findFirst(result.packages[0]?.replays ?? [], (line) =>
          String.startsWith("replay: ")(line),
        ),
      );
      expect(replay).toBeDefined();

      const baseline = shell(commandOf(replay ?? ""), root);
      expect(baseline.exitCode).toBe(1);
      expect(baseline.output).toContain("OracleViolation");

      const printed = Array.map(String.split(Bun.stripANSI(baseline.output), "\n"), (line) =>
        String.trim(line),
      );
      const rerunLine = Option.getOrUndefined(
        Array.findFirst(printed, (line) => String.startsWith("Rerun: bun test ")(line)),
      );
      const replayLine = Option.getOrUndefined(
        Array.findFirst(printed, (line) => /^Replay: .*_SEED=.* bun test /.test(line)),
      );
      expect(rerunLine).toBeDefined();
      expect(replayLine).toBeDefined();
      for (const line of [rerunLine, replayLine]) {
        const again = shell(`cd ${pkg} && ${commandOf(line ?? "")}`, root);
        expect(again.output).toContain("OracleViolation");
        expect(again.output).toContain(" 1 fail");
        expect(again.exitCode).toBe(1);
      }
    },
    E2E_TIMEOUT_MS,
  );
});
