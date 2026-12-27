import { expect, test } from "bun:test";
import { Result } from "effect";
import { parseTestArgs } from "./args.ts";
import { overBudget } from "./test-run.ts";

const DEFAULTS = {
  help: false,
  postgres: undefined,
  runLimitMs: 300_000,
  fileBudgetMs: 60_000,
  rest: [],
};

test("reads its own flags anywhere and leaves every other argument to bun test", () => {
  expect(parseTestArgs([])).toEqual(Result.succeed(DEFAULTS));
  expect(
    parseTestArgs(["src", "--postgres", "--parallel=2", "--run-limit=9", "--file-budget=3"]),
  ).toEqual(
    Result.succeed({
      ...DEFAULTS,
      postgres: 18,
      runLimitMs: 9000,
      fileBudgetMs: 3000,
      rest: ["src", "--parallel=2"],
    }),
  );
  expect(parseTestArgs(["--postgres=16"])).toEqual(Result.succeed({ ...DEFAULTS, postgres: 16 }));
});

test("refuses a flag without a positive whole number", () => {
  for (const arg of ["--postgres=", "--postgres=latest", "--run-limit", "--file-budget=0"]) {
    expect(Result.isFailure(parseTestArgs([arg])), arg).toBe(true);
  }
});

test("names each file over the budget", () => {
  expect(overBudget({ "a.test.ts": 60_000, "b.test.ts": 61_500 }, 60_000)).toEqual([
    "b.test.ts took 61.5 s",
  ]);
});
