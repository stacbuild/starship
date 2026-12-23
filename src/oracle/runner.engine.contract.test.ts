import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import {
  ADULT,
  E2E_TIMEOUT_MS,
  adultOracle,
  capture,
  fixturePackage,
  lines,
  runBuilding,
  scratchDirs,
  writeFiles,
} from "./runner.testkit.ts";
import type { OraclePackageReport, RunOracleOptions } from "./runner.ts";

type EngineOptions = Pick<RunOracleOptions, "engine" | "exhaustive" | "recheck">;

const scratch = scratchDirs();

afterEach(() => {
  scratch.dispose();
});

const BUILDING = "starship oracle: building the Bun engine, once for this lockfile";
const CRASH_WORDING = /^(?<kind>\w+Error): .*/;
const NODE_RUNS = "so Node runs the check: ";
const UNREPEATED = "did not repeat";
const TYPE_ERROR = 2322;

const Results = Schema.Struct({
  baseline: Schema.Array(Schema.Json),
  typecheck: Schema.optionalKey(
    Schema.Struct({
      diagnostics: Schema.Array(
        Schema.Struct({
          file: Schema.String,
          line: Schema.Int,
          column: Schema.Int,
          code: Schema.Int,
        }),
      ),
    }),
  ),
  results: Schema.Array(
    Schema.StructWithRest(
      Schema.Struct({
        outcome: Schema.String,
        detail: Schema.optionalKey(Schema.String),
        by: Schema.optionalKey(Schema.Array(Schema.String)),
      }),
      [Schema.Record(Schema.String, Schema.Json)],
    ),
  ),
});

const decodeResults = Schema.decodeUnknownSync(Schema.fromJsonString(Results));

const resultsIn = ({ name, report, status, gapsExitCode, problems }: OraclePackageReport) => {
  if (report === null) {
    const ending = `${name} has no report: ${status}, oracle-gaps exit code ${gapsExitCode}`;
    throw new Error([ending, ...problems].join("\n"));
  }
  const { baseline, results, typecheck } = decodeResults(
    readFileSync(join(report, "..", "results.json"), "utf8"),
  );
  return {
    baseline,
    typecheck,
    results: results.map(({ seconds, by, laws, randomAlso, detail, ...result }) =>
      result.outcome === "killed"
        ? { ...result, isNamed: by !== undefined && by.length > 0 }
        : { ...result, by, laws, detail: detail?.replace(CRASH_WORDING, "$<kind>") },
    ),
  };
};

const runWith = async (root: string, pkg: string, options: EngineOptions = {}) => {
  const told: Array<string> = [];
  const { io } = capture((text) => {
    told.push(...text.split("\n"));
  });
  const result = await runBuilding(root, { cwd: pkg, io, seed: "1", ...options });
  const notes = told.filter(
    (line) =>
      line.startsWith("starship oracle: ") ||
      line.includes("not for this engine") ||
      line.includes(UNREPEATED),
  );
  return { result, notes };
};

const SHARES = lines(
  "type Payer = { readonly name?: { readonly first?: string } };",
  "",
  "const label = (payer: Payer): string => payer.name?.first ?? 'nobody';",
  "",
  "export function shares(amount: number, parts: number, payer: Payer = {}): ReadonlyArray<string> {",
  "  const all: Array<string> = [];",
  "  let left = amount;",
  "  let open = parts;",
  "  while (open > 0) {",
  "    const share = Math.ceil(left / open);",
  "    all.push(`${label(payer)}: ${share}`);",
  "    left -= share;",
  "    open -= 1;",
  "  }",
  "  return amount > 90 && parts > 4 ? all.toReversed().toReversed() : all;",
  "}",
);

const SHARES_ORACLE = lines(
  'import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";',
  'import { shares } from "./shares.ts";',
  "",
  "type Split = { readonly amount: number; readonly parts: number };",
  "",
  "const law = (id: string) => ({",
  "  statement: `For every amount and number of parts, ${id} holds.`,",
  '  authority: "Fixture contract.",',
  '  limits: "Amounts from 0 to 100, and 1 to 5 parts.",',
  "});",
  "const histories = (constructed: Split) => ({",
  "  arbitrary: fc.record({",
  "    amount: fc.integer({ min: 0, max: 100 }),",
  "    parts: fc.integer({ min: 1, max: 5 }),",
  "  }),",
  "  runs: 20,",
  "  fixedSeeds: [1],",
  '  states: ["split"],',
  '  constructed: [{ name: "first", enters: ["split"], build: () => constructed }],',
  "});",
  "const calibrations = (id: string) => [",
  '  { name: "wrong", law: id, history: { constructed: "first" }, corrupt: (trace) =>',
  "    trace.map((o) => ({ ...o, value: -1 })) },",
  "];",
  "",
  "oracleProperty({",
  '  id: "shares-count",',
  '  law: law("the number of shares"),',
  '  owns: ["src/shares.ts#shares"],',
  "  model: ({ parts }: Split) => parts,",
  '  reached: () => ["split"],',
  "  histories: histories({ amount: 10, parts: 3 }),",
  "  driver: ({ amount, parts }, observe) => {",
  '    observe("count", shares(amount, parts).length);',
  "  },",
  "  check: (_split, observations, expected) =>",
  '    differs("count", "shares-count", observations[0]?.value, expected) ?? pass,',
  '  calibrations: calibrations("shares-count"),',
  "});",
  "",
  "oracleProperty({",
  '  id: "shares-sum",',
  '  law: law("the sum of the shares"),',
  '  owns: ["src/shares.ts#label"],',
  "  model: ({ amount }: Split) => amount,",
  '  reached: () => ["split"],',
  "  histories: histories({ amount: 7, parts: 2 }),",
  "  driver: ({ amount, parts }, observe) => {",
  "    const payer = { name: { first: 'Ada' } };",
  "    const all = shares(amount, parts, payer).map((share) => Number(share.replace('Ada: ', '')));",
  '    observe("sum", all.reduce((sum, share) => sum + share, 0));',
  "  },",
  "  check: (_split, observations, expected) =>",
  '    differs("sum", "shares-sum", observations[0]?.value, expected) ?? pass,',
  '  calibrations: calibrations("shares-sum"),',
  "});",
);

const OUTSIDE = {
  clock: {
    oracle: ['import { useOracleClock } from "@stacbuild/starship/oracle";', "useOracleClock();"],
    source: [],
    reason: "an oracle uses fake timers (useOracleClock)",
  },
  network: {
    oracle: [],
    source: [
      'import { connect } from "node:net";',
      'connect("/no/such/socket").on("error", () => undefined);',
    ],
    reason: "an oracle starts a network connection (net.connect)",
  },
  process: {
    oracle: [],
    source: ['import { execFileSync } from "node:child_process";', 'execFileSync("true");'],
    reason: "an oracle starts a child process (child_process.execFileSync)",
  },
} as const;

const WORKSPACE = {
  clocked: {
    "src/adult.ts": ADULT,
    "src/adult.oracle.test.ts": lines(...OUTSIDE.clock.oracle, adultOracle()),
  },
  limits: {
    "limit.txt": "18",
    "src/adult.ts": lines(
      'import { readFileSync } from "node:fs";',
      "export function isAdult(age: number): boolean {",
      '  return age >= Number(readFileSync("limit.txt", "utf8"));',
      "}",
    ),
    "src/adult.oracle.test.ts": adultOracle(),
  },
  plain: { "src/adult.ts": ADULT, "src/adult.oracle.test.ts": adultOracle() },
  typed: {
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        strict: true,
        module: "esnext",
        moduleResolution: "bundler",
        allowImportingTsExtensions: true,
        noEmit: true,
      },
      include: ["src"],
    }),
    "src/types.d.ts": "declare var FIRST_AGE: number;",
    "src/adult.ts": ADULT,
    "src/adult.oracle.test.ts": lines(
      adultOracle(),
      "export const age = (): number => FIRST_AGE;",
      'export const wrong: number = "eighteen";',
    ),
  },
};

describe("starship oracle on the Bun engine", () => {
  test(
    "gives each mutant the result that Node gives it",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "shares"), "@fixture/shares", {
        "src/shares.ts": SHARES,
        "src/shares.oracle.test.ts": SHARES_ORACLE,
      });
      const onBun = await runWith(root, pkg, { recheck: true });
      const [bun] = onBun.result.packages.map(resultsIn);
      const inFull = await runWith(root, pkg, { exhaustive: true });
      const [full] = inFull.result.packages.map(resultsIn);
      const onNode = await runWith(root, pkg, { engine: "node" });
      const [node] = onNode.result.packages.map(resultsIn);

      expect(onBun.notes).toEqual([BUILDING]);
      expect(inFull.notes).toEqual([]);
      expect(onNode.notes).toEqual([]);
      expect(bun).toEqual(node);
      expect(full).toEqual(node);
      expect(new Set(bun?.results.map(({ outcome }) => outcome))).toEqual(
        new Set(["crashed", "killed", "survived"]),
      );
      expect([onBun, inFull, onNode].map(({ result }) => result.exitCode)).toEqual([1, 1, 1]);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "checks every package of a workspace in one engine, each in its own directory and with its own types, and leaves only the one it cannot run to Node",
    async () => {
      const root = scratch.make();
      const repo = join(root, "repo");
      writeFiles(repo, {
        "package.json": JSON.stringify({ name: "repo", private: true, workspaces: ["packages/*"] }),
      });
      for (const [name, files] of Object.entries(WORKSPACE)) {
        fixturePackage(join(repo, "packages", name), `@fixture/${name}`, files);
      }
      const onBun = await runWith(root, repo);
      const bun = onBun.result.packages.map(resultsIn);
      const onNode = await runWith(root, repo, { engine: "node" });
      const node = onNode.result.packages.map(resultsIn);

      expect(onBun.notes).toEqual([
        BUILDING,
        `oracle-gaps: note not for this engine, ${NODE_RUNS}${OUTSIDE.clock.reason}`,
      ]);
      expect(onBun.result.packages.map(({ name, status }) => [name, status])).toEqual([
        ["@fixture/clocked", "passed"],
        ["@fixture/limits", "passed"],
        ["@fixture/plain", "passed"],
        ["@fixture/typed", "passed"],
      ]);
      expect(bun).toEqual(node);
      expect(bun.map(({ typecheck }) => typecheck?.diagnostics.map(({ code }) => code))).toEqual([
        undefined,
        undefined,
        undefined,
        [TYPE_ERROR],
      ]);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "leaves a check with a fake clock, a network call, or a child process to Node, with one engine for the workspace",
    async () => {
      const root = scratch.make();
      const repo = join(root, "repo");
      writeFiles(repo, {
        "package.json": JSON.stringify({ name: "repo", private: true, workspaces: ["packages/*"] }),
      });
      const told: Array<string> = [];
      for (const [name, { oracle, source, reason }] of Object.entries(OUTSIDE)) {
        const pkg = fixturePackage(join(repo, "packages", name), `@fixture/${name}`, {
          "src/adult.ts": lines(...source, ADULT),
          "src/adult.oracle.test.ts": lines(...oracle, adultOracle()),
        });
        const { result, notes } = await runWith(root, pkg);
        expect(result.packages.map(({ status }) => status)).toEqual(["passed"]);
        expect(notes.at(-1)).toEndWith(`${NODE_RUNS}${reason}`);
        told.push(...notes);
      }
      expect(told.filter((line) => line === BUILDING)).toHaveLength(1);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "builds the engine again when an oracle starts to import another installed package",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": adultOracle(),
        "node_modules/ages/package.json": JSON.stringify({ name: "ages", main: "index.js" }),
        "node_modules/ages/index.js": "module.exports.majority = 18;\n",
      });
      const first = await runWith(root, pkg);
      expect(first.notes).toEqual([BUILDING]);
      expect(first.result.exitCode).toBe(0);

      writeFiles(pkg, {
        "src/adult.ts": lines(
          'import { majority } from "ages";',
          "export function isAdult(age: number): boolean {",
          "  return age >= majority;",
          "}",
        ),
      });
      const second = await runWith(root, pkg);
      expect(second.notes).toHaveLength(2);
      expect(second.notes[0]).toBe(
        "starship oracle: ages/index.js is not compiled into this engine, so the engine is built again",
      );
      expect(second.notes[1]).toBe(BUILDING);
      expect(second.result.packages.map(({ status }) => status)).toEqual(["passed"]);

      expect((await runWith(root, pkg)).notes).toEqual([]);
    },
    E2E_TIMEOUT_MS,
  );

  test(
    "lets Node run the check when the engine does not build, and says why",
    async () => {
      const root = scratch.make();
      const pkg = fixturePackage(join(root, "adult"), "@fixture/adult", {
        "src/adult.ts": ADULT,
        "src/adult.oracle.test.ts": adultOracle(),
        "node_modules/.starship-oracle/engine": "a file, not a folder",
      });
      const { result, notes } = await runWith(root, pkg);
      expect(result.packages.map(({ status }) => status)).toEqual(["passed"]);
      expect(notes).toHaveLength(1);
      expect(notes[0]).toStartWith(
        "starship oracle: the Bun engine did not build, so Node runs this check: ",
      );
      expect(notes[0]).toContain("node_modules/.starship-oracle/engine");
    },
    E2E_TIMEOUT_MS,
  );
});
