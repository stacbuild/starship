import { Array, Option, Result, String } from "effect";
import { takePackageArgs } from "./package-scope.ts";

export const CHECK_STEPS = [
  "setup",
  "ledgers",
  "dag",
  "tsconfig",
  "context",
  "prose",
  "deadcode",
  "e2e",
  "lock",
  "typecheck",
  "format",
  "lint",
  "ownership",
  "oracle",
] as const;

export type CheckStep = (typeof CHECK_STEPS)[number];

export const SYNC_CHECK_STEPS: ReadonlyArray<CheckStep> = [
  "setup",
  "ledgers",
  "dag",
  "tsconfig",
  "context",
  "prose",
  "deadcode",
  "e2e",
  "lock",
];

export const FAST_CHECK_STEPS: ReadonlyArray<CheckStep> = Array.filter(
  CHECK_STEPS,
  (step) => step !== "oracle",
);

const CHECK_STEP_SET: ReadonlySet<string> = new Set(CHECK_STEPS);

export type ParsedCheckArgs = {
  readonly help: boolean;
  readonly fast: boolean;
  readonly only: ReadonlyArray<CheckStep> | undefined;
  readonly skipCommands: boolean;
  readonly keepGoing: boolean;
  readonly warnDue: boolean;
  readonly since: string | undefined;
  readonly summary: boolean;
  readonly packages: ReadonlyArray<string>;
};

export function shouldWarnDue(warnFlag: boolean): boolean {
  const isMainReleaseCi =
    process.env.GITHUB_REF === "refs/heads/main" &&
    (process.env.GITHUB_EVENT_NAME === "push" ||
      process.env.GITHUB_EVENT_NAME === "workflow_dispatch");
  return warnFlag || process.env.STARSHIP_WARN_DUE_SUNSETS === "1" || isMainReleaseCi;
}

export function parseCheckArgs(
  input: ReadonlyArray<string>,
): Result.Result<ParsedCheckArgs, string> {
  const taken = takePackageArgs(input);
  if (Result.isFailure(taken)) {
    return Result.fail(taken.failure);
  }
  const { rest: args, packages } = taken.success;
  let help = false;
  let fast = false;
  let skipCommands = false;
  let keepGoing = false;
  let warnDue = false;
  let summary = false;
  let only: Array<CheckStep> | undefined;
  let since: string | undefined;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) {
      continue;
    }
    if (arg === "--help" || arg === "-h") {
      help = true;
    } else if (arg === "--fast") {
      fast = true;
    } else if (arg === "--skip-commands") {
      skipCommands = true;
    } else if (arg === "--keep-going") {
      keepGoing = true;
    } else if (arg === "--warn-due") {
      warnDue = true;
    } else if (arg === "--summary") {
      summary = true;
    } else if (arg === "--since" || String.startsWith("--since=")(arg)) {
      since = arg === "--since" ? args[++i] : String.slice("--since=".length)(arg);
      if (since === undefined || String.trim(since).length === 0 || String.startsWith("-")(since)) {
        return Result.fail("--since requires a commit");
      }
    } else if (arg === "--only" || String.startsWith("--only=")(arg)) {
      const raw = arg === "--only" ? args[++i] : String.slice("--only=".length)(arg);
      if (raw === undefined || String.trim(raw).length === 0) {
        return Result.fail("--only requires a comma-separated list of steps");
      }
      only ??= [];
      for (const token of String.split(raw, ",")) {
        const step = String.trim(token);
        if (step.length === 0) {
          return Result.fail(
            `--only contains an empty step name (valid steps: ${Array.join(CHECK_STEPS, ", ")})`,
          );
        }
        if (!CHECK_STEP_SET.has(step)) {
          return Result.fail(
            `Unknown check step: ${step} (valid steps: ${Array.join(CHECK_STEPS, ", ")})`,
          );
        }
        const typed = Option.getOrUndefined(
          Array.findFirst(CHECK_STEPS, (candidate) => candidate === step),
        );
        if (typed !== undefined && !only.includes(typed)) {
          only.push(typed);
        }
      }
    } else {
      return Result.fail(`Unknown argument: ${arg}`);
    }
  }

  if (fast && only !== undefined) {
    return Result.fail("Pass either --fast or --only, not both");
  }
  return Result.succeed({
    help,
    fast,
    only,
    skipCommands,
    keepGoing,
    warnDue,
    since,
    summary,
    packages,
  });
}
