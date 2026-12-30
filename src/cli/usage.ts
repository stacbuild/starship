import { Array } from "effect";
import { CHECK_STEPS } from "./check-args.ts";

export const USAGE = Array.join(
  [
    "Usage: starship <command>",
    "",
    "Commands:",
    "  check [--only <steps> | --fast] [--package <name>] [--since <commit>] [--summary] [--keep-going] [--skip-commands] [--warn-due]",
    "                                        Verify Starship setup and run every enabled check end to end (`--fast` runs all but oracle; `--since` labels each finding [new] or [inherited]; `--summary` prints counts by rule and workspace; `--package` narrows the per-package steps to a package)",
    `                                        Steps: ${Array.join(CHECK_STEPS, ", ")}`,
    "  dag [--json | --mermaid | --rules]    Print the workspace dependency graph and fail on DAG violations (`--rules` prints what `explain kinds` prints)",
    "  explain [rule-id | kinds]             Explain why a rule exists and how to fix it; list every rule without an id (`kinds` prints which kind may depend on which)",
    "  laws [--diff [--html [--out <file>]]] [--brief | --full | --json] [--color | --no-color] [--package <name>]",
    "                                        Print every oracle law by layer, package, and oracle file with its lock status (`--diff` prints only pending changes, rule by rule; `--html` makes them a review page)",
    "  next [--json]                         Print the one next objective toward Full Starship (exit 0 when there is none)",
    "  typecheck                             Type check every workspace: `effect-tsgo tsrs` with Starship.effect(), `bun check` without",
    "  lint [--package <name>] [--summary] [args...]",
    "                                        Run Oxlint compiled from starship.config.ts with --doctor verification (--type-aware unless Starship.lintBugs({ typeAware: false }); `--summary` prints counts by rule and workspace)",
    "  oracle [package...] [options]         Run oracle files through the gap check; fail on failing oracles and gaps (`--timings` reports where the time goes)",
    "  oracle lock                           Write every oracle law into the lock file; run only with explicit user approval",
    "  schemas [--check]                     Generate (or verify) Starship JSON Schemas from Effect schemas",
    "  papercut triage                       Group open papercuts by area",
    "  init [--force]                        Scaffold starship.config.ts for the discovered workspaces, starter docs and ledgers, and copy Starship's skills into .agents/skills, linked from .claude/skills",
    "",
    "Options:",
    "  -h, --help                            Print this usage, or the usage of the command before it",
    "  -V, --version                         Print the @stacbuild/starship version",
  ],
  "\n",
);

export type UsageCommand =
  "check" | "dag" | "explain" | "init" | "lint" | "oracle lock" | "papercut triage" | "schemas";

const HELP_OPTION = "  -h, --help          Print this usage";

export const COMMAND_USAGE: Readonly<Record<UsageCommand, string>> = {
  check: Array.join(
    [
      "Usage: starship check [--only <steps> | --fast] [--package <name>]... [--since <commit>]",
      "                      [--summary] [--keep-going] [--skip-commands] [--warn-due]",
      "",
      "Verify the Starship setup and run every check starship.config.ts enables. The oracle step runs",
      "last, and only when every step before it passed.",
      "",
      "Options:",
      "  --fast              Run every step but oracle, with the ownership step in it: code no",
      "                      oracle owns in a strict package fails without a test run",
      "  --only <steps>      Run setup plus these comma-separated steps:",
      `                      ${Array.join(CHECK_STEPS, ", ")}`,
      "  --package <name>    Report tsconfig, context, prose, deadcode, typecheck, format, lint, ownership,",
      "                      and oracle for this package only, by name (@acme/orders or orders) or",
      "                      directory (packages/orders); repeat or comma-separate. deadcode still counts",
      "                      the imports of every package. The other steps check the whole repository",
      "  --since <commit>    Label each finding [new] or [inherited] by the findings of this commit, which",
      "                      Starship checks in a temporary worktree. Exit 0 when no finding is new. A",
      "                      file added since then gets no sunset waiver of a directory or glob",
      "  --summary           Print counts instead of findings: the failing rules of each step with sample",
      "                      places, and the workspaces with the most findings. Same exit codes",
      "  --keep-going        Run the oracle step even when an earlier step failed",
      "  --skip-commands     Do not run the command triggers of the sunsets ledger",
      "  --warn-due          Warn about a due sunset instead of failing",
      HELP_OPTION,
    ],
    "\n",
  ),
  dag: Array.join(
    [
      "Usage: starship dag [--json | --mermaid | --rules]",
      "",
      "Print the workspace dependency graph, and exit 1 when an edge breaks a rule.",
      "",
      "Options:",
      "  --json              Print the report as JSON",
      "  --mermaid           Print a Mermaid graph",
      "  --rules             Print what `starship explain kinds` prints instead of the graph, and exit 0",
      HELP_OPTION,
    ],
    "\n",
  ),
  explain: Array.join(
    [
      "Usage: starship explain [rule-id | kinds]",
      "",
      "Print why a rule exists, its fixes ranked [safe], [care], and [person], and an example.",
      "Without a rule id, list every rule.",
      "",
      "`kinds` prints which kinds each kind may use and which use it, and the packs, packages, and",
      "rules that starship.config.ts declares.",
      "",
      "Options:",
      HELP_OPTION,
    ],
    "\n",
  ),
  init: Array.join(
    [
      "Usage: starship init [--force]",
      "",
      "Write each missing starship.config.ts, starter doc, and ledger, and copy Starship's skills into",
      ".agents/skills, linked from .claude/skills. Run it again after each upgrade.",
      "",
      "Options:",
      "  --force             Overwrite the files that exist and replace skill symlinks to other places",
      HELP_OPTION,
    ],
    "\n",
  ),
  lint: Array.join(
    [
      "Usage: starship lint [--package <name>]... [--summary] [bun lint arguments...]",
      "",
      "Run bun lint with the Oxlint config compiled from starship.config.ts, and check that every",
      "configured rule and every test file is linted. Files and flags go to bun lint: run",
      "`bun lint --help --all` to list its flags.",
      "",
      "starship lint runs Oxlint rules only: run `starship check --fast --package <name>` to also check",
      "deadcode (starship/unused-export, starship/shared-single-consumer), context, tsconfig, typecheck,",
      "and format for a package.",
      "",
      "Options:",
      "  --package <name>    Lint the directory of this package, by name (@acme/orders or orders) or",
      "                      directory (packages/orders); repeat or comma-separate",
      "  --summary           Print counts instead of findings: the failing rules with sample places, and",
      "                      the workspaces with the most findings. Same exit code. Not with --format,",
      "                      --output-file, or a flag that prints information, such as --list-files",
      HELP_OPTION,
    ],
    "\n",
  ),
  "oracle lock": Array.join(
    [
      "Usage: starship oracle lock",
      "",
      "Write every oracle law into the Starship.oracle({ lock }) file. Run it only with explicit user",
      "approval: it approves every law change since the last lock. `starship laws --diff` prints them.",
      "",
      "Options:",
      HELP_OPTION,
    ],
    "\n",
  ),
  "papercut triage": Array.join(
    [
      "Usage: starship papercut triage",
      "",
      "Print the open papercuts grouped by area.",
      "",
      "Options:",
      HELP_OPTION,
    ],
    "\n",
  ),
  schemas: Array.join(
    [
      "Usage: starship schemas [--check]",
      "",
      "Write the JSON Schemas of sunsets.yaml and papercuts.yaml.",
      "",
      "Options:",
      "  --check             Write nothing, and exit 1 when a schema file is out of date",
      HELP_OPTION,
    ],
    "\n",
  ),
};

export function wantsHelp(args: ReadonlyArray<string>): boolean {
  const end = args.indexOf("--");
  return Array.some(
    end === -1 ? args : args.slice(0, end),
    (arg) => arg === "--help" || arg === "-h",
  );
}
