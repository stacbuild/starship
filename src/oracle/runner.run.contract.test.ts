import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checksAsked } from "./engine/engine.testkit.ts";
import {
  ADULT,
  BUN_STYLE_TEST,
  CLAMP,
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  clampOracle,
  fixturePackage,
  lines,
  run,
  scratchDirs,
} from "./runner.testkit.ts";

const EFFECT = dirname(fileURLToPath(import.meta.resolve("effect/package.json")));

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

describe("runOracle end to end", () => {
  test(
    "passes a clean oracle in a package whose package.json declares no vitest",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": adultOracle(),
        "src/adult.test.ts": BUN_STYLE_TEST,
      });
      const manifest: unknown = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
      expect(JSON.stringify(manifest)).not.toContain("vitest");
      expect(existsSync(join(pkg, "node_modules", "vitest"))).toBe(false);

      const output = capture();
      const result = await run(root, { cwd: pkg, io: output.io });

      expect(result.exitCode).toBe(0);
      const [report] = result.packages;
      expect(report?.status).toBe("passed");
      expect(report?.oracleFiles).toEqual(["src/adult.oracle.test.ts"]);
      expect(report?.sources).toEqual(["src/adult.ts"]);
      expect(report?.failures).toEqual([]);
      expect(report?.gaps).toEqual([]);
      expect(report?.unowned).toBe(0);
      expect(report?.mutants).toBeGreaterThan(0);
      expect(report?.killed).toBe(report?.mutants);
      expect(existsSync(report?.report ?? "")).toBe(true);
      expect(output.stdout()).toContain("✓ starship oracle @fixture/adult: passed");
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "fails on surviving mutants and lists each gap, unless --allow-gaps asks only for the report",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "clamp"), "@fixture/clamp", {
        "src/clamp.ts": CLAMP,
        "src/clamp.oracle.test.ts": clampOracle(),
      });

      const strict = await run(root, { cwd: pkg, io: capture().io });
      expect(strict.exitCode).toBe(1);
      const report = strict.packages[0];
      expect(report?.status).toBe("failed");
      expect(report?.failures).toEqual([]);
      expect(report?.gaps.map((gap) => [gap.outcome, gap.original, gap.replacement])).toEqual([
        ["survived", "<", "<="],
        ["survived", ">", ">="],
      ]);

      const exploring = await run(root, { cwd: pkg, io: capture().io, allowGaps: true });
      expect(exploring.exitCode).toBe(0);
      expect(exploring.packages[0]?.status).toBe("passed");
      expect(exploring.packages[0]?.gaps).toHaveLength(2);
    },
    E2E_TIMEOUT_MS,
  );

  test("exits 0 without asking the engine when the package has no oracle files", async () => {
    const root = scratch.make();
    const pkg = fixturePackage(join(root, "plain"), "@fixture/plain", {
      "src/adult.ts": ADULT,
      "src/adult.test.ts": BUN_STYLE_TEST,
    });
    const output = capture();
    const result = await run(root, { cwd: pkg, io: output.io, fake: {} });
    expect(result.exitCode).toBe(0);
    expect(checksAsked(pkg)).toEqual([]);
    expect(result.packages[0]?.status).toBe("skipped");
    expect(output.stdout()).toContain("no *.oracle.test.ts files");
  });

  test("reports an --out path that is a file as a package error, including in --json", async () => {
    const root = scratch.make();
    const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
      "src/adult.ts": ADULT,
      "src/adult.oracle.test.ts": adultOracle(),
    });
    writeFileSync(join(root, "out"), "not a directory");
    const output = capture();
    const result = await run(root, { cwd: pkg, json: true, io: output.io, fake: {} });
    expect(result.exitCode).toBe(3);
    expect(result.packages[0]?.status).toBe("error");
    expect(result.packages[0]?.problems[0]).toContain("cannot prepare the report directory");
    expect(JSON.parse(output.stdout())).toMatchObject({ exitCode: 3 });
  });

  test(
    "reaches and kills return-undefined mutants on failing and succeeding return yield* expressions in Effect generators",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "effect-yield"), "@fixture/effect-yield", {
        "src/gate.ts": lines(
          'import { Effect, Schema } from "effect";',
          'export class SignIn extends Schema.TaggedError<SignIn>()("SignIn", {}) {}',
          'export class Forbidden extends Schema.TaggedError<Forbidden>()("Forbidden", {}) {}',
          "",
          'export type GateMode = "allow" | "signin" | "forbidden" | "cast";',
          "",
          'export const gate = Effect.fn("fixture.gate")(function* (mode: GateMode) {',
          '  if (mode === "signin") {',
          "    return yield* new SignIn();",
          "  }",
          '  if (mode === "forbidden") {',
          "    return yield* Effect.fail(new Forbidden());",
          "  }",
          '  if (mode === "cast") {',
          "    return (yield* new SignIn()) as never;",
          "  }",
          '  return yield* Effect.succeed("allowed");',
          "});",
        ),
        "src/gate.oracle.test.ts": lines(
          'import { Cause, Effect, Exit } from "effect";',
          'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
          'import type { GateMode } from "./gate.ts";',
          'import { gate } from "./gate.ts";',
          "",
          "const tagOf = (exit: Exit.Exit<string, { readonly _tag: string }>): string => {",
          "  if (Exit.isSuccess(exit)) {",
          "    return `ok:${exit.value}`;",
          "  }",
          "  const error = Cause.squash(exit.cause);",
          '  return typeof error === "object" && error !== null && "_tag" in error',
          "    ? `err:${String(error._tag)}`",
          '    : "defect";',
          "};",
          "",
          "oracleProperty({",
          '  id: "gate-refusals",',
          "  law: {",
          '    statement: "Gate allows only the allow mode and refuses every other mode with its tagged error.",',
          '    authority: "Fixture contract.",',
          '    limits: "Four gate modes.",',
          "  },",
          '  owns: ["src/gate.ts#gate"],',
          "  model: (mode: GateMode): string =>",
          '    mode === "allow" ? "ok:allowed" : mode === "forbidden" ? "err:Forbidden" : "err:SignIn",',
          "  reached: (mode: GateMode) => [mode],",
          "  histories: {",
          '    arbitrary: fc.constantFrom<GateMode>("allow", "signin", "forbidden", "cast"),',
          "    runs: 20,",
          "    fixedSeeds: [1],",
          '    states: ["allow", "signin", "forbidden", "cast"],',
          "    constructed: [",
          '      { name: "allow", enters: ["allow"], build: (): GateMode => "allow" },',
          '      { name: "signin", enters: ["signin"], build: (): GateMode => "signin" },',
          '      { name: "forbidden", enters: ["forbidden"], build: (): GateMode => "forbidden" },',
          '      { name: "cast", enters: ["cast"], build: (): GateMode => "cast" },',
          "    ],",
          "  },",
          "  driver: (mode, observe) => {",
          "    const exit = Effect.runSyncExit(",
          "      Effect.gen(function* () {",
          "        return yield* gate(mode);",
          "      }),",
          "    );",
          '    observe("result", tagOf(exit));',
          "  },",
          "  check: (_mode, observations, expected) =>",
          '    differs("result", "gate-refusals", observations[0]?.value, expected) ?? pass,',
          "  calibrations: [",
          "    {",
          '      name: "wrong outcome",',
          '      law: "gate-refusals",',
          '      history: { constructed: "signin" },',
          '      corrupt: (trace) => trace.map((o) => ({ ...o, value: "ok:undefined" })),',
          "    },",
          "  ],",
          "});",
        ),
      });
      mkdirSync(join(pkg, "node_modules"), { recursive: true });
      symlinkSync(EFFECT, join(pkg, "node_modules/effect"), "dir");

      const result = await run(root, { cwd: pkg, io: capture().io, seed: "1" });
      const [report] = result.packages;
      expect(result.exitCode).toBe(0);
      expect(report?.status).toBe("passed");
      expect(report?.failures).toEqual([]);
      expect(report?.gaps).toEqual([]);
      expect(report?.unowned).toBe(0);
      expect(report?.mutants).toBeGreaterThan(0);
      expect(report?.killed).toBe(report?.mutants);
    },
    E2E_TIMEOUT_MS,
  );
});
