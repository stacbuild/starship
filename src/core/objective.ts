import { Array, Array as Arr, Function, Option, Order, Record, Schema, String } from "effect";
import { RungId } from "./ladder.ts";
import type { RungObjectiveInput } from "./ladder.ts";
import { FixWay, StarshipKind } from "./schema.ts";

export const PyramidLayer = Schema.Literals([
  "inputs",
  "architecture",
  "static",
  "specs",
  "context",
]);

export type PyramidLayer = typeof PyramidLayer.Type;

export const FixClass = Schema.Literals(["blocking", "structural", "local", "cosmetic"]);

export type FixClass = typeof FixClass.Type;

export const NextStep = Schema.Literals([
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
  "oracle",
]);

export type NextStep = typeof NextStep.Type;

export const SetupBlocks = Schema.Literals(["all", "lint", "oracle", "none"]);

export type SetupBlocks = typeof SetupBlocks.Type;

const Command = Schema.NonEmptyString;

const ClusterScope = Schema.Struct({
  workspace: Schema.optionalKey(Schema.String),
  kind: Schema.optionalKey(StarshipKind),
  file: Schema.optionalKey(Schema.String),
});

export type ClusterScope = typeof ClusterScope.Type;

const ClusterFile = Schema.Struct({ file: Schema.String, findings: Schema.Int });

export type ClusterFile = typeof ClusterFile.Type;

const ClusterSample = Schema.Struct({
  file: Schema.optionalKey(Schema.String),
  line: Schema.optionalKey(Schema.Int),
  message: Schema.String,
});

export type ClusterSample = typeof ClusterSample.Type;

const ClusterOmitted = Schema.Struct({ files: Schema.Int, samples: Schema.Int });

const LawIds = Schema.Struct({
  added: Schema.Array(Schema.String),
  changed: Schema.Array(Schema.String),
  removed: Schema.Array(Schema.String),
});

export type LawIds = typeof LawIds.Type;

const RungConfig = Schema.Struct({
  file: Schema.Literal("starship.config.ts"),
  at: Schema.Literals(["packs", "pack-options", "workspaces"]),
  target: Schema.optionalKey(Schema.String),
  snippet: Schema.String,
});

export type RungConfig = typeof RungConfig.Type;

export const Objective = Schema.TaggedUnion({
  Setup: {
    rule: Schema.String,
    file: Schema.String,
    detail: Schema.String,
    blocks: SetupBlocks,
    fix: FixWay,
    commands: Schema.Array(Command),
    verify: Command,
  },
  HumanGate: {
    gate: Schema.Literals(["oracle-lock", "person-only"]),
    detail: Schema.String,
    ask: Schema.String,
    never: Schema.Array(Schema.String),
    laws: Schema.optionalKey(LawIds),
    rule: Schema.optionalKey(Schema.String),
    files: Schema.String.pipe(Schema.Array, Schema.optionalKey),
    resume: Command,
  },
  Cluster: {
    step: NextStep,
    layer: PyramidLayer,
    fixClass: FixClass,
    rule: Schema.String,
    scope: ClusterScope,
    findings: Schema.Int,
    files: Schema.Array(ClusterFile),
    samples: Schema.Array(ClusterSample),
    omitted: ClusterOmitted,
    fix: Schema.optionalKey(FixWay),
    guard: Schema.optionalKey(Schema.String),
    explain: Schema.optionalKey(Command),
    verify: Command,
  },
  Rung: {
    rung: RungId,
    layer: PyramidLayer,
    why: Schema.String,
    config: Schema.optionalKey(RungConfig),
    install: Schema.optionalKey(Command),
    skill: Schema.String,
    verify: Command,
  },
  Done: {},
});

export type Objective = typeof Objective.Type;

const RungStateReport = Schema.Struct({
  on: Schema.Array(RungId),
  missing: Schema.Array(RungId),
  skipped: Schema.Array(Schema.Struct({ rung: RungId, reason: Schema.String })),
});

export const NextReport = Schema.Struct({
  version: Schema.Literal(1),
  status: Schema.Literals(["work", "gate", "done"]),
  objective: Objective,
  remaining: Schema.Struct({ clusters: Schema.Int, findings: Schema.Int }),
  rungs: RungStateReport,
  evaluated: Schema.Array(NextStep),
  skippedSteps: Schema.Array(Schema.Struct({ step: NextStep, reason: Schema.String })),
});

export type NextReport = typeof NextReport.Type;

export const NextError = Schema.Struct({
  version: Schema.Literal(1),
  status: Schema.Literal("error"),
  error: Schema.String,
});

export type NextError = typeof NextError.Type;

export const NextOutput = Schema.Union([NextReport, NextError]);

export type NextOutput = typeof NextOutput.Type;

export const NEXT_RULES = {
  ledgerSchema: "starship/ledger-schema",
  lockInvalid: "starship/lock-invalid",
  lintRun: "starship/lint-run",
  typeError: "starship/type-error",
  typecheckRun: "starship/typecheck-run",
  unformatted: "starship/unformatted",
  sunset: "starship/sunset",
  context: "starship/context",
  oracleFailure: "oracle/failure",
  oracleProblem: "oracle/problem",
  oracleGap: "oracle/gap",
  oracleUnowned: "oracle/unowned",
} as const;

export type RuleClass = { readonly layer: PyramidLayer; readonly fixClass: FixClass };

const RULE_CLASSES: ReadonlyArray<RuleClass & { readonly rules: ReadonlyArray<string> }> = [
  {
    layer: "inputs",
    fixClass: "blocking",
    rules: [NEXT_RULES.ledgerSchema, NEXT_RULES.lockInvalid],
  },
  {
    layer: "architecture",
    fixClass: "structural",
    rules: [
      "starship/config",
      "starship/workspace-manifest",
      "starship/duplicate-name",
      "starship/unknown-dependency",
      "starship/undeclared-workspace",
      "starship/stale-workspace",
      "starship/unused-glob",
      "starship/ambiguous-glob",
      "starship/features-from",
      "starship/ui-server-paths",
      "starship/cycle",
      "starship/kind-matrix",
      "starship/domain-vendor-isolation",
      "starship/tooling-no-prod-import",
      "starship/ui-browser-boundary",
      "starship/wire-isolation",
      "starship/shared-browser-safe",
      "starship/domain-no-fetch",
      "starship/db-owner-required",
      "starship/db-slice-isolation",
      "starship/db-unique-owner",
      "starship/db-missing-export",
      "starship/db-runtime-subpath",
      "starship/db-no-orm-in-shells",
      "starship/import-zone",
      "starship/allowed-paths",
      "starship/boundary-imports",
      "starship/external-imports",
      "starship/no-ambient-env",
      "starship/no-quarantined-imports",
      "starship/shadowed-zone",
      "starship/io-imports",
      "starship/schema-module-only",
      "starship/adapter-io",
      "starship/driver-io",
      "starship/page-script-isolation",
      "starship/no-test-imports",
      "starship/require-parser-tests",
      "starship/require-read-tests",
      "starship/require-schema-tests",
      "starship/e2e-no-internal-imports",
      "starship/e2e-no-playwright",
      "starship/retired-lint-rule",
      "starship-effect/no-effect-run",
      "starship-effect/no-service-constructor-imports",
      "starship-effect/no-vendor-transport",
      "starship-effect/no-ambient-time-or-random",
      "starship-effect/no-raw-crypto",
      "starship-effect/no-raw-fetch",
      "starship-effect/prefer-effect-stdlib",
      "starship-effect/no-http-api-below-shell",
      "starship-effect/domain-core-imports",
      "starship-effect/no-domain-mutable-state",
      "starship-effect/immutable-domain-signatures",
      "starship-effect/compose-domain-layers",
      "starship/shared-single-consumer",
    ],
  },
  {
    layer: "static",
    fixClass: "blocking",
    rules: [NEXT_RULES.lintRun, NEXT_RULES.typeError, NEXT_RULES.typecheckRun],
  },
  { layer: "static", fixClass: "cosmetic", rules: [NEXT_RULES.unformatted] },
  {
    layer: "static",
    fixClass: "structural",
    rules: [
      "starship/file-size",
      "starship/thin-shell",
      "starship/no-pure-modules-in-shell",
      "max-depth",
      "max-lines-per-function",
      "starship/max-lines-per-function",
      "starship/adapter-branches",
      "starship/no-junk-drawer-files",
      "starship/tsconfig-missing",
      "starship/tsconfig-unresolved",
      "starship/tsconfig-floor",
      "starship/tsconfig-effect-plugin",
      "starship/dead-file",
      "starship/unused-export",
      "starship-effect/one-http-api-group",
      "starship-effect/prefer-inferred-service",
      "starship-effect/no-error-in-success-channel",
    ],
  },
  {
    layer: "specs",
    fixClass: "blocking",
    rules: [NEXT_RULES.oracleFailure, NEXT_RULES.oracleProblem],
  },
  {
    layer: "specs",
    fixClass: "structural",
    rules: [
      NEXT_RULES.oracleGap,
      NEXT_RULES.oracleUnowned,
      "starship/e2e-uncovered",
      "starship/e2e-stale-exempt",
    ],
  },
  {
    layer: "specs",
    fixClass: "local",
    rules: ["oracle/no-declaration-only-law", "oracle/no-readme-authority", "oracle/law-feature"],
  },
  { layer: "context", fixClass: "structural", rules: [NEXT_RULES.sunset] },
  {
    layer: "context",
    fixClass: "cosmetic",
    rules: [
      NEXT_RULES.context,
      "starship/allowed-markdown",
      "starship/glossary-redefinition",
      "starship/no-em-dash",
      "starship/ai-hype-vocab",
      "starship/chat-residue",
      "starship/copula-inflation",
      "starship/negative-parallelism",
      "starship/placeholder-residue",
      "starship/throat-clearing",
      "starship/trailing-analysis",
      "starship/no-prose-comments",
    ],
  },
];

export const classifyRule: {
  (custom: ReadonlyArray<string>): (rule: string) => RuleClass;
  (rule: string, custom: ReadonlyArray<string>): RuleClass;
} = Function.dual(2, (rule: string, custom: ReadonlyArray<string>): RuleClass => {
  const listed = Option.getOrUndefined(
    Array.findFirst(RULE_CLASSES, (entry) => entry.rules.includes(rule)),
  );
  return listed !== undefined
    ? { layer: listed.layer, fixClass: listed.fixClass }
    : custom.includes(rule)
      ? { layer: "architecture", fixClass: "structural" }
      : String.startsWith("oracle/")(rule)
        ? { layer: "specs", fixClass: "local" }
        : { layer: "static", fixClass: "local" };
});

export type NextFinding = {
  readonly step: NextStep;
  readonly rule: string;
  readonly group: string;
  readonly scope: { readonly workspace?: string; readonly kind?: StarshipKind };
  readonly sample: ClusterSample;
};

export type FindingCluster = {
  readonly key: string;
  readonly step: NextStep;
  readonly rule: string;
  readonly layer: PyramidLayer;
  readonly fixClass: FixClass;
  readonly scope: ClusterScope;
  readonly findings: number;
  readonly files: ReadonlyArray<ClusterFile>;
  readonly samples: ReadonlyArray<ClusterSample>;
  readonly omitted: { readonly files: number; readonly samples: number };
  readonly guard?: string;
};

const MAX_FILES = 5;

const MAX_SAMPLES = 10;

const clusterFileOrder: Order.Order<ClusterFile> = Order.combine(
  Order.mapInput(Order.flip(Order.Number), (item: ClusterFile) => item.findings),
  Order.mapInput(Order.String, (item: ClusterFile) => item.file),
);

function clusterOf(
  key: string,
  members: readonly [NextFinding, ...Array<NextFinding>],
  custom: ReadonlyArray<string>,
): FindingCluster {
  const [first] = members;
  const files = Array.sort(
    Array.map(
      Record.toEntries(
        Arr.groupBy(
          Array.flatMap(members, ({ sample }) => (sample.file === undefined ? [] : [sample.file])),
          (file) => file,
        ),
      ),
      ([file, hits]) => ({ file, findings: hits.length }),
    ),
    clusterFileOrder,
  );
  const [only, ...others] = files;
  return {
    key,
    step: first.step,
    rule: first.rule,
    ...classifyRule(first.rule, custom),
    scope:
      only !== undefined && others.length === 0 ? { ...first.scope, file: only.file } : first.scope,
    findings: members.length,
    files: files.slice(0, MAX_FILES),
    samples: Array.map(members.slice(0, MAX_SAMPLES), ({ sample }) => sample),
    omitted: {
      files: Math.max(0, files.length - MAX_FILES),
      samples: Math.max(0, members.length - MAX_SAMPLES),
    },
  };
}

export const clusterFindings: {
  (
    custom: ReadonlyArray<string>,
  ): (findings: ReadonlyArray<NextFinding>) => ReadonlyArray<FindingCluster>;
  (
    findings: ReadonlyArray<NextFinding>,
    custom: ReadonlyArray<string>,
  ): ReadonlyArray<FindingCluster>;
} = Function.dual(
  2,
  (
    findings: ReadonlyArray<NextFinding>,
    custom: ReadonlyArray<string>,
  ): ReadonlyArray<FindingCluster> =>
    Array.map(
      Record.toEntries(Arr.groupBy(findings, (finding) => `${finding.rule}|${finding.group}`)),
      ([key, members]) => clusterOf(key, members, custom),
    ),
);

const KIND_RANK: Readonly<Record<StarshipKind | "none", number>> = {
  shared: 0,
  platform: 1,
  domain: 2,
  vendor: 2,
  service: 3,
  ui: 3,
  tooling: 4,
  none: 5,
};

const clusterOrder: Order.Order<FindingCluster> = Order.combineAll([
  Order.mapInput(Order.Number, (cluster: FindingCluster) =>
    PyramidLayer.literals.indexOf(cluster.layer),
  ),
  Order.mapInput(Order.Number, (cluster: FindingCluster) =>
    FixClass.literals.indexOf(cluster.fixClass),
  ),
  Order.mapInput(
    Order.Number,
    (cluster: FindingCluster) => KIND_RANK[cluster.scope.kind ?? "none"],
  ),
  Order.mapInput(Order.flip(Order.Number), (cluster: FindingCluster) => cluster.findings),
  Order.mapInput(Order.String, (cluster: FindingCluster) => cluster.rule),
  Order.mapInput(Order.String, (cluster: FindingCluster) => cluster.key),
]);

export function rankClusters(
  clusters: ReadonlyArray<FindingCluster>,
): ReadonlyArray<FindingCluster> {
  return Array.sort(clusters, clusterOrder);
}

export type SetupCandidate = {
  readonly rule: string;
  readonly file: string;
  readonly detail: string;
  readonly blocks: SetupBlocks;
  readonly fix: FixWay;
  readonly commands: ReadonlyArray<string>;
};

export type LockGateInput = { readonly file: string; readonly laws: LawIds };

export type ChooseObjectiveInput = {
  readonly setup: ReadonlyArray<SetupCandidate>;
  readonly lock: LockGateInput | undefined;
  readonly clusters: ReadonlyArray<FindingCluster>;
  readonly rung: RungObjectiveInput | undefined;
  readonly waysOf: (rule: string) => ReadonlyArray<FixWay>;
};

const NEXT_COMMAND = "starship next";

function lockGate({ file, laws }: LockGateInput): Objective {
  return Objective.cases.HumanGate.make({
    gate: "oracle-lock",
    detail: `${file} differs from the laws in the oracle files: ${laws.added.length} added, ${laws.changed.length} changed, ${laws.removed.length} removed`,
    ask: "Print bunx starship laws --diff verbatim and ask a human to approve it. Once approved, run bunx starship oracle lock yourself.",
    never: [`edit ${file}`, "run starship oracle lock before a human approves"],
    laws,
    resume: NEXT_COMMAND,
  });
}

function verifyOf({ step, files, scope }: FindingCluster): string {
  return step === "lint"
    ? Array.join(["starship lint", ...Array.map(files, ({ file }) => file)], " ")
    : step === "oracle"
      ? Array.join(
          ["starship oracle", ...(scope.workspace === undefined ? [] : [scope.workspace])],
          " ",
        )
      : `starship check --only ${step}`;
}

function personGate(cluster: FindingCluster, ways: ReadonlyArray<FixWay>): Objective {
  return Objective.cases.HumanGate.make({
    gate: "person-only",
    detail: `${cluster.rule} has ${cluster.findings} finding(s) that only a person can fix`,
    ask: Array.join(
      Array.map(ways, ({ text }) => text),
      " ",
    ),
    never: [`disable ${cluster.rule}`, `waive ${cluster.rule} without its owner`],
    rule: cluster.rule,
    files: Array.map(cluster.files, ({ file }) => file),
    resume: NEXT_COMMAND,
  });
}

function clusterObjective(cluster: FindingCluster, ways: ReadonlyArray<FixWay>): Objective {
  const fix = Option.getOrUndefined(Array.findFirst(ways, (way) => way.safety !== "person"));
  const verify = verifyOf(cluster);
  return fix !== undefined
    ? Objective.cases.Cluster.make({
        ...cluster,
        fix,
        explain: `starship explain ${cluster.rule}`,
        verify,
      })
    : ways.length > 0
      ? personGate(cluster, ways)
      : Objective.cases.Cluster.make({ ...cluster, verify });
}

export function chooseObjective(input: ChooseObjectiveInput): Objective {
  const [setup] = Array.flatMap(SetupBlocks.literals, (blocks) =>
    Array.filter(input.setup, (candidate) => candidate.blocks === blocks),
  );
  const [top] = rankClusters(input.clusters);
  return setup !== undefined
    ? Objective.cases.Setup.make({ ...setup, verify: "starship check --only setup" })
    : input.lock !== undefined
      ? lockGate(input.lock)
      : top !== undefined
        ? clusterObjective(top, input.waysOf(top.rule))
        : input.rung !== undefined
          ? Objective.cases.Rung.make(input.rung)
          : Objective.cases.Done.make({});
}
