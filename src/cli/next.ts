import { existsSync } from "node:fs";
import { join } from "node:path";
import { Array, Function, Option, Order, Record, Result, Schema } from "effect";
import type {
  FindingCluster,
  FixWay,
  NextFinding,
  NextReport,
  PyramidLayer,
  RepoSignals,
  SetupCandidate,
  StarshipConfig,
} from "../core/index.ts";
import {
  chooseObjective,
  clusterFindings,
  compilePolicy,
  NextOutput,
  NextStep,
  nextRung,
  Objective,
  rungStates,
} from "../core/index.ts";
import { STARSHIP_CONFIG_FILE } from "../dag/index.ts";
import type { OracleIo } from "../oracle/runner.ts";
import type { CheckStep } from "./check-args.ts";
import {
  checkLockOf,
  collectStepReports,
  enabledCheckSteps,
  lockWorkspaces,
} from "./check-reports.ts";
import { findRepoRoot, processIo, ruleSources, runLint, runOracleCommand } from "./commands.ts";
import type { FormatRun } from "./format.ts";
import { checkFormat } from "./format.ts";
import {
  formatFindings,
  lintFindings,
  lintRunFinding,
  lockFindings,
  oracleFindings,
  stepFindings,
  typecheckFindings,
  withGuards,
} from "./next-findings.ts";
import { CLAUDE_FILE } from "./agents-import.ts";
import { formatNextError, formatNextText } from "./objective-text.ts";
import { starshipVersion } from "./package-root.ts";
import { declaresOracle } from "./packs.ts";
import { repoSignals, rootDependencies } from "./repo-signals.ts";
import type { SetupFinding, SetupRuleId } from "./setup.ts";
import { checkSetup, SETUP_RULE_META, todayIsoDate } from "./setup.ts";
import type { ToolRun } from "./tool-reports.ts";
import { decodeLint, decodeOracle, lintReportOf, oracleReportOf } from "./tool-reports.ts";
import type { TypecheckRun } from "./typecheck.ts";
import { checkTypes } from "./typecheck.ts";

export type NextRun = ToolRun;

export type NextCommandDeps = {
  readonly io?: OracleIo;
  readonly checkTypes?: (root: string, config: StarshipConfig) => Promise<TypecheckRun>;
  readonly checkFormat?: (root: string) => Promise<FormatRun>;
  readonly runLintReport?: (root: string) => Promise<NextRun>;
  readonly runOracleReport?: (root: string) => Promise<NextRun>;
  readonly today?: string;
  readonly bunVersion?: string;
};

type NextFlags = { readonly json: boolean; readonly help: boolean };

type Session = {
  readonly root: string;
  readonly today: string;
  readonly bunVersion: string | undefined;
  readonly checkTypes: (root: string, config: StarshipConfig) => Promise<TypecheckRun>;
  readonly checkFormat: (root: string) => Promise<FormatRun>;
  readonly runLintReport: (root: string) => Promise<NextRun>;
  readonly runOracleReport: (root: string) => Promise<NextRun>;
};

type Status = NextReport["status"];

type Remaining = NextReport["remaining"];

const PACKAGE_NAME = "@stacbuild/starship";

const NEXT_FLAGS: ReadonlySet<string> = new Set(["--json", "-h", "--help"]);

const NEXT_USAGE = Array.join(
  [
    "Usage: starship next [--json]",
    "",
    "Print the one objective that moves this repository toward Full Starship: a setup fix, a human",
    "gate, the top-ranked cluster of findings, or the next ladder rung. Exit 0 means Full Starship.",
    "",
    "Options:",
    "  --json      Print one JSON report (NextOutput) instead of text",
    "  -h, --help  Print this usage",
  ],
  "\n",
);

const SYNC_STEPS: ReadonlyArray<CheckStep> = [
  "ledgers",
  "dag",
  "tsconfig",
  "context",
  "prose",
  "deadcode",
  "e2e",
];

const FIRST_LAYERS: ReadonlyArray<PyramidLayer> = ["inputs", "architecture"];

const LINT_LAYERS: ReadonlyArray<PyramidLayer> = ["inputs", "architecture", "static"];

const SETUP_ORDER: ReadonlyArray<string> = ["starship/config", ...Record.keys(SETUP_RULE_META)];

const NOT_ENABLED = "not enabled by starship.config.ts";

const SETUP_COMMANDS: Partial<Record<SetupRuleId, (session: Session) => ReadonlyArray<string>>> = {
  "starship/config": ({ root }) =>
    existsSync(join(root, STARSHIP_CONFIG_FILE))
      ? []
      : [
          ...(rootDependencies(root).includes(PACKAGE_NAME)
            ? []
            : [`bun add --dev --exact ${PACKAGE_NAME}@${starshipVersion()}`]),
          "bunx starship init",
        ],
  "starship/bun-version": () => ["bun upgrade"],
  "starship/skill-copies": () => ["bunx starship init"],
  "starship/claude-md": ({ root }) =>
    existsSync(join(root, CLAUDE_FILE)) ? [] : ["bunx starship init"],
};

function parseNextArgs(args: ReadonlyArray<string>): Result.Result<NextFlags, string> {
  const unknown = Option.getOrUndefined(Array.findFirst(args, (arg) => !NEXT_FLAGS.has(arg)));
  return unknown === undefined
    ? Result.succeed({
        json: args.includes("--json"),
        help: args.includes("-h") || args.includes("--help"),
      })
    : Result.fail(`Unknown argument: ${unknown}`);
}

function setupCandidates(
  findings: ReadonlyArray<SetupFinding>,
  session: Session,
): ReadonlyArray<SetupCandidate> {
  const order: Order.Order<SetupFinding> = Order.make((a, b) => {
    const diff = SETUP_ORDER.indexOf(a.rule) - SETUP_ORDER.indexOf(b.rule);
    return diff < 0 ? -1 : diff > 0 ? 1 : 0;
  });
  return Array.map(Array.sort(findings, order), (finding) => ({
    rule: finding.rule,
    file: finding.file,
    detail: finding.detail,
    blocks: finding.blocks,
    fix: finding.meta.ways[0],
    commands: SETUP_COMMANDS[finding.rule]?.(session) ?? [],
  }));
}

function waysOf(config: StarshipConfig | undefined): (rule: string) => ReadonlyArray<FixWay> {
  const ways = new Map(
    Array.flatMap(ruleSources(config), ({ rules }) =>
      Array.map(rules, (meta): readonly [string, ReadonlyArray<FixWay>] => [meta.id, meta.ways]),
    ),
  );
  return (rule) => ways.get(rule) ?? [];
}

function customRuleIds(config: StarshipConfig): ReadonlyArray<string> {
  return Array.flatMap(config.packs, (pack) =>
    pack.pack === "rules" ? Array.map(pack.rules, ({ id }) => id) : [],
  );
}

function statusOf(objective: Objective): Status {
  return Objective.match(objective, {
    Setup: (): Status => "work",
    HumanGate: (): Status => "gate",
    Cluster: (): Status => "work",
    Rung: (): Status => "work",
    Done: (): Status => "done",
  });
}

type Outcome = {
  readonly objective: Objective;
  readonly remaining: Remaining;
  readonly signals: RepoSignals | undefined;
  readonly config: StarshipConfig | undefined;
  readonly evaluated: ReadonlyArray<CheckStep>;
  readonly reason: string;
};

function reportOf(outcome: Outcome): NextReport {
  const enabled = outcome.config === undefined ? undefined : enabledCheckSteps(outcome.config);
  const rungs =
    outcome.config === undefined || outcome.signals === undefined
      ? { on: [], missing: [], skipped: [] }
      : rungStates(outcome.config, outcome.signals);
  return {
    version: 1,
    status: statusOf(outcome.objective),
    objective: outcome.objective,
    remaining: outcome.remaining,
    rungs,
    evaluated: Array.filter(NextStep.literals, (step) => outcome.evaluated.includes(step)),
    skippedSteps: Array.map(
      Array.filter(NextStep.literals, (step) => !outcome.evaluated.includes(step)),
      (step) => ({
        step,
        reason: enabled === undefined || enabled.has(step) ? outcome.reason : NOT_ENABLED,
      }),
    ),
  };
}

function remainingOf(clusters: ReadonlyArray<FindingCluster>): Remaining {
  return {
    clusters: clusters.length,
    findings: Array.reduce(clusters, 0, (total, cluster) => total + cluster.findings),
  };
}

async function evaluate(session: Session): Promise<Result.Result<NextReport, string>> {
  const { root } = session;
  const setup = checkSetup(root, {
    checkLint: true,
    bunVersion: session.bunVersion,
    today: session.today,
  });
  const config = setup.config;
  const ways = waysOf(config);
  const signalsOf = (budgets: boolean): RepoSignals | undefined =>
    config === undefined ? undefined : repoSignals(root, config, { budgets });
  if (config === undefined || setup.findings.length > 0) {
    return Result.succeed(
      reportOf({
        objective: chooseObjective({
          setup: setupCandidates(setup.findings, session),
          lock: undefined,
          clusters: [],
          rung: undefined,
          waysOf: ways,
        }),
        remaining: { clusters: 0, findings: setup.findings.length },
        signals: signalsOf(false),
        config,
        evaluated: ["setup"],
        reason: "setup failed",
      }),
    );
  }

  const lock = checkLockOf(root, config);
  const evaluated: Array<CheckStep> = lock === undefined ? ["setup"] : ["setup", "lock"];
  if (lock?.status === "differs") {
    const laws = {
      added: Array.map(lock.diff.added, ({ id }) => id),
      changed: Array.map(lock.diff.changed, ({ after }) => after.id),
      removed: Array.map(lock.diff.removed, ({ id }) => id),
    };
    return Result.succeed(
      reportOf({
        objective: chooseObjective({
          setup: [],
          lock: { file: lock.file, laws },
          clusters: [],
          rung: undefined,
          waysOf: ways,
        }),
        remaining: {
          clusters: 0,
          findings: laws.added.length + laws.changed.length + laws.removed.length,
        },
        signals: signalsOf(false),
        config,
        evaluated,
        reason: `${lock.file} differs from the oracle laws`,
      }),
    );
  }

  const enabled = enabledCheckSteps(config);
  const custom = customRuleIds(config);
  const policy = compilePolicy(config, lockWorkspaces(root));
  const sync = Array.filter(SYNC_STEPS, (step) => enabled.has(step));
  evaluated.push(...sync);
  const reports = collectStepReports(root, config, new Set(sync), { today: session.today });
  const found: Array<NextFinding> = [...stepFindings(reports, policy), ...lockFindings(lock)];
  const guards = new Map<string, string>();
  const clustered = (): ReadonlyArray<FindingCluster> =>
    withGuards(clusterFindings(found, custom), guards);
  const stopAt = (
    layers: ReadonlyArray<PyramidLayer>,
    reason: string,
  ): Result.Result<NextReport, string> | undefined => {
    const clusters = clustered();
    return Array.some(clusters, ({ layer }) => layers.includes(layer))
      ? Result.succeed(
          reportOf({
            objective: chooseObjective({
              setup: [],
              lock: undefined,
              clusters,
              rung: undefined,
              waysOf: ways,
            }),
            remaining: remainingOf(clusters),
            signals: signalsOf(false),
            config,
            evaluated,
            reason,
          }),
        )
      : undefined;
  };

  const early = stopAt(FIRST_LAYERS, "an inputs or architecture cluster comes first");
  if (early !== undefined) {
    return early;
  }

  const types = await session.checkTypes(root, config);
  const format = await session.checkFormat(root);
  evaluated.push("typecheck", "format");
  found.push(...typecheckFindings(types, policy), ...formatFindings(format));

  const lintRun = await session.runLintReport(root);
  const lint = decodeLint(lintRun.report);
  if (Result.isFailure(lint)) {
    return Result.fail(lint.failure);
  }
  const fromLint = lintFindings(lint.success, root, policy);
  evaluated.push("lint");
  found.push(...fromLint.findings);
  for (const [key, guard] of fromLint.guards) {
    guards.set(key, guard);
  }
  if (lintRun.exitCode !== 0 && fromLint.findings.length === 0) {
    found.push(lintRunFinding(lintRun.exitCode));
  }
  const afterLint = stopAt(LINT_LAYERS, "a cluster before the specs layer comes first");
  if (afterLint !== undefined) {
    return afterLint;
  }

  if (declaresOracle(config)) {
    const oracleRun = await session.runOracleReport(root);
    const oracle = decodeOracle(oracleRun);
    if (Result.isFailure(oracle)) {
      return Result.fail(oracle.failure);
    }
    evaluated.push("oracle");
    found.push(...oracleFindings(oracle.success, root, policy));
  }

  const clusters = clustered();
  const signals = signalsOf(clusters.length === 0);
  return Result.succeed(
    reportOf({
      objective: chooseObjective({
        setup: [],
        lock: undefined,
        clusters,
        rung:
          clusters.length === 0 && signals !== undefined ? nextRung(config, signals) : undefined,
        waysOf: ways,
      }),
      remaining: remainingOf(clusters),
      signals,
      config,
      evaluated,
      reason: "every enabled step ran",
    }),
  );
}

function encode(output: NextOutput): string {
  const encoded = Schema.encodeResult(NextOutput)(output).pipe(Result.getOrThrow);
  const json = Schema.encodeUnknownResult(Schema.fromJsonString(Schema.Unknown, { space: 2 }))(
    encoded,
  ).pipe(Result.getOrThrow);
  return `${json}\n`;
}

function fail(io: OracleIo, json: boolean, error: string, usage = false): number {
  if (json) {
    io.stdout(encode({ version: 1, status: "error", error }));
  } else {
    io.stderr(
      usage
        ? `${error}\n\n${NEXT_USAGE}\n`
        : formatNextError({ version: 1, status: "error", error }),
    );
  }
  return 2;
}

export const runNextCommand: {
  (cwd: string, deps?: NextCommandDeps): (args: ReadonlyArray<string>) => Promise<number>;
  (args: ReadonlyArray<string>, cwd: string, deps?: NextCommandDeps): Promise<number>;
} = Function.dual(
  (args) => Array.isArray(args[0]),
  async (args: ReadonlyArray<string>, cwd: string, deps: NextCommandDeps = {}): Promise<number> => {
    const io = deps.io ?? processIo;
    const parsed = parseNextArgs(args);
    if (Result.isFailure(parsed)) {
      return fail(io, args.includes("--json"), parsed.failure, true);
    }
    const { json, help } = parsed.success;
    if (help) {
      io.stdout(`${NEXT_USAGE}\n`);
      return 0;
    }
    try {
      const result = await evaluate({
        root: findRepoRoot(cwd),
        today: deps.today ?? todayIsoDate(),
        bunVersion: deps.bunVersion,
        checkTypes: deps.checkTypes ?? checkTypes,
        checkFormat: deps.checkFormat ?? checkFormat,
        runLintReport: deps.runLintReport ?? ((root) => lintReportOf(runLint, root)),
        runOracleReport:
          deps.runOracleReport ?? ((root) => oracleReportOf(runOracleCommand, [], root, io.stderr)),
      });
      if (Result.isFailure(result)) {
        return fail(io, json, result.failure);
      }
      const report = result.success;
      io.stdout(json ? encode(report) : formatNextText(report));
      return report.status === "done" ? 0 : 1;
    } catch (error) {
      return fail(io, json, error instanceof Error ? error.message : String(error));
    }
  },
);
