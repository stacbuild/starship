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
} from "./runner-fixtures.ts";
import {
  GENERATED_CONFIG,
  TOOLCHAIN_MODULES,
  createReplayRewriter,
  oracleGapsEnv,
} from "./runner.ts";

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
    "each one starship oracle prints, and each oracle-replay line the law prints once rewritten, reruns the failing law without a host Vitest",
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
      const rerunLine = printed.find((line) => /^Rerun: \S.* oracle-replay /.test(line));
      const replayLine = printed.find((line) => /^Replay: .*_SEED=.* oracle-replay /.test(line));
      expect(rerunLine).toBeDefined();
      expect(replayLine).toBeDefined();

      const rewrite = createReplayRewriter(
        pkg,
        GENERATED_CONFIG,
        "node",
        oracleGapsEnv({}, join(pkg, TOOLCHAIN_MODULES)),
      );
      const rerun = shell(commandOf(rewrite(rerunLine ?? "") ?? ""), root);
      expect(rerun.output).toContain(
        "oracle-replay: failed: 1 of 1 test in src/adult.oracle.test.ts",
      );
      expect(rerun.exitCode).toBe(1);
      const replayed = shell(commandOf(rewrite(replayLine ?? "") ?? ""), root);
      expect(replayed.output).toContain("oracle-replay: property failed: adult-at-eighteen");
      expect(replayed.exitCode).toBe(1);
    },
    E2E_TIMEOUT_MS,
  );
});
