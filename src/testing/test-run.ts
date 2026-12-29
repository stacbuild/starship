import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Array, Function, Record, Result, Schema, String } from "effect";
import { E2E_FILES_GLOB, ORACLE_FILES_GLOB } from "../core/index.ts";
import { parseTestArgs, TEST_USAGE } from "./args.ts";
import { runWithin } from "./run-within.ts";

type Environment = Record<string, string | undefined>;

type TestDatabases = {
  readonly env: Environment;
  readonly end: () => Promise<void>;
};

const TimingsFile = Schema.Struct({
  files: Schema.Record(Schema.String, Schema.Finite),
});

const decodeTimings = Schema.decodeResult(Schema.fromJsonString(TimingsFile));

const say = (message: string): void => {
  process.stderr.write(`starship-test: ${message}\n`);
};

const withoutPostgresEnv = (env: Environment): Environment =>
  Record.fromEntries(
    Array.filter(Record.toEntries(env), ([name]) => !String.startsWith("PG")(name)),
  );

async function openDatabases(major: number): Promise<TestDatabases> {
  const { beginRun, ensureServer, RUN_ENV, SERVER_ENV } = await import("./postgres/index.ts");
  const host = await ensureServer({ major });
  const run = await beginRun(host);
  if (run.dropped.length > 0) {
    say(`dropped the databases of ${run.dropped.length} run(s) that ended without dropping them.`);
  }
  return {
    env: { ...withoutPostgresEnv(process.env), [SERVER_ENV]: host, [RUN_ENV]: run.id },
    end: run.end,
  };
}

export const overBudget: {
  (budgetMs: number): (files: Readonly<Record<string, number>>) => Array<string>;
  (files: Readonly<Record<string, number>>, budgetMs: number): Array<string>;
} = Function.dual(2, (files: Readonly<Record<string, number>>, budgetMs: number): Array<string> =>
  Array.map(
    Array.filter(Record.toEntries(files), ([, ms]) => ms > budgetMs),
    ([file, ms]) => `${file} took ${(ms / 1000).toFixed(1)} s`,
  ),
);

function keepsBudget(timings: string, budgetMs: number): boolean {
  if (!existsSync(timings)) {
    return true;
  }
  const over = overBudget(
    decodeTimings(readFileSync(timings, "utf8")).pipe(Result.getOrThrow).files,
    budgetMs,
  );
  if (over.length === 0) {
    return true;
  }
  say(
    Array.join(
      [
        `${over.length} test file(s) over the ${budgetMs / 1000} s budget:`,
        ...Array.map(over, (line) => `  ${line}`),
        "A file runs in one process, so the slowest file sets the run's time: make it faster or split it.",
      ],
      "\n",
    ),
  );
  return false;
}

export async function runTests(argv: ReadonlyArray<string>): Promise<number> {
  const parsed = parseTestArgs(argv);
  if (Result.isFailure(parsed)) {
    say(`${parsed.failure}\n\n${TEST_USAGE}`);
    return 2;
  }
  const { help, postgres, runLimitMs, fileBudgetMs, rest } = parsed.success;
  if (help) {
    process.stdout.write(TEST_USAGE);
    return 0;
  }
  const scratch = mkdtempSync(join(tmpdir(), "starship-test-"));
  const timings = join(scratch, "timings.json");
  let databases: TestDatabases | undefined;
  try {
    databases = postgres === undefined ? undefined : await openDatabases(postgres);
    const run = await runWithin(
      [
        process.execPath,
        "test",
        `--preload=${fileURLToPath(import.meta.resolve("@stacbuild/starship/testing/guard"))}`,
        `--timings=${timings}`,
        "--update-timings",
        `--path-ignore-patterns=${ORACLE_FILES_GLOB}`,
        `--path-ignore-patterns=${E2E_FILES_GLOB}`,
        "--pass-with-no-tests",
        ...rest,
      ],
      runLimitMs,
      databases?.env ?? process.env,
    );
    if (run.overLimit) {
      say(
        `the run passed its ${runLimitMs / 1000} s limit and was killed. A test hangs (bun test's own timeout cannot stop a test that blocks), or the tests need splitting.`,
      );
      return run.status === 0 ? 1 : run.status;
    }
    return keepsBudget(timings, fileBudgetMs) ? run.status : run.status === 0 ? 1 : run.status;
  } catch (error) {
    say(error instanceof Error ? error.message : globalThis.String(error));
    return 1;
  } finally {
    await databases?.end();
    rmSync(scratch, { recursive: true, force: true });
  }
}
