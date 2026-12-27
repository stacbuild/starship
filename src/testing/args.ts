import { Result } from "effect";

export const DEFAULT_POSTGRES_MAJOR = 18;

const DEFAULT_RUN_LIMIT_SECONDS = 5 * 60;

const DEFAULT_FILE_BUDGET_SECONDS = 60;

export const TEST_USAGE = `Usage: starship-test [options] [bun test arguments]

Runs \`bun test\` with the real-time guard, without oracle and E2E files, and kills
every process the tests started when the run ends.

  --postgres[=<major>]      Give the tests a local PostgreSQL (default major ${DEFAULT_POSTGRES_MAJOR})
  --run-limit=<seconds>     Kill the run after this long (default ${DEFAULT_RUN_LIMIT_SECONDS})
  --file-budget=<seconds>   Fail a test file that takes longer (default ${DEFAULT_FILE_BUDGET_SECONDS})
  --help                    Print this text

Every other argument goes to \`bun test\`.
`;

type TestArgs = {
  readonly help: boolean;
  readonly postgres: number | undefined;
  readonly runLimitMs: number;
  readonly fileBudgetMs: number;
  readonly rest: ReadonlyArray<string>;
};

const OWN_FLAG = /^--(postgres|run-limit|file-budget)(?:=(.*))?$/;

const POSITIVE = /^[1-9]\d{0,5}$/;

export function parseTestArgs(argv: ReadonlyArray<string>): Result.Result<TestArgs, string> {
  let postgres: number | undefined;
  let runLimit = DEFAULT_RUN_LIMIT_SECONDS;
  let fileBudget = DEFAULT_FILE_BUDGET_SECONDS;
  const rest: Array<string> = [];
  for (const arg of argv) {
    const own = OWN_FLAG.exec(arg);
    const flag = own?.[1];
    if (flag === undefined) {
      rest.push(arg);
      continue;
    }
    const value = own?.[2] ?? (flag === "postgres" ? String(DEFAULT_POSTGRES_MAJOR) : "");
    if (!POSITIVE.test(value)) {
      return Result.fail(`--${flag} takes a positive whole number, not "${value}"`);
    }
    if (flag === "postgres") {
      postgres = Number(value);
    } else if (flag === "run-limit") {
      runLimit = Number(value);
    } else {
      fileBudget = Number(value);
    }
  }
  return Result.succeed({
    help: rest.includes("--help"),
    postgres,
    runLimitMs: runLimit * 1000,
    fileBudgetMs: fileBudget * 1000,
    rest,
  });
}
