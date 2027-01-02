import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Array, Record, Result, Schema, String } from "effect";
import {
  ADULT,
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

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const TSCONFIG = Result.getOrThrow(
  Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown))({
    compilerOptions: {
      allowImportingTsExtensions: true,
      module: "preserve",
      moduleResolution: "bundler",
      noEmit: true,
      skipLibCheck: true,
      strict: true,
      types: [],
    },
    include: ["src"],
  }),
);

const OBSERVE_RESULT = '    observe("result", clamp(p.value, p.low, p.high));\n';
const OBSERVE_DIGEST = lines(
  "    let digest = p.value;",
  "    for (let n = 0; n < 1_000_000; n += 1) {",
  "      digest = Math.imul(digest ^ n, 16_777_619);",
  "    }",
  '    observe("digest", digest);',
);

const FILES = {
  "tsconfig.json": TSCONFIG,
  "src/adult.ts": ADULT,
  "src/adult.oracle.test.ts": adultOracle(),
  "src/clamp.ts": CLAMP,
  "src/clamp.oracle.test.ts": String.replace(
    OBSERVE_RESULT,
    `${OBSERVE_RESULT}${OBSERVE_DIGEST}`,
  )(clampOracle()),
};

const WITHOUT_GAPS = {
  ...FILES,
  "src/clamp.ts": lines(
    "export function clamp(value: number, low: number, high: number): number {",
    "  return Math.max(low, Math.min(high, value));",
    "}",
  ),
};

const Results = Schema.Struct({
  results: Schema.Array(Schema.Struct({ id: Schema.String, outcome: Schema.String })),
  timings: Schema.optionalKey(Schema.Unknown),
});

const resultsIn = (text: string) =>
  Result.getOrThrow(Schema.decodeResult(Schema.fromJsonString(Results))(text));

const outputOf = (out: string | null | undefined) => ({
  results: resultsIn(readFileSync(join(out ?? "", "results.json"), "utf8")),
  summary: readFileSync(join(out ?? "", "summary.md"), "utf8"),
});

describe("starship oracle --timings", () => {
  test(
    "reports phases, the CPU and wall time of each oracle file, and the slowest mutants and tests",
    async () => {
      const root = fixturePackage(scratch.make(), "@fixture/timed", FILES);
      const text = capture();
      const { packages } = await run(root, {
        cwd: root,
        io: text.io,
        timings: true,
        allowGaps: true,
        contexts: 2,
      });
      const [report] = packages;
      const timings = report?.timings;
      const { results, summary } = outputOf(report?.out);
      const known = new Map(Array.map(results.results, ({ id, outcome }) => [id, outcome]));

      expect(report?.status).toBe("passed");
      expect(timings).toBeDefined();
      if (timings === undefined || timings === null) {
        return;
      }
      expect(timings.workers).toBe(2);
      expect(Record.keys(timings.phases)).toEqual([
        "planning",
        "owners",
        "typecheck",
        "bundling",
        "baselines",
        "mutants",
        "schemaMistakes",
        "total",
      ]);
      const { total, schemaMistakes, ...phases } = timings.phases;
      expect(schemaMistakes).toBeLessThan(total);
      expect(Array.every(Record.values(phases), (seconds) => seconds > 0 && seconds <= total)).toBe(
        true,
      );
      expect(Array.map(timings.files, ({ file }) => file)).toEqual([
        "src/clamp.oracle.test.ts",
        "src/adult.oracle.test.ts",
      ]);
      for (const { baseline, mutants } of timings.files) {
        for (const { cpuSeconds, wallSeconds } of [baseline, mutants]) {
          expect(cpuSeconds).toBeGreaterThan(0);
          expect(wallSeconds).toBeGreaterThan(0);
        }
      }
      expect(timings.slowestMutants).toHaveLength(Math.min(10, known.size));
      expect(timings.slowestMutants[0]).toMatchObject({
        id: "clamp.ts:M3",
        source: "src/clamp.ts",
        line: 2,
        original: "<",
        replacement: "<=",
        outcome: "survived",
      });
      expect(
        Array.every(timings.slowestMutants, ({ id, outcome }) => known.get(id) === outcome),
      ).toBe(true);
      expect(timings.slowestTests[0]?.file).toBe("src/clamp.oracle.test.ts");
      expect(results.timings).toEqual(timings);

      for (const output of [text.stdout(), summary]) {
        expect(output).toContain("timings on 2 worker thread(s)");
        expect(output).toMatch(/\d\.\d\ds {2}unmutated baselines\n/);
        expect(output).toMatch(/(?:\d\.\d\ds {2,}){4}src\/clamp\.oracle\.test\.ts\n/);
        expect(output).toMatch(/(?:\d\.\d\ds {2,}){2}clamp\.ts:M3 L2 survived: < -> <=\n/);
      }
      expect(summary).toContain("\n## Timings\n");
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "is left out of a run without the flag, and of the result that a timed run keeps",
    async () => {
      const root = fixturePackage(scratch.make(), "@fixture/timed", WITHOUT_GAPS);
      const json = capture();
      await run(root, { cwd: root, io: json.io, json: true, timings: true });
      const untimed = capture();
      const restored = await run(root, { cwd: root, io: untimed.io });
      const { results, summary } = outputOf(restored.packages[0]?.out);
      const reused = capture();
      const asked = await run(root, { cwd: root, io: reused.io, timings: true });

      expect(
        Schema.decodeResult(Schema.fromJsonString(Schema.Unknown))(json.stdout()).pipe(
          Result.getOrThrow,
        ),
      ).toMatchObject({
        packages: [{ timings: { files: [{}, {}], phases: {} } }],
      });
      expect(restored.packages[0]?.reused).toBe(true);
      expect(restored.packages[0]).not.toHaveProperty("timings");
      expect(results.timings).toBeUndefined();
      expect(summary).not.toContain("Timings");
      expect(untimed.stdout()).not.toContain("timings");
      expect(asked.packages[0]?.timings).toBeNull();
      expect(reused.stdout()).toContain("    timings: none, because this result was kept");
    },
    E2E_TIMEOUT_MS,
  );
});
