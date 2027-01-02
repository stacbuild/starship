import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CONTEXT_RULE_META, PROSE_RULE_META } from "../context/index.ts";
import type { CustomRule, RuleMeta, StarshipConfig } from "../core/index.ts";
import {
  compilePolicy,
  CORE_RULE_META,
  customRuleMeta,
  formatCliFinding,
  formatRuleExplanation,
} from "../core/index.ts";
import type { DagFormat } from "../dag/index.ts";
import {
  DAG_RULE_META,
  discoverWorkspaces,
  loadStarshipConfig,
  STARSHIP_CONFIG_FILE,
} from "../dag/index.ts";
import { DEADCODE_RULE_META } from "../deadcode/index.ts";
import { EFFECT_RULE_META } from "../effect/index.ts";
import { hasExplicitConfig, LINT_RULE_META } from "../lint/index.ts";
import { runStarshipLint } from "../lint/runner.ts";
import { ORACLE_RULE_META } from "../oracle/lint.ts";
import { writeOracleLock } from "../oracle/lock.ts";
import type { OracleIo, StrictOwnership } from "../oracle/runner.ts";
import { ORACLE_USAGE, oracleDocsDir, parseOracleArgs, runOracle } from "../oracle/runner.ts";
import { DEFAULT_PAPERCUTS_FILE, papercutsJsonSchema } from "../papercut/index.ts";
import { DEFAULT_SUNSETS_FILE, sunsetsJsonSchema } from "../sunset/index.ts";
import { Array, Function, Option, Record, Result, Schema, String } from "effect";
import { resolveCommit } from "./baseline.ts";
import type { CheckStep } from "./check.ts";
import {
  CHECK_STEPS,
  enabledCheckSteps,
  FAST_CHECK_STEPS,
  lockWorkspaces,
  parseCheckArgs,
  runCheck,
  runDag,
  runFastCheck,
  runPapercutTriage,
  shouldWarnDue,
  SYNC_CHECK_STEPS,
  todayIsoDate,
} from "./check.ts";
import { runCheckSince } from "./check-since.ts";
import { runCheckSummary } from "./check-summary.ts";
import { checkTools } from "./check-tools.ts";
import { E2E_RULE_META } from "./e2e.ts";
import { runExplainKinds } from "./explain-kinds.ts";
import { FORMAT_RULE_META, runFormatCheck } from "./format.ts";
import { runInit } from "./init.ts";
import { runLaws } from "./laws.ts";
import { generateLintConfig } from "./lint-config.ts";
import { runLintSummary, wantsSummary } from "./lint-summary.ts";
import { SCHEMAS_DIR, starshipVersion } from "./package-root.ts";
import { lintArgsOf, lintPackageArgs, selectPackages } from "./package-scope.ts";
import { oracleLockOf, sqlitePackagesOf } from "./packs.ts";
import type { CliResult } from "./result.ts";
import { didYouMean } from "./rule-suggestions.ts";
import { SETUP_RULE_META } from "./setup.ts";
import type { OracleSelection } from "./strict-ownership.ts";
import { selectedOracleNames, strictPackagesOf } from "./strict-ownership.ts";
import { runTypecheck, TYPECHECK_RULE_META } from "./typecheck.ts";
import type { UsageCommand } from "./usage.ts";
import { COMMAND_USAGE, USAGE, wantsHelp } from "./usage.ts";

const SCHEMA_TARGETS: ReadonlyArray<{
  readonly name: string;
  readonly path: string;
  readonly build: () => { readonly $schema: string };
}> = [
  {
    name: "sunsets.schema.json",
    path: join(SCHEMAS_DIR, "sunsets.schema.json"),
    build: sunsetsJsonSchema,
  },
  {
    name: "papercuts.schema.json",
    path: join(SCHEMAS_DIR, "papercuts.schema.json"),
    build: papercutsJsonSchema,
  },
];

const ROOT_MARKERS: ReadonlyArray<string> = [
  ".git",
  STARSHIP_CONFIG_FILE,
  DEFAULT_SUNSETS_FILE,
  DEFAULT_PAPERCUTS_FILE,
];

export function findRepoRoot(startDir: string): string {
  let current = resolve(startDir);
  while (true) {
    if (Array.some(ROOT_MARKERS, (marker) => existsSync(join(current, marker)))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return resolve(startDir);
    }
    current = parent;
  }
}

export function runOracleLock(root: string): CliResult {
  const loaded = loadStarshipConfig(root);
  if (Result.isFailure(loaded)) {
    return { exitCode: 1, stdout: "", stderr: `starship oracle lock: ${loaded.failure}\n` };
  }
  const lock = oracleLockOf(loaded.success);
  if (lock === undefined) {
    return {
      exitCode: 1,
      stdout: "",
      stderr:
        "starship oracle lock: starship.config.ts has no Starship.oracle() pack with a lock, so starship check would never read the lock file. Add Starship.oracle(), or remove `lock: false` from it, first.\n",
    };
  }
  const written = writeOracleLock(root, lockWorkspaces(root), lock);
  if (Result.isFailure(written)) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: `${Array.join(["✗ starship oracle lock: cannot read the oracle laws", ...Array.map(written.failure, (problem) => `  ${problem}`)], "\n")}\n`,
    };
  }
  return {
    exitCode: 0,
    stdout: `✓ locked ${written.success.count} law(s) into ${written.success.file}\n`,
    stderr: "",
  };
}

export type RuleSource = {
  readonly title: string;
  readonly rules: ReadonlyArray<RuleMeta>;
};

function customRules(config: StarshipConfig | undefined): ReadonlyArray<CustomRule> {
  return Array.flatMap(config?.packs ?? [], (pack) => (pack.pack === "rules" ? pack.rules : []));
}

export function ruleSources(config: StarshipConfig | undefined): ReadonlyArray<RuleSource> {
  return [
    { title: "@stacbuild/starship/core", rules: Record.values(CORE_RULE_META) },
    { title: "@stacbuild/starship/dag", rules: Record.values(DAG_RULE_META) },
    {
      title: "@stacbuild/starship/context",
      rules: [...Record.values(CONTEXT_RULE_META), ...Record.values(PROSE_RULE_META)],
    },
    { title: "@stacbuild/starship/deadcode", rules: Record.values(DEADCODE_RULE_META) },
    { title: "@stacbuild/starship/lint", rules: Record.values(LINT_RULE_META) },
    { title: "@stacbuild/starship/effect", rules: Record.values(EFFECT_RULE_META) },
    { title: "@stacbuild/starship/oracle", rules: Record.values(ORACLE_RULE_META) },
    {
      title: "@stacbuild/starship/cli",
      rules: [
        ...Record.values(SETUP_RULE_META),
        ...Record.values(E2E_RULE_META),
        ...Record.values(TYPECHECK_RULE_META),
        ...Record.values(FORMAT_RULE_META),
      ],
    },
    { title: "starship.config.ts", rules: Array.map(customRules(config), customRuleMeta) },
  ];
}

export const runExplain: {
  (root: string, ruleId?: string): CliResult;
  (ruleId?: string): (root: string) => CliResult;
} = Function.dual(
  (args) => args.length >= 1,
  (root: string, ruleId?: string): CliResult => {
    const config = loadStarshipConfig(root);
    const sources = config.pipe(Result.getOrUndefined, ruleSources);
    const warning = Result.isFailure(config)
      ? `! ${config.failure} Custom rules are not listed.\n`
      : "";
    if (ruleId === undefined) {
      const lines = Array.flatMap(sources, (source) =>
        source.rules.length === 0
          ? []
          : [`${source.title}:`, ...Array.map(source.rules, (meta) => `  ${meta.id}`)],
      );
      return {
        exitCode: 0,
        stdout: `${Array.join(lines, "\n")}\n\nRun \`starship explain <rule-id>\` for why a rule exists and how to fix a finding, and \`starship explain kinds\` for which kind may depend on which.\n`,
        stderr: warning,
      };
    }
    const rules = Array.flatMap(sources, (source) => source.rules);
    const meta = Option.getOrUndefined(
      Array.findFirst(rules, (candidate) => candidate.id === ruleId),
    );
    return meta === undefined
      ? {
          exitCode: 1,
          stdout: "",
          stderr: `${warning}Unknown rule: ${ruleId}.${didYouMean(ruleId, rules)} Run \`starship explain\` to list every rule.\n`,
        }
      : { exitCode: 0, stdout: `${formatRuleExplanation(meta)}\n`, stderr: warning };
  },
);

export function runSchemas(options: { readonly check?: boolean } = {}): CliResult {
  const lines: Array<string> = [];
  let drift = 0;

  for (const target of SCHEMA_TARGETS) {
    const rendered = `${Result.getOrThrow(Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))(target.build()))}\n`;
    if (options.check === true) {
      const existing = existsSync(target.path) ? readFileSync(target.path, "utf8") : undefined;
      if (existing === rendered) {
        lines.push(`✓ ${target.name}: up to date`);
      } else {
        drift++;
        lines.push(`✗ ${target.name}: out of date (run \`starship schemas\`)`);
      }
    } else {
      mkdirSync(dirname(target.path), { recursive: true });
      writeFileSync(target.path, rendered);
      lines.push(`✓ wrote ${target.name}`);
    }
  }

  return {
    exitCode: drift === 0 ? 0 : 1,
    stdout: `${Array.join(lines, "\n")}\n`,
    stderr: "",
  };
}

export const runLint: {
  (cwd: string, since?: string): (args: ReadonlyArray<string>) => Promise<number>;
  (args: ReadonlyArray<string>, cwd: string, since?: string): Promise<number>;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  (given: ReadonlyArray<string>, cwd: string, since?: string): Promise<number> => {
    if (wantsHelp(given)) {
      process.stdout.write(`${COMMAND_USAGE.lint}\n`);
      return Promise.resolve(0);
    }
    const root = findRepoRoot(cwd);
    const scoped = lintArgsOf(given, root, cwd);
    if (Result.isFailure(scoped)) {
      process.stderr.write(`starship lint: ${scoped.failure}\n`);
      return Promise.resolve(1);
    }
    const args = scoped.success;
    const hasConfig = existsSync(join(root, STARSHIP_CONFIG_FILE));
    if (wantsSummary(args)) {
      return runLintSummary({ args, cwd, root, hasConfig, run: runLint, io: processIo });
    }
    if (!hasConfig) {
      return runStarshipLint(args, cwd);
    }
    const loaded = loadStarshipConfig(root);
    if (Result.isFailure(loaded)) {
      process.stderr.write(
        `✗ ${formatCliFinding({
          rule: "starship/config",
          file: STARSHIP_CONFIG_FILE,
          detail: loaded.failure,
          meta: DAG_RULE_META["starship/config"],
        })}\n`,
      );
      return Promise.resolve(2);
    }
    if (hasExplicitConfig(args)) {
      return runStarshipLint(args, cwd);
    }
    const generated = generateLintConfig(root, loaded.success, since);
    if (Result.isFailure(generated)) {
      process.stderr.write(`starship lint: ${generated.failure}\n`);
      return Promise.resolve(2);
    }
    return runStarshipLint(args, cwd, process.execPath, generated.success);
  },
);

type OracleSettings = {
  readonly strictPackages: ReadonlyMap<string, StrictOwnership>;
  readonly sqlitePackages: ReadonlyArray<string>;
};

function oracleSettings(
  root: string,
  selection?: OracleSelection,
): Result.Result<OracleSettings, string> {
  if (!existsSync(join(root, STARSHIP_CONFIG_FILE))) {
    return Result.succeed({ strictPackages: new Map(), sqlitePackages: [] });
  }
  const loaded = loadStarshipConfig(root);
  if (Result.isFailure(loaded)) {
    return Result.fail(loaded.failure);
  }
  const config = loaded.success;
  const { workspaces } = discoverWorkspaces(root);
  const policy = compilePolicy(
    config,
    Array.map(workspaces, ({ name, dir }) => ({ name, dir })),
  );
  const names = selection === undefined ? undefined : selectedOracleNames(selection, workspaces);
  return Result.map(strictPackagesOf(root, config, policy, names), (strictPackages) => ({
    strictPackages,
    sqlitePackages: sqlitePackagesOf(config),
  }));
}

export function oracleStrictPackages(
  root: string,
): Result.Result<ReadonlyMap<string, StrictOwnership>, string> {
  return Result.map(oracleSettings(root), ({ strictPackages }) => strictPackages);
}

export const processIo: OracleIo = {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
};

export const runOracleCommand: {
  (
    cwd: string,
    io?: OracleIo,
    env?: Readonly<Record<string, string | undefined>>,
  ): (args: ReadonlyArray<string>) => Promise<number>;
  (
    args: ReadonlyArray<string>,
    cwd: string,
    io?: OracleIo,
    env?: Readonly<Record<string, string | undefined>>,
  ): Promise<number>;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  async (
    args: ReadonlyArray<string>,
    cwd: string,
    io: OracleIo = processIo,
    env: Readonly<Record<string, string | undefined>> = {},
  ): Promise<number> => {
    const parsed = parseOracleArgs(args);
    if (parsed.kind === "help") {
      io.stdout(`${ORACLE_USAGE}\n`);
      return 0;
    }
    if (parsed.kind === "docs") {
      io.stdout(`${oracleDocsDir()}\n`);
      return 0;
    }
    if (parsed.kind === "invalid") {
      io.stderr(`${parsed.error}\n\n${ORACLE_USAGE}\n`);
      return 1;
    }
    const root = findRepoRoot(cwd);
    const settings = oracleSettings(root, { targets: parsed.options.targets, cwd });
    if (Result.isFailure(settings)) {
      io.stderr(`starship oracle: ${settings.failure}\n`);
      return 2;
    }
    const result = await runOracle({
      ...parsed.options,
      cwd,
      io,
      env,
      ...settings.success,
    });
    return result.exitCode;
  },
);

export type CheckCommandDeps = {
  readonly io?: OracleIo;
  readonly runTypecheckStep?: (root: string) => Promise<number>;
  readonly runFormatStep?: (root: string) => Promise<number>;
  readonly runLintStep?: (root: string) => Promise<number>;
  readonly runOwnershipStep?: (root: string) => Promise<number>;
  readonly runOracleStep?: (root: string) => Promise<number>;
  readonly checkSkills?: boolean;
  readonly bunVersion?: string;
  readonly today?: string;
};

export const runCheckCommand: {
  (cwd: string, deps?: CheckCommandDeps): (args: ReadonlyArray<string>) => Promise<number>;
  (args: ReadonlyArray<string>, cwd: string, deps?: CheckCommandDeps): Promise<number>;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  async (
    args: ReadonlyArray<string>,
    cwd: string,
    deps: CheckCommandDeps = {},
  ): Promise<number> => {
    const io = deps.io ?? processIo;
    const parsed = parseCheckArgs(args);
    if (Result.isFailure(parsed)) {
      io.stderr(`${parsed.failure}\n\n${COMMAND_USAGE.check}\n`);
      return 1;
    }
    if (parsed.success.help) {
      io.stdout(`${COMMAND_USAGE.check}\n`);
      return 0;
    }
    const {
      fast,
      only,
      skipCommands,
      keepGoing,
      since,
      summary,
      packages: filters,
      warnDue: warnFlag,
    } = parsed.success;
    const warnDue = shouldWarnDue(warnFlag);
    const root = findRepoRoot(cwd);
    const chosen = filters.length === 0 ? undefined : selectPackages(root, filters);
    if (chosen !== undefined && Result.isFailure(chosen)) {
      io.stderr(`starship check: ${chosen.failure}\n`);
      return 1;
    }
    const packages = chosen?.success;
    const commit = since === undefined ? undefined : resolveCommit(root, since);
    if (commit !== undefined && Result.isFailure(commit)) {
      io.stderr(`starship check: ${commit.failure}\n`);
      return 2;
    }

    const selected: ReadonlyArray<CheckStep> =
      only !== undefined ? only : fast ? FAST_CHECK_STEPS : CHECK_STEPS;
    const explicitSetup = only !== undefined && only.includes("setup");
    const wantsBunTools = Array.some(["typecheck", "format", "lint"], (step) =>
      Array.some(selected, (candidate) => candidate === step),
    );

    const options = {
      today: deps.today ?? todayIsoDate(),
      runCommands: !skipCommands,
      warnDue,
      steps: selected,
      explicitOnly: only,
      allowAsyncSteps: true,
      checkLint: wantsBunTools || explicitSetup,
      checkSkills: deps.checkSkills,
      bunVersion: deps.bunVersion,
      since: commit?.success.sha,
      packages,
    };
    const fastResult = runFastCheck(root, options);
    const { config, evaluated } = fastResult;
    const tools = checkTools({
      ...options,
      runLint,
      runOracle: runOracleCommand,
      stderr: io.stderr,
    });
    if (commit !== undefined && config !== undefined && evaluated !== undefined) {
      const enabled = enabledCheckSteps(config);
      const rules = new Set(
        Array.flatMap(ruleSources(config), (source) => Array.map(source.rules, ({ id }) => id)),
      );
      return runCheckSince({
        root,
        commit: commit.success,
        config,
        evaluated,
        blocksLint: fastResult.blocksLint,
        runs: (step) => selected.includes(step) && enabled.has(step),
        keepGoing,
        options,
        tools,
        summary,
        explains: (rule) => rules.has(rule),
        io,
      });
    }
    if (summary && fastResult.stderr.length === 0) {
      return runCheckSummary({
        root,
        fast: fastResult,
        runs: (step, declared) => selected.includes(step) && enabledCheckSteps(declared).has(step),
        keepGoing,
        tools,
        io,
      });
    }
    if (fastResult.stdout.length > 0) {
      io.stdout(fastResult.stdout);
    }
    if (fastResult.stderr.length > 0) {
      io.stderr(fastResult.stderr);
    }
    if (fastResult.blocksAll || fastResult.config === undefined || fastResult.stderr.length > 0) {
      return fastResult.exitCode;
    }

    const enabled = enabledCheckSteps(fastResult.config);
    const runs = (step: CheckStep): boolean => selected.includes(step) && enabled.has(step);
    const targets = Array.map(packages ?? [], ({ dir }) => dir);
    const shown = Array.join(
      Array.map(targets, (dir) => ` ${dir}`),
      "",
    );
    const runTypecheckStep =
      deps.runTypecheckStep ?? ((dir) => runTypecheck([], dir, io, packages));
    const runFormatStep = deps.runFormatStep ?? ((dir) => runFormatCheck(dir, io, packages));
    const runLintStep = deps.runLintStep ?? ((dir) => runLint(lintPackageArgs(targets), dir));
    const runOwnershipStep =
      deps.runOwnershipStep ??
      ((dir) => runOracleCommand(["--ownership-only", ...targets], dir, io));
    const runOracleStep = deps.runOracleStep ?? ((dir) => runOracleCommand(targets, dir, io));

    let maxExit = fastResult.exitCode;
    let streamed = false;
    const failedSteps = new Set<CheckStep>(fastResult.failedSteps);
    const record = (step: CheckStep, exitCode: number): void => {
      streamed = true;
      maxExit = Math.max(maxExit, exitCode);
      if (exitCode !== 0) {
        failedSteps.add(step);
      }
    };

    if (runs("typecheck")) {
      record("typecheck", await runTypecheckStep(root));
    }
    if (runs("format")) {
      record("format", await runFormatStep(root));
    }
    if (runs("lint")) {
      if (fastResult.blocksLint) {
        io.stdout("- skipped lint (setup failed)\n");
      } else {
        io.stdout(`\n$ starship lint${shown}\n`);
        record("lint", await runLintStep(root));
      }
    }
    if (runs("ownership")) {
      if (fastResult.blocksLint) {
        io.stdout("- skipped ownership (setup failed)\n");
      } else {
        io.stdout(`\n$ starship oracle --ownership-only${shown}\n`);
        record("ownership", await runOwnershipStep(root));
      }
    }
    if (runs("oracle")) {
      if (failedSteps.size > 0 && !keepGoing) {
        streamed = true;
        io.stdout(
          `- skipped oracle (${Array.join([...failedSteps], ", ")} failed; pass --keep-going to run it anyway)\n`,
        );
      } else {
        io.stdout(`\n$ starship oracle${shown}\n`);
        record("oracle", await runOracleStep(root));
      }
    }
    if (streamed) {
      io.stdout(maxExit === 0 ? "\n✓ check: passed\n" : `\n✗ check: failed (exit ${maxExit})\n`);
    }
    return maxExit;
  },
);

function validateFlags(
  args: ReadonlyArray<string>,
  allowed: ReadonlySet<string>,
): string | undefined {
  for (const arg of args) {
    if (!allowed.has(arg)) {
      return `Unknown argument: ${arg}`;
    }
  }
  return undefined;
}

function usageError(problem: string, usage: string): CliResult {
  return { exitCode: 1, stdout: "", stderr: `${problem}\n\n${usage}\n` };
}

function usageCommandOf(args: ReadonlyArray<string>): UsageCommand | undefined {
  const [command, subcommand] = args;
  if (command === "oracle") {
    return subcommand === "lock" ? "oracle lock" : undefined;
  }
  if (command === "papercut") {
    return "papercut triage";
  }
  return command === "init" || command === "dag" || command === "explain" || command === "schemas"
    ? command
    : undefined;
}

export const runCli: {
  (cwd: string, terminal?: { readonly color: boolean }): (args: ReadonlyArray<string>) => CliResult;
  (args: ReadonlyArray<string>, cwd: string, terminal?: { readonly color: boolean }): CliResult;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  (
    args: ReadonlyArray<string>,
    cwd: string,
    terminal: { readonly color: boolean } = { color: false },
  ): CliResult => {
    const command = args[0];
    if (command === undefined || command === "--help" || command === "-h") {
      return { exitCode: 0, stdout: `${USAGE}\n`, stderr: "" };
    }
    if (command === "--version" || command === "-V") {
      const bad = validateFlags(args.slice(1), new Set());
      return bad === undefined
        ? { exitCode: 0, stdout: `${starshipVersion()}\n`, stderr: "" }
        : usageError(bad, USAGE);
    }
    const usageCommand = usageCommandOf(args);
    if (usageCommand !== undefined && wantsHelp(args)) {
      return { exitCode: 0, stdout: `${COMMAND_USAGE[usageCommand]}\n`, stderr: "" };
    }
    if (command === "check") {
      const parsed = parseCheckArgs(args.slice(1));
      if (Result.isFailure(parsed)) {
        return usageError(parsed.failure, COMMAND_USAGE.check);
      }
      if (parsed.success.help) {
        return { exitCode: 0, stdout: `${COMMAND_USAGE.check}\n`, stderr: "" };
      }
      const { only, packages, since, skipCommands, summary, warnDue: warnFlag } = parsed.success;
      if (since !== undefined || summary) {
        const flag = summary ? "--summary" : "--since";
        return usageError(`runCli cannot run ${flag}; call runCheckCommand`, COMMAND_USAGE.check);
      }
      const root = findRepoRoot(cwd);
      const chosen = packages.length === 0 ? undefined : selectPackages(root, packages);
      if (chosen !== undefined && Result.isFailure(chosen)) {
        return { exitCode: 1, stdout: "", stderr: `starship check: ${chosen.failure}\n` };
      }
      return runCheck(root, {
        packages: chosen?.success,
        runCommands: !skipCommands,
        warnDue: shouldWarnDue(warnFlag),
        steps: only ?? SYNC_CHECK_STEPS,
        explicitOnly: only,
      });
    }
    if (command === "dag") {
      const rest = args.slice(1);
      const bad = validateFlags(rest, new Set(["--json", "--mermaid", "--rules"]));
      if (bad !== undefined || rest.length > 1) {
        return usageError(
          bad ?? "Pass at most one of --json, --mermaid, or --rules",
          COMMAND_USAGE.dag,
        );
      }
      if (rest[0] === "--rules") {
        return runExplainKinds(findRepoRoot(cwd));
      }
      const format: DagFormat =
        rest[0] === "--json" ? "json" : rest[0] === "--mermaid" ? "mermaid" : "text";
      return runDag(findRepoRoot(cwd), format);
    }
    if (command === "explain") {
      const rest = args.slice(1);
      if (rest.length > 1 || Array.some(rest, (arg) => String.startsWith("-")(arg))) {
        return usageError("Pass at most one rule id, or kinds", COMMAND_USAGE.explain);
      }
      const root = findRepoRoot(cwd);
      return rest[0] === "kinds" ? runExplainKinds(root) : runExplain(root, rest[0]);
    }
    if (command === "laws") {
      return runLaws(args.slice(1), findRepoRoot(cwd), { cwd, color: terminal.color });
    }
    if (command === "schemas") {
      const rest = args.slice(1);
      const bad = validateFlags(rest, new Set(["--check"]));
      if (bad !== undefined) {
        return usageError(bad, COMMAND_USAGE.schemas);
      }
      return runSchemas({ check: rest.includes("--check") });
    }
    if (command === "papercut" && args[1] === "triage") {
      const rest = args.slice(2);
      const bad = validateFlags(rest, new Set());
      if (bad !== undefined) {
        return usageError(bad, COMMAND_USAGE["papercut triage"]);
      }
      return runPapercutTriage(findRepoRoot(cwd));
    }
    if (command === "oracle" && args[1] === "lock") {
      const bad = validateFlags(args.slice(2), new Set());
      if (bad !== undefined) {
        return usageError(bad, COMMAND_USAGE["oracle lock"]);
      }
      return runOracleLock(findRepoRoot(cwd));
    }
    if (command === "init") {
      const rest = args.slice(1);
      const bad = validateFlags(rest, new Set(["--force"]));
      if (bad !== undefined) {
        return usageError(bad, COMMAND_USAGE.init);
      }
      return runInit(cwd, { force: rest.includes("--force") });
    }
    return usageError(`Unknown command: ${Array.join(args, " ")}`, USAGE);
  },
);
