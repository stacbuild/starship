import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import type { CheckContextOptions } from "../context/index.ts";
import { checkContext, checkProse } from "../context/index.ts";
import type {
  ContextPack,
  CustomRule,
  OraclePack,
  Pack,
  RuleMeta,
  StarshipConfig,
} from "../core/index.ts";
import {
  compilePolicy,
  CORE_RULE_META,
  customRuleMeta,
  formatCliFinding,
  formatRuleExplanation,
  strictOwnershipOf,
} from "../core/index.ts";
import type { DagFinding, DagFormat } from "../dag/index.ts";
import {
  checkDag,
  DAG_RULE_META,
  discoverWorkspaces,
  formatDag,
  loadStarshipConfig,
  STARSHIP_CONFIG_FILE,
  summarizeDag,
} from "../dag/index.ts";
import { EFFECT_RULE_META } from "../effect/index.ts";
import { LINT_RULE_META, PRESET_RULE_META } from "../lint/index.ts";
import { runStarshipLint } from "../lint/runner.ts";
import { ORACLE_RULE_META } from "../oracle/lint.ts";
import type { LockWorkspace, OracleLockOptions } from "../oracle/lock.ts";
import { checkOracleLock, DEFAULT_ORACLE_LOCK_FILE, writeOracleLock } from "../oracle/lock.ts";
import type { OracleIo, StrictOwnership } from "../oracle/runner.ts";
import { ORACLE_USAGE, oracleDocsDir, parseOracleArgs, runOracle } from "../oracle/runner.ts";
import { checkPapercuts, papercutsJsonSchema, triagePapercuts } from "../papercut/index.ts";
import type { Sunset, SunsetsReport } from "../sunset/index.ts";
import { activeSunsets, checkSunsets, sunsetsJsonSchema } from "../sunset/index.ts";
import { Result } from "effect";
import { PACKAGE_ROOT } from "./package-root.ts";
import { linkStarshipSkills } from "./skills.ts";

export type CliResult = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

export type RunCheckOptions = {
  readonly today?: string;
  readonly runCommands?: boolean;
  readonly warnDue?: boolean;
};

export type RunInitOptions = {
  readonly force?: boolean;
};

export type RunDagOptions = {
  readonly today?: string;
  readonly runCommands?: boolean;
};

const SCHEMAS_DIR = join(PACKAGE_ROOT, "schemas");
const TEMPLATES_DIR = join(PACKAGE_ROOT, "templates");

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

const TEMPLATE_TARGETS: ReadonlyArray<{
  readonly dest: string;
  readonly source: string;
  readonly schemaPlaceholder?: string;
  readonly schemaPath?: string;
}> = [
  {
    dest: "sunsets.yaml",
    source: join(TEMPLATES_DIR, "sunsets.yaml"),
    schemaPlaceholder: "__STARSHIP_SUNSETS_SCHEMA__",
    schemaPath: join(SCHEMAS_DIR, "sunsets.schema.json"),
  },
  {
    dest: "papercuts.yaml",
    source: join(TEMPLATES_DIR, "papercuts.yaml"),
    schemaPlaceholder: "__STARSHIP_PAPERCUTS_SCHEMA__",
    schemaPath: join(SCHEMAS_DIR, "papercuts.schema.json"),
  },
  { dest: "starship.config.ts", source: join(TEMPLATES_DIR, "starship.config.ts") },
  { dest: "AGENTS.md", source: join(TEMPLATES_DIR, "AGENTS.md") },
  { dest: "CONTEXT-MAP.md", source: join(TEMPLATES_DIR, "CONTEXT-MAP.md") },
  { dest: "GLOSSARY.md", source: join(TEMPLATES_DIR, "GLOSSARY.md") },
];

export function findRepoRoot(startDir: string): string {
  let current = resolve(startDir);
  while (true) {
    if (
      existsSync(join(current, ".git")) ||
      existsSync(join(current, "sunsets.yaml")) ||
      existsSync(join(current, "papercuts.yaml"))
    ) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      return resolve(startDir);
    }
    current = parent;
  }
}

function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

function relativeSchemaUrl(fromFile: string, schemaPath: string): string {
  const rel = relative(dirname(fromFile), schemaPath).replaceAll("\\", "/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

type MutableSunsetsOptions = {
  today: string;
  runCommands?: boolean;
  warnDue?: boolean;
};

export type DagVerdict = {
  readonly finding: DagFinding;
  readonly level: "fail" | "warn";
  readonly sunset?: string;
  readonly inactive?: { readonly sunset: string; readonly detail: string };
};

function normalizeRepoPath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/+$/, "");
}

function waives(entry: Sunset, finding: DagFinding): boolean {
  const edge = finding.edge;
  return (
    edge !== undefined &&
    (entry.waiveDagEdges ?? []).some(
      (waiver) =>
        normalizeRepoPath(waiver.manifest) === finding.file &&
        waiver.dependency === edge.to &&
        waiver.field === edge.field,
    )
  );
}

export function judgeDagFindings(
  findings: ReadonlyArray<DagFinding>,
  sunsets: SunsetsReport,
): ReadonlyArray<DagVerdict> {
  const active = new Set(activeSunsets(sunsets).map((entry) => entry.id));
  return findings.map((finding) => {
    const matching = sunsets.entries.filter((entry) => waives(entry, finding));
    const waiver = matching.find((entry) => active.has(entry.id));
    if (waiver !== undefined) {
      return { finding, level: "warn", sunset: waiver.id };
    }
    const blocked = matching[0];
    if (blocked === undefined) {
      return { finding, level: "fail" };
    }
    const reason = sunsets.findings.find((item) => item.id === blocked.id && item.level === "fail");
    return {
      finding,
      level: "fail",
      inactive: { sunset: blocked.id, detail: reason?.detail ?? "not active" },
    };
  });
}

function indent(text: string): string {
  return text
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");
}

function dagLines(verdicts: ReadonlyArray<DagVerdict>): ReadonlyArray<string> {
  return verdicts.flatMap((verdict) => {
    const { finding } = verdict;
    if (verdict.sunset !== undefined) {
      return [
        `! dag [${finding.file}] (${finding.rule}): ${finding.detail}`,
        `    sunset:  ${verdict.sunset} (sunsets.yaml)`,
      ];
    }
    return [
      `✗ dag ${indent(formatCliFinding(finding)).trimStart()}`,
      ...(verdict.inactive === undefined
        ? []
        : [
            `    sunset:  ${verdict.inactive.sunset} no longer waives this: ${verdict.inactive.detail}`,
          ]),
    ];
  });
}

function contextPackOf(config: StarshipConfig | undefined): ContextPack | undefined {
  return config?.packs.find((pack: Pack): pack is ContextPack => pack.pack === "context");
}

function oracleLockOf(config: StarshipConfig | undefined): OracleLockOptions | undefined {
  const lock = config?.packs.find((pack: Pack): pack is OraclePack => pack.pack === "oracle")?.lock;
  return lock === undefined
    ? undefined
    : { file: lock.file ?? DEFAULT_ORACLE_LOCK_FILE, exclude: lock.exclude ?? [] };
}

function lockWorkspaces(root: string): ReadonlyArray<LockWorkspace> {
  return discoverWorkspaces(root).workspaces.map(({ name, dir }) => ({ name, dir }));
}

function contextOptions(pack: ContextPack | undefined): CheckContextOptions {
  return {
    agentsMaxLines: pack?.agentsMaxLines,
    contextMapMaxLines: pack?.contextMapMaxLines,
    domainContextMaxLines: pack?.domainContextMaxLines,
  };
}

export function runCheck(root: string, options: RunCheckOptions = {}): CliResult {
  const today = options.today ?? todayIsoDate();
  const sunsetOptions: MutableSunsetsOptions = { today };
  if (options.runCommands !== undefined) {
    sunsetOptions.runCommands = options.runCommands;
  }
  if (options.warnDue !== undefined) {
    sunsetOptions.warnDue = options.warnDue;
  }
  const sunsets = checkSunsets(root, sunsetOptions);
  const papercuts = checkPapercuts(root, { today });
  const config = loadStarshipConfig(root);
  const dag = checkDag(root, Result.getOrUndefined(config));
  const dagVerdicts = judgeDagFindings(dag.findings, sunsets);
  const context = checkContext(
    root,
    dag.policy ?? { workspaces: [] },
    contextOptions(contextPackOf(Result.getOrUndefined(config))),
  );
  const prose = checkProse(root);
  const lock = oracleLockOf(Result.getOrUndefined(config));

  const lines: Array<string> = [];
  let failures = 0;

  if (sunsets.findings.length === 0) {
    lines.push(`✓ sunsets.yaml: ${sunsets.count} active, none due`);
  } else {
    for (const finding of sunsets.findings) {
      const mark = finding.level === "fail" ? "✗" : "!";
      if (finding.level === "fail") {
        failures++;
      }
      lines.push(`${mark} sunset [${finding.id}]: ${finding.detail}`);
      if (finding.owner !== undefined) {
        lines.push(`    owner:   ${finding.owner}`);
      }
      if (finding.reason !== undefined) {
        lines.push(`    reason:  ${finding.reason}`);
      }
      if (finding.remove !== undefined) {
        lines.push(`    remove:  ${finding.remove}`);
      }
      if (finding.handoff !== undefined) {
        lines.push(`    action:  ${finding.handoff}`);
      }
    }
  }

  if (papercuts.findings.length === 0) {
    lines.push(`✓ papercuts.yaml: ${papercuts.count} open, schema valid`);
  } else {
    for (const finding of papercuts.findings) {
      const mark = finding.level === "fail" ? "✗" : "!";
      if (finding.level === "fail") {
        failures++;
      }
      lines.push(`${mark} papercut [${finding.id}]: ${finding.detail}`);
      if (finding.fix !== undefined) {
        lines.push(`    fix:     ${finding.fix}`);
      }
    }
  }

  const dagFailures = dagVerdicts.filter((verdict) => verdict.level === "fail").length;
  failures += dagFailures;
  if (dagFailures === 0) {
    lines.push(`✓ dag: ${summarizeDag(dag)}`);
  }
  lines.push(...dagLines(dagVerdicts));

  if (context.findings.length === 0) {
    lines.push(`✓ context: ${context.checkedFiles.length} file(s) valid`);
  } else {
    for (const finding of context.findings) {
      const mark = finding.level === "fail" ? "✗" : "!";
      if (finding.level === "fail") {
        failures++;
      }
      lines.push(`${mark} context [${finding.file}]: ${finding.detail}`);
      if (finding.fix !== undefined) {
        lines.push(`    fix:     ${finding.fix}`);
      }
    }
  }

  if (prose.findings.length === 0) {
    lines.push(
      `✓ prose: clean across ${prose.scannedFiles} file(s) (${prose.markdownFiles} markdown)`,
    );
  } else {
    for (const finding of prose.findings) {
      failures++;
      lines.push(
        `✗ prose [${finding.file}:${finding.line}] (${finding.rule}): ${finding.detail}`,
        `    fix:     ${finding.fix}`,
      );
    }
  }

  if (lock !== undefined) {
    const checked = checkOracleLock(root, lockWorkspaces(root), lock);
    if (checked.status === "locked") {
      lines.push(`✓ ${checked.file}: ${checked.count} law(s) locked`);
    } else {
      failures++;
      lines.push(`✗ ${checked.message}`);
    }
  }

  return {
    exitCode: failures === 0 ? 0 : 1,
    stdout: `${lines.join("\n")}\n`,
    stderr: "",
  };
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

export function runDag(root: string, format: DagFormat, options: RunDagOptions = {}): CliResult {
  const report = checkDag(root);
  const sunsets = checkSunsets(root, {
    today: options.today ?? todayIsoDate(),
    runCommands: options.runCommands ?? true,
  });
  const verdicts = judgeDagFindings(report.findings, sunsets);
  const failing = verdicts.filter((verdict) => verdict.level === "fail").length;
  return {
    exitCode: failing === 0 ? 0 : 1,
    stdout: formatDag(report, format),
    stderr: verdicts.length === 0 ? "" : `${dagLines(verdicts).join("\n")}\n`,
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

export function runPapercutTriage(root: string, today: string = todayIsoDate()): CliResult {
  const report = checkPapercuts(root, { today });
  const schemaFailures = report.findings.filter((finding) => finding.level === "fail");
  if (schemaFailures.length > 0) {
    const lines = schemaFailures.map((finding) => `✗ ${finding.id}: ${finding.detail}`);
    return { exitCode: 1, stdout: "", stderr: `${lines.join("\n")}\n` };
  }

  if (report.entries.length === 0) {
    return { exitCode: 0, stdout: "No open papercuts.\n", stderr: "" };
  }

  const groups = triagePapercuts(report.entries);
  const lines: Array<string> = [`Open papercuts (${report.entries.length}):`];
  for (const group of groups) {
    lines.push(`\n[${group.area}] (${group.entries.length})`);
    for (const entry of group.entries) {
      lines.push(
        `  - ${entry.id} (${entry.date}) @ ${entry.where}`,
        `    hit: ${entry.hit}`,
        `    fix: ${entry.suggested_fix}`,
      );
    }
  }

  return { exitCode: 0, stdout: `${lines.join("\n")}\n`, stderr: "" };
}

export function runInit(root: string, options: RunInitOptions = {}): CliResult {
  const lines: Array<string> = [];
  for (const template of TEMPLATE_TARGETS) {
    const destPath = join(root, template.dest);
    if (existsSync(destPath) && options.force !== true) {
      lines.push(`- skipped ${template.dest} (already exists; pass --force to overwrite)`);
      continue;
    }
    mkdirSync(dirname(destPath), { recursive: true });
    let content = readFileSync(template.source, "utf8");
    if (template.schemaPlaceholder !== undefined && template.schemaPath !== undefined) {
      content = content.replace(
        template.schemaPlaceholder,
        relativeSchemaUrl(destPath, template.schemaPath),
      );
    }
    writeFileSync(destPath, content);
    lines.push(`✓ created ${template.dest}`);
  }
  lines.push(...linkStarshipSkills(root, options.force === true));
  return { exitCode: 0, stdout: `${lines.join("\n")}\n`, stderr: "" };
}

export function runLint(args: ReadonlyArray<string>, cwd: string): Promise<number> {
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
): Promise<number> {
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
  const strictPackages = oracleStrictPackages(findRepoRoot(cwd));
  if (Result.isFailure(strictPackages)) {
    io.stderr(`starship oracle: ${strictPackages.failure}\n`);
    return 2;
  }
  const result = await runOracle({
    ...parsed.options,
    cwd,
    io,
    strictPackages: strictPackages.success,
  });
  return result.exitCode;
}

const USAGE = [
  "Usage: starship <command>",
  "",
  "Commands:",
  "  check [--skip-commands] [--warn-due]  Verify starship.config.ts, sunsets.yaml, papercuts.yaml, the workspace DAG, prose, and context docs",
  "  dag [--json | --mermaid]              Print the workspace dependency graph and fail on DAG violations",
  "  explain [rule-id]                     Explain why a rule exists and how to fix it; list every rule without an id",
  "  lint [args...]                        Run Oxlint with --type-aware and --doctor verification",
  "  oracle [package...] [options]         Run oracle files through the gap check; fail on failing oracles and gaps",
  "  oracle lock                           Write every oracle law into the lock file; run only with explicit user approval",
  "  schemas [--check]                     Generate (or verify) Starship JSON Schemas from Effect schemas",
  "  papercut triage                       Group open papercuts.yaml entries by area",
  "  init [--force]                        Scaffold starter Starship docs and ledgers, and link Starship's skills into .agents/skills and .claude/skills",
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
