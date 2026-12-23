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
  return line.replace(/^\s*(?:replay|Replay|Rerun): /, "");
}

describe("replay lines of a failing law", () => {
  test(
    "the one starship oracle prints, and each one the failing law prints under `bun test`, run the failing law again",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": ADULT.replace("age >= 18", "age > 18"),
        "src/adult.oracle.test.ts": adultOracle(),
      });
      const result = await run(root, { cwd: pkg, io: capture().io });
      expect(result.exitCode).toBe(1);
      const replay = result.packages[0]?.replays.find((line) => line.startsWith("replay: "));
      expect(replay).toBeDefined();

      const baseline = shell(commandOf(replay ?? ""), root);
      expect(baseline.exitCode).toBe(1);
      expect(baseline.output).toContain("OracleViolation");

      const printed = Bun.stripANSI(baseline.output)
        .split("\n")
        .map((line) => line.trim());
      const rerunLine = printed.find((line) => line.startsWith("Rerun: bun test "));
      const replayLine = printed.find((line) => /^Replay: .*_SEED=.* bun test /.test(line));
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
