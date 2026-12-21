import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { CustomRule, RuleMeta, StarshipConfig } from "../core/index.ts";
import {
  compilePolicy,
  CORE_RULE_META,
  customRuleMeta,
  formatCliFinding,
  formatRuleExplanation,
  strictOwnershipOf,
} from "../core/index.ts";
import type { DagFormat } from "../dag/index.ts";
import {
  DAG_RULE_META,
  discoverWorkspaces,
  loadStarshipConfig,
  STARSHIP_CONFIG_FILE,
} from "../dag/index.ts";
import { EFFECT_RULE_META } from "../effect/index.ts";
import { LINT_RULE_META, PRESET_RULE_META } from "../lint/index.ts";
import { runStarshipLint } from "../lint/runner.ts";
import { ORACLE_RULE_META } from "../oracle/lint.ts";
import { writeOracleLock } from "../oracle/lock.ts";
import { oraclePeerInstalled, oraclePeersProblem } from "../oracle/peers.ts";
import type { OracleIo, StrictOwnership } from "../oracle/runner.ts";
import { ORACLE_USAGE, oracleDocsDir, parseOracleArgs, runOracle } from "../oracle/runner.ts";
import { DEFAULT_PAPERCUTS_FILE, papercutsJsonSchema } from "../papercut/index.ts";
import { DEFAULT_SUNSETS_FILE, sunsetsJsonSchema } from "../sunset/index.ts";
import { Result } from "effect";
import { lockWorkspaces, runCheck, runDag, runPapercutTriage } from "./check.ts";
import { runInit } from "./init.ts";
import { SCHEMAS_DIR, starshipVersion } from "./package-root.ts";
import { declaresOracle, oracleLockOf } from "./packs.ts";
import type { CliResult } from "./result.ts";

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
    if (ROOT_MARKERS.some((marker) => existsSync(join(current, marker)))) {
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
        "starship oracle lock: starship.config.ts sets no Starship.oracle({ lock }), so starship check would never read the lock file. Add `lock: {}` to Starship.oracle first.\n",
    };
  }
  const written = writeOracleLock(root, lockWorkspaces(root), lock);
  if (Result.isFailure(written)) {
    return {
      exitCode: 1,
      stdout: "",
      stderr: `${["✗ starship oracle lock: cannot read the oracle laws", ...written.failure.map((problem) => `  ${problem}`)].join("\n")}\n`,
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
  return (config?.packs ?? []).flatMap((pack) => (pack.pack === "rules" ? pack.rules : []));
}

export function ruleSources(config: StarshipConfig | undefined): ReadonlyArray<RuleSource> {
  return [
    { title: "@stacbuild/starship/core", rules: Object.values(CORE_RULE_META) },
    { title: "@stacbuild/starship/dag", rules: Object.values(DAG_RULE_META) },
    { title: "@stacbuild/starship/lint", rules: Object.values(LINT_RULE_META) },
    { title: "@stacbuild/starship/lint preset", rules: Object.values(PRESET_RULE_META) },
    { title: "@stacbuild/starship/effect", rules: Object.values(EFFECT_RULE_META) },
    { title: "@stacbuild/starship/oracle", rules: Object.values(ORACLE_RULE_META) },
    { title: "starship.config.ts", rules: customRules(config).map(customRuleMeta) },
  ];
}

export function runExplain(root: string, ruleId?: string): CliResult {
  const config = loadStarshipConfig(root);
  const sources = ruleSources(Result.getOrUndefined(config));
  const warning = Result.isFailure(config)
    ? `! ${config.failure} Custom rules are not listed.\n`
    : "";
  if (ruleId === undefined) {
    const lines = sources.flatMap((source) =>
      source.rules.length === 0
        ? []
        : [`${source.title}:`, ...source.rules.map((meta) => `  ${meta.id}`)],
    );
    return {
      exitCode: 0,
      stdout: `${lines.join("\n")}\n\nRun \`starship explain <rule-id>\` for why a rule exists and how to fix a finding.\n`,
      stderr: warning,
    };
  }
  const meta = sources
    .flatMap((source) => source.rules)
    .find((candidate) => candidate.id === ruleId);
  return meta === undefined
    ? {
        exitCode: 1,
        stdout: "",
        stderr: `${warning}Unknown rule: ${ruleId}. Run \`starship explain\` to list every rule.\n`,
      }
    : { exitCode: 0, stdout: `${formatRuleExplanation(meta)}\n`, stderr: warning };
}

export function runSchemas(options: { readonly check?: boolean } = {}): CliResult {
  const lines: Array<string> = [];
  let drift = 0;

  for (const target of SCHEMA_TARGETS) {
    const rendered = `${JSON.stringify(target.build(), null, 2)}\n`;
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
    stdout: `${lines.join("\n")}\n`,
    stderr: "",
  };
}

function lintConfigProblem(root: string): string | undefined {
  if (!existsSync(join(root, STARSHIP_CONFIG_FILE))) {
    return undefined;
  }
  const loaded = loadStarshipConfig(root);
  return Result.isFailure(loaded)
    ? `✗ ${formatCliFinding({
        rule: "starship/config",
        file: STARSHIP_CONFIG_FILE,
        detail: loaded.failure,
        meta: DAG_RULE_META["starship/config"],
      })}\n`
    : undefined;
}

export function runLint(args: ReadonlyArray<string>, cwd: string): Promise<number> {
  const problem = lintConfigProblem(findRepoRoot(cwd));
  if (problem !== undefined) {
    process.stderr.write(problem);
    return Promise.resolve(2);
  }
  return runStarshipLint(args, cwd);
}

export function oracleStrictPackages(
  root: string,
): Result.Result<ReadonlyMap<string, StrictOwnership>, string> {
  if (!existsSync(join(root, STARSHIP_CONFIG_FILE))) {
    return Result.succeed(new Map());
  }
  const loaded = loadStarshipConfig(root);
  if (Result.isFailure(loaded)) {
    return Result.fail(loaded.failure);
  }
  const config = loaded.success;
  const policy = compilePolicy(
    config,
    discoverWorkspaces(root).workspaces.map(({ name, dir }) => ({ name, dir })),
  );
  return Result.succeed(
    new Map(
      policy.workspaces.flatMap((workspace): ReadonlyArray<readonly [string, StrictOwnership]> => {
        const strict = strictOwnershipOf(config, workspace);
        return strict === undefined ? [] : [[workspace.name, strict]];
      }),
    ),
  );
}

const processIo: OracleIo = {
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
};

export async function runOracleCommand(
  args: ReadonlyArray<string>,
  cwd: string,
  io: OracleIo = processIo,
  peerInstalled: (name: string) => boolean = oraclePeerInstalled,
): Promise<number> {
  const parsed = parseOracleArgs(args);
  if (parsed.kind === "help") {
    io.stdout(`${ORACLE_USAGE}\n`);
    return 0;
  }
  if (parsed.kind === "docs") {
    if (!peerInstalled("@tanstack/oracles")) {
      io.stderr(`${oraclePeersProblem(["@tanstack/oracles"])}\n`);
      return 2;
    }
    io.stdout(`${oracleDocsDir()}\n`);
    return 0;
  }
  if (parsed.kind === "invalid") {
    io.stderr(`${parsed.error}\n\n${ORACLE_USAGE}\n`);
    return 1;
  }
  const root = findRepoRoot(cwd);
  const strictPackages = oracleStrictPackages(root);
  if (Result.isFailure(strictPackages)) {
    io.stderr(`starship oracle: ${strictPackages.failure}\n`);
    return 2;
  }
  const result = await runOracle({
    ...parsed.options,
    cwd,
    io,
    strictPackages: strictPackages.success,
    peerInstalled,
    requirePeers:
      existsSync(join(root, STARSHIP_CONFIG_FILE)) &&
      declaresOracle(Result.getOrUndefined(loadStarshipConfig(root))),
  });
  return result.exitCode;
}

const USAGE = [
  "Usage: starship <command>",
  "",
  "Commands:",
  "  check [--skip-commands] [--warn-due]  Verify starship.config.ts, the workspace DAG, and the sunsets, papercuts, context, and oracle lock its packs declare",
  "  dag [--json | --mermaid]              Print the workspace dependency graph and fail on DAG violations",
  "  explain [rule-id]                     Explain why a rule exists and how to fix it; list every rule without an id",
  "  lint [args...]                        Run Oxlint with --type-aware and --doctor verification",
  "  oracle [package...] [options]         Run oracle files through the gap check; fail on failing oracles and gaps",
  "  oracle lock                           Write every oracle law into the lock file; run only with explicit user approval",
  "  schemas [--check]                     Generate (or verify) Starship JSON Schemas from Effect schemas",
  "  papercut triage                       Group open papercuts by area",
  "  init [--force]                        Scaffold starship.config.ts for the discovered workspaces, oxlint.config.ts, starter docs and ledgers, and link Starship's skills into .agents/skills and .claude/skills",
  "",
  "Options:",
  "  -h, --help                            Print this usage",
  "  -V, --version                         Print the @stacbuild/starship version",
].join("\n");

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

export function runCli(args: ReadonlyArray<string>, cwd: string): CliResult {
  const command = args[0];
  if (command === undefined || command === "--help" || command === "-h") {
    return { exitCode: 0, stdout: `${USAGE}\n`, stderr: "" };
  }
  if (command === "--version" || command === "-V") {
    const bad = validateFlags(args.slice(1), new Set());
    return bad === undefined
      ? { exitCode: 0, stdout: `${starshipVersion()}\n`, stderr: "" }
      : { exitCode: 1, stdout: "", stderr: `${bad}\n\n${USAGE}\n` };
  }
  if (command === "check") {
    const rest = args.slice(1);
    const bad = validateFlags(rest, new Set(["--skip-commands", "--warn-due"]));
    if (bad !== undefined) {
      return { exitCode: 1, stdout: "", stderr: `${bad}\n\n${USAGE}\n` };
    }
    const isMainReleaseCi =
      process.env.GITHUB_REF === "refs/heads/main" &&
      (process.env.GITHUB_EVENT_NAME === "push" ||
        process.env.GITHUB_EVENT_NAME === "workflow_dispatch");
    const warnDue =
      rest.includes("--warn-due") ||
      process.env.STARSHIP_WARN_DUE_SUNSETS === "1" ||
      isMainReleaseCi;
    return runCheck(findRepoRoot(cwd), {
      runCommands: !rest.includes("--skip-commands"),
      warnDue,
    });
  }
  if (command === "dag") {
    const rest = args.slice(1);
    const bad = validateFlags(rest, new Set(["--json", "--mermaid"]));
    if (bad !== undefined || rest.length > 1) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: `${bad ?? "Pass at most one of --json or --mermaid"}\n\n${USAGE}\n`,
      };
    }
    const format: DagFormat =
      rest[0] === "--json" ? "json" : rest[0] === "--mermaid" ? "mermaid" : "text";
    return runDag(findRepoRoot(cwd), format);
  }
  if (command === "explain") {
    const rest = args.slice(1);
    if (rest.length > 1 || rest.some((arg) => arg.startsWith("-"))) {
      return { exitCode: 1, stdout: "", stderr: `Pass at most one rule id\n\n${USAGE}\n` };
    }
    return runExplain(findRepoRoot(cwd), rest[0]);
  }
  if (command === "schemas") {
    const rest = args.slice(1);
    const bad = validateFlags(rest, new Set(["--check"]));
    if (bad !== undefined) {
      return { exitCode: 1, stdout: "", stderr: `${bad}\n\n${USAGE}\n` };
    }
    return runSchemas({ check: rest.includes("--check") });
  }
  if (command === "papercut" && args[1] === "triage") {
    const rest = args.slice(2);
    const bad = validateFlags(rest, new Set());
    if (bad !== undefined) {
      return { exitCode: 1, stdout: "", stderr: `${bad}\n\n${USAGE}\n` };
    }
    return runPapercutTriage(findRepoRoot(cwd));
  }
  if (command === "oracle" && args[1] === "lock") {
    const bad = validateFlags(args.slice(2), new Set());
    if (bad !== undefined) {
      return { exitCode: 1, stdout: "", stderr: `${bad}\n\n${USAGE}\n` };
    }
    return runOracleLock(findRepoRoot(cwd));
  }
  if (command === "init") {
    const rest = args.slice(1);
    const bad = validateFlags(rest, new Set(["--force"]));
    if (bad !== undefined) {
      return { exitCode: 1, stdout: "", stderr: `${bad}\n\n${USAGE}\n` };
    }
    return runInit(cwd, { force: rest.includes("--force") });
  }
  return {
    exitCode: 1,
    stdout: "",
    stderr: `Unknown command: ${args.join(" ")}\n\n${USAGE}\n`,
  };
}
