import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import type { Observation, OracleLaw } from "@stacbuild/starship/oracle";
import { Array, Option, Order, Result, Schema, String } from "effect";
import type { RepoSignals, RungId, RungObjectiveInput, RungStates } from "./ladder.ts";
import type {
  FindingCluster,
  FixClass,
  LockGateInput,
  NextError,
  NextFinding,
  NextOutput,
  NextReport,
  NextStep,
  Objective,
  PyramidLayer,
  RungConfig,
  SetupBlocks,
  SetupCandidate,
} from "./objective.ts";
import type { OraclePack, Pack } from "./packs.ts";
import type { FixSafety, FixWay, StarshipKind } from "./schema.ts";
import { Starship } from "./starship.ts";
import type { StarshipConfig } from "./starship.ts";

const ORDER_LAW = {
  statement: Array.join(
    [
      "The next command picks the first that applies:",
      "- The setup fix that blocks most: all, lint, oracle, none. Ties keep input order.",
      "- A person's approval, when the oracle lock differs.",
      "- The top cluster, or a person's decision without a safe or care fix.",
      "- The next rung, else done.",
      "Clusters rank by layer, fix class, kind, most findings, rule id, then key.",
      "- Layers: inputs, architecture, static, specs, context.",
      "- Fix classes: blocking, structural, local, cosmetic.",
      "- Kinds: shared, platform, domain or vendor, service or ui, tooling, none.",
      "Every rule has a layer and a fix class.",
      "A cluster groups findings by rule and group.",
      "It keeps 10 samples and 5 files, most findings then path, and counts the rest.",
      "Only valid output survives a JSON round trip.",
    ],
    "\n",
  ),
  authority:
    "Starship M5 blueprint (#34), sections Evaluation, Cluster key, caps, ranking, and JSON schema, with the classification table extended to the M2 and M3 rules; starship#48, items 3 to 5 (service and ui kinds and the thin-shell rules); starship#225 (the parser test rule).",
  limits:
    "Findings come from a fourteen-rule pool that spans every layer and fix class, five groups, three workspaces, and eight files; classifyRule is judged on every listed id plus custom, oracle, and upstream samples; setup, lock, and rung inputs come from small fixed shapes; a malformed output has one wrong version, config file, rung, step, or law id.",
} satisfies OracleLaw;

const THREW = "threw";

const attempt = <A>(run: () => A): A | typeof THREW => {
  try {
    return run();
  } catch {
    return THREW;
  }
};

const observed = (
  observations: ReadonlyArray<Observation>,
  checkpoint: string,
): Observation | undefined =>
  Option.getOrUndefined(
    Array.findFirst(observations, (observation) => observation.checkpoint === checkpoint),
  );

type Draft<T> = { -readonly [Key in keyof T]: T[Key] };

const importObjectives = () => import("./objective.ts");

type Objectives = Awaited<ReturnType<typeof importObjectives>>;

const loaded = async <A>(load: () => Promise<A>): Promise<A | typeof THREW> => {
  try {
    return await load();
  } catch {
    return THREW;
  }
};

const objectives = await loaded(importObjectives);

const ladder = await loaded(() => import("./ladder.ts"));

const pick = <A>(items: ReadonlyArray<A>, index: number): A => {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`no item at ${index}`);
  }
  return item;
};

const range = (count: number): ReadonlyArray<number> =>
  globalThis.Array.from({ length: count }, (_, i) => i);

const LAYERS: ReadonlyArray<PyramidLayer> = [
  "inputs",
  "architecture",
  "static",
  "specs",
  "context",
];

const CLASSES: ReadonlyArray<FixClass> = ["blocking", "structural", "local", "cosmetic"];

const KIND_TIERS: ReadonlyArray<ReadonlyArray<StarshipKind | undefined>> = [
  ["shared"],
  ["platform"],
  ["domain", "vendor"],
  ["service", "ui"],
  ["tooling"],
  [undefined],
];

const CLASS_TABLE: ReadonlyArray<readonly [PyramidLayer, FixClass, ReadonlyArray<string>]> = [
  ["inputs", "blocking", ["starship/ledger-schema", "starship/lock-invalid"]],
  [
    "architecture",
    "structural",
    [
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
  ],
  ["static", "blocking", ["starship/lint-run", "starship/type-error", "starship/typecheck-run"]],
  ["static", "cosmetic", ["starship/unformatted"]],
  [
    "static",
    "structural",
    [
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
  ],
  ["specs", "blocking", ["oracle/failure", "oracle/problem"]],
  [
    "specs",
    "structural",
    ["oracle/gap", "oracle/unowned", "starship/e2e-uncovered", "starship/e2e-stale-exempt"],
  ],
  [
    "specs",
    "local",
    ["oracle/no-declaration-only-law", "oracle/no-readme-authority", "oracle/law-feature"],
  ],
  ["context", "structural", ["starship/sunset"]],
  [
    "context",
    "cosmetic",
    [
      "starship/context",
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
  ],
];

type RuleClassView = { readonly layer: PyramidLayer; readonly fixClass: FixClass };

const LISTED_CLASSES: ReadonlyMap<string, RuleClassView> = new Map(
  Array.flatMap(CLASS_TABLE, ([layer, fixClass, ids]) =>
    Array.map(ids, (id): readonly [string, RuleClassView] => [id, { layer, fixClass }]),
  ),
);

const CUSTOM_IDS: ReadonlyArray<string> = ["acme/no-a", "acme/no-b", "oracle/acme-ban"];

const CLASSIFIED: ReadonlyArray<string> = [
  ...LISTED_CLASSES.keys(),
  ...CUSTOM_IDS,
  "oracle/require-oracle-tests",
  "oracle/pure-model",
  "typescript/no-explicit-any",
  "no-console",
  "starship/no-module-mock",
];

const classOf = (rule: string, custom: ReadonlyArray<string>): RuleClassView =>
  LISTED_CLASSES.get(rule) ??
  (custom.includes(rule)
    ? { layer: "architecture", fixClass: "structural" }
    : { layer: String.startsWith("oracle/")(rule) ? "specs" : "static", fixClass: "local" });

const FINDING_RULES: ReadonlyArray<string> = [
  "starship/ledger-schema",
  "starship/kind-matrix",
  "starship/import-zone",
  "starship/lint-run",
  "starship/file-size",
  "typescript/no-explicit-any",
  "acme/no-a",
  "oracle/failure",
  "oracle/gap",
  "oracle/pure-model",
  "starship/sunset",
  "starship/no-em-dash",
  "jsdoc/require-param",
  "jsdoc/require-param-type",
];

const PREFIXED_RULE = FINDING_RULES.indexOf("jsdoc/require-param");

const STEPS: ReadonlyArray<NextStep> = [
  "setup",
  "ledgers",
  "dag",
  "tsconfig",
  "context",
  "prose",
  "deadcode",
  "e2e",
  "lock",
  "lint",
  "oracle",
  "typecheck",
  "format",
];

const KINDS: ReadonlyArray<StarshipKind> = [
  "shared",
  "platform",
  "domain",
  "vendor",
  "service",
  "ui",
  "tooling",
];

const FINDING_WORKSPACES: ReadonlyArray<string> = ["@acme/a", "@acme/b", "@acme/c"];

const FILES: ReadonlyArray<string> = [
  "src/a.ts",
  "src/b.ts",
  "src/c.ts",
  "src/d.ts",
  "src/e.ts",
  "src/f.ts",
  "src/g.ts",
  "src/h.ts",
];

const SAFETIES: ReadonlyArray<FixSafety> = ["safe", "care", "person"];

const SETUP_RULES: ReadonlyArray<string> = [
  "starship/config",
  "starship/bun-version",
  "starship/oracle-peers",
];

const BLOCKS: ReadonlyArray<SetupBlocks> = ["all", "lint", "oracle", "none"];

const BLOCK_RANK: Readonly<Record<SetupBlocks, number>> = { all: 0, lint: 1, oracle: 2, none: 3 };

const SETUP_COMMANDS: ReadonlyArray<string> = ["bunx starship init", "bun upgrade"];

const RUNG_INPUTS: ReadonlyArray<RungObjectiveInput> = [
  {
    rung: "sunsets",
    layer: "inputs",
    why: "Record every exception first.",
    config: { file: "starship.config.ts", at: "packs", snippet: "Starship.sunsets()," },
    skill: "sunsets",
    verify: "starship check --only ledgers",
  },
  {
    rung: "oracle-lock",
    layer: "specs",
    why: "Lock the reviewed laws.",
    config: {
      file: "starship.config.ts",
      at: "pack-options",
      target: "oracle",
      snippet: "lock: {},",
    },
    install: "bun add --dev --exact fast-check@4.11.0",
    skill: "oracles-review",
    verify: "starship check --only lock",
  },
  {
    rung: "oracle-first-law",
    layer: "specs",
    why: "Write the first law.",
    skill: "oracles-explore",
    verify: "starship oracle",
  },
];

type FindingPlan = {
  readonly step: number;
  readonly rule: number;
  readonly group: number;
  readonly workspace: number;
  readonly kind: number;
  readonly file: number;
  readonly line: number;
  readonly message: number;
};

type SetupPlan = { readonly rule: number; readonly blocks: number; readonly commands: number };

type LockPlan = { readonly added: number; readonly changed: number; readonly removed: number };

type OrderHistory = {
  readonly setup: ReadonlyArray<SetupPlan>;
  readonly lock: LockPlan | null;
  readonly findings: ReadonlyArray<FindingPlan>;
  readonly custom: ReadonlyArray<boolean>;
  readonly ways: ReadonlyArray<ReadonlyArray<number>>;
  readonly guarded: ReadonlyArray<boolean>;
  readonly rung: number;
};

type OrderPlan = {
  readonly setup: ReadonlyArray<SetupCandidate>;
  readonly lock: LockGateInput | undefined;
  readonly findings: ReadonlyArray<NextFinding>;
  readonly custom: ReadonlyArray<string>;
  readonly ways: ReadonlyMap<string, ReadonlyArray<FixWay>>;
  readonly guarded: ReadonlyArray<string>;
  readonly rung: RungObjectiveInput | undefined;
};

const setupOf = (plan: SetupPlan, index: number): SetupCandidate => ({
  rule: pick(SETUP_RULES, plan.rule),
  file: `setup-${index}.json`,
  detail: `setup problem ${index}`,
  blocks: pick(BLOCKS, plan.blocks),
  fix: { safety: index % 2 === 0 ? "safe" : "care", text: `setup fix ${index}` },
  commands: SETUP_COMMANDS.slice(0, plan.commands),
});

const findingOf = (plan: FindingPlan): NextFinding => {
  const workspace = FINDING_WORKSPACES[plan.workspace];
  const kind = KINDS[plan.kind];
  const file = FILES[plan.file];
  const scope: Draft<NextFinding["scope"]> = {};
  const sample: Draft<NextFinding["sample"]> = { message: `message ${plan.message}` };
  if (workspace !== undefined) {
    scope.workspace = workspace;
  }
  if (kind !== undefined) {
    scope.kind = kind;
  }
  if (file !== undefined) {
    sample.file = file;
  }
  if (plan.line !== 0) {
    sample.line = plan.line * 10;
  }
  return {
    step: pick(STEPS, plan.step),
    rule: pick(FINDING_RULES, plan.rule),
    group: `g${plan.group}`,
    scope,
    sample,
  };
};

const resolveOrder = (history: OrderHistory): OrderPlan => ({
  setup: Array.map(history.setup, setupOf),
  lock:
    history.lock === null
      ? undefined
      : {
          file: "oracles.lock",
          laws: {
            added: Array.map(range(history.lock.added), (i) => `added-law-${i}`),
            changed: Array.map(range(history.lock.changed), (i) => `changed-law-${i}`),
            removed: Array.map(range(history.lock.removed), (i) => `removed-law-${i}`),
          },
        },
  findings: Array.map(history.findings, findingOf),
  custom: Array.filter(CUSTOM_IDS, (_, index) => history.custom[index] === true),
  ways: new Map(
    Array.map(FINDING_RULES, (rule, index): readonly [string, ReadonlyArray<FixWay>] => [
      rule,
      Array.map(history.ways[index] ?? [], (safety, n) => ({
        safety: pick(SAFETIES, safety),
        text: `${rule} way ${n}`,
      })),
    ]),
  ),
  guarded: Array.filter(FINDING_RULES, (_, index) => history.guarded[index] === true),
  rung: history.rung === 0 ? undefined : pick(RUNG_INPUTS, history.rung - 1),
});

const guardOf = (rule: string): string => `oracles guard ${rule}`;

const keyOf = (finding: NextFinding): string => `${finding.rule}|${finding.group}`;

const byCountThenPath = (
  a: { readonly file: string; readonly findings: number },
  b: { readonly file: string; readonly findings: number },
): number => (a.findings === b.findings ? (a.file < b.file ? -1 : 1) : b.findings - a.findings);

const modelCluster = (plan: OrderPlan, key: string): FindingCluster => {
  const members = Array.filter(plan.findings, (finding) => keyOf(finding) === key);
  const first = pick(members, 0);
  const files = Array.sort(
    Array.map(
      [
        ...new Set(
          Array.flatMap(members, ({ sample }) => (sample.file === undefined ? [] : [sample.file])),
        ),
      ],
      (file) => ({
        file,
        findings: Array.filter(members, ({ sample }) => sample.file === file).length,
      }),
    ),
    Order.make<{ readonly file: string; readonly findings: number }>((left, right) => {
      const diff = byCountThenPath(left, right);
      return diff < 0 ? -1 : diff > 0 ? 1 : 0;
    }),
  );
  return {
    key,
    step: first.step,
    rule: first.rule,
    ...classOf(first.rule, plan.custom),
    scope: files.length === 1 ? { ...first.scope, file: pick(files, 0).file } : first.scope,
    findings: members.length,
    files: files.slice(0, 5),
    samples: Array.map(members.slice(0, 10), ({ sample }) => sample),
    omitted: { files: Math.max(0, files.length - 5), samples: Math.max(0, members.length - 10) },
  };
};

type RankTuple = readonly [number, number, number, number, string, string];

const tupleOf = (cluster: FindingCluster): RankTuple => [
  LAYERS.indexOf(cluster.layer),
  CLASSES.indexOf(cluster.fixClass),
  Option.getOrElse(
    Array.findFirstIndex(KIND_TIERS, (tier) => tier.includes(cluster.scope.kind)),
    () => -1,
  ),
  -cluster.findings,
  cluster.rule,
  cluster.key,
];

const firstDifference = (a: RankTuple, b: RankTuple): number =>
  Option.getOrElse(
    Array.findFirstIndex(a, (value, index) => value !== b[index]),
    () => -1,
  );

const compareTuples = (a: RankTuple, b: RankTuple): number => {
  const index = firstDifference(a, b);
  const left = a[index];
  const right = b[index];
  return left === undefined || right === undefined ? 0 : left < right ? -1 : 1;
};

const verifyModel = (cluster: FindingCluster): string =>
  cluster.step === "lint"
    ? Array.join(["starship", "lint", ...Array.map(cluster.files, ({ file }) => file)], " ")
    : cluster.step === "oracle"
      ? cluster.scope.workspace === undefined
        ? "starship oracle"
        : `starship oracle ${cluster.scope.workspace}`
      : `starship check --only ${cluster.step}`;

type Stage = "setup" | "lock" | "cluster" | "person" | "rung" | "done";

type Choice = { readonly stage: Stage; readonly objective: Objective };

const lockChoice = ({ file, laws }: LockGateInput): Choice => ({
  stage: "lock",
  objective: {
    _tag: "HumanGate",
    gate: "oracle-lock",
    detail: `${file} differs from the laws in the oracle files: ${laws.added.length} added, ${laws.changed.length} changed, ${laws.removed.length} removed`,
    ask: "Print bunx starship laws --diff verbatim and ask a human to approve it. Once approved, run bunx starship oracle lock yourself.",
    never: [`edit ${file}`, "run starship oracle lock before a human approves"],
    laws,
    resume: "starship next",
  },
});

type ClusterObjective = Extract<Objective, { readonly _tag: "Cluster" }>;

const clusterChoice = (cluster: FindingCluster, ways: ReadonlyArray<FixWay>): Choice => {
  const fix = Option.getOrUndefined(
    Array.findFirst(ways, ({ safety }) => safety === "safe" || safety === "care"),
  );
  const objective: Draft<ClusterObjective> = {
    _tag: "Cluster",
    step: cluster.step,
    layer: cluster.layer,
    fixClass: cluster.fixClass,
    rule: cluster.rule,
    scope: cluster.scope,
    findings: cluster.findings,
    files: cluster.files,
    samples: cluster.samples,
    omitted: cluster.omitted,
    verify: verifyModel(cluster),
  };
  if (cluster.guard !== undefined) {
    objective.guard = cluster.guard;
  }
  if (fix !== undefined) {
    objective.fix = fix;
    objective.explain = `starship explain ${cluster.rule}`;
  }
  return ways.length > 0 && fix === undefined
    ? {
        stage: "person",
        objective: {
          _tag: "HumanGate",
          gate: "person-only",
          detail: `${cluster.rule} has ${cluster.findings} finding(s) that only a person can fix`,
          ask: Array.join(
            Array.map(ways, ({ text }) => text),
            " ",
          ),
          never: [`disable ${cluster.rule}`, `waive ${cluster.rule} without its owner`],
          rule: cluster.rule,
          files: Array.map(cluster.files, ({ file }) => file),
          resume: "starship next",
        },
      }
    : { stage: "cluster", objective };
};

const withGuard = (plan: OrderPlan, cluster: FindingCluster): FindingCluster =>
  plan.guarded.includes(cluster.rule) ? { ...cluster, guard: guardOf(cluster.rule) } : cluster;

const modelChoice = (plan: OrderPlan, ranked: ReadonlyArray<FindingCluster>): Choice => {
  const [setup] = Array.sort(
    plan.setup,
    Order.make<SetupCandidate>((left, right) => {
      const diff = BLOCK_RANK[left.blocks] - BLOCK_RANK[right.blocks];
      return diff < 0 ? -1 : diff > 0 ? 1 : 0;
    }),
  );
  const [top] = ranked;
  return setup !== undefined
    ? {
        stage: "setup",
        objective: { _tag: "Setup", ...setup, verify: "starship check --only setup" },
      }
    : plan.lock !== undefined
      ? lockChoice(plan.lock)
      : top !== undefined
        ? clusterChoice(withGuard(plan, top), plan.ways.get(top.rule) ?? [])
        : plan.rung === undefined
          ? { stage: "done", objective: { _tag: "Done" } }
          : { stage: "rung", objective: { _tag: "Rung", ...plan.rung } };
};

const reportOf = (objective: Objective): NextReport => ({
  version: 1,
  status: "work",
  objective,
  remaining: { clusters: 2, findings: 7 },
  rungs: {
    on: ["sunsets"],
    missing: ["kinds"],
    skipped: [{ rung: "ui", reason: "no ui workspace depends on a UI framework" }],
  },
  evaluated: ["setup", "dag", "lint"],
  skippedSteps: [{ step: "oracle", reason: "a lint cluster remains" }],
});

const ERROR_OUTPUT: NextError = {
  version: 1,
  status: "error",
  error: "starship next: unknown argument --nope",
};

const roundTrip = ({ NextOutput }: Objectives, output: NextReport | NextError): NextOutput => {
  const json = Schema.fromJsonString(NextOutput);
  const encoded = Result.getOrThrow(Schema.encodeResult(json)(output));
  return Result.getOrThrow(Schema.decodeResult(json)(encoded));
};

const RUNG_REPORT = reportOf({ _tag: "Rung", ...pick(RUNG_INPUTS, 0) });

const LOCK_REPORT = reportOf(
  lockChoice({ file: "oracles.lock", laws: { added: ["a"], changed: ["b"], removed: ["c"] } })
    .objective,
);

const MALFORMED: ReadonlyArray<
  readonly [part: string, output: NextReport | NextError, valid: string, wrong: string]
> = [
  ["report version", RUNG_REPORT, '"version":1', '"version":2'],
  ["error version", ERROR_OUTPUT, '"version":1', '"version":2'],
  ["config file", RUNG_REPORT, '"starship.config.ts"', '"package.json"'],
  ["rung that is on", RUNG_REPORT, '"on":["sunsets"]', '"on":["sunset"]'],
  ["missing rung", RUNG_REPORT, '"missing":["kinds"]', '"missing":["kind"]'],
  ["evaluated step", RUNG_REPORT, '"evaluated":["setup"', '"evaluated":["set"'],
  ["skipped step", RUNG_REPORT, '"skippedSteps":[', '"skippedSteps":["oracle",'],
  ["added law", LOCK_REPORT, '"added":["a"]', '"added":[1]'],
  ["changed law", LOCK_REPORT, '"changed":["b"]', '"changed":[1]'],
  ["removed law", LOCK_REPORT, '"removed":["c"]', '"removed":[1]'],
];

const acceptedMalformed = ({ NextOutput }: Objectives): ReadonlyArray<string> => {
  const codec = Schema.fromJsonString(NextOutput);
  const decode = Schema.decodeResult(codec);
  const encode = Schema.encodeResult(codec);
  return Array.flatMap(MALFORMED, ([part, output, valid, wrong]) =>
    attempt(() => {
      const encoded = Result.getOrThrow(encode(output));
      return Result.getOrThrow(decode(String.replace(valid, wrong)(encoded)));
    }) === THREW
      ? []
      : [part],
  );
};

type OrderExpected = {
  readonly classes: ReadonlyArray<readonly [string, RuleClassView]>;
  readonly clusters: ReadonlyArray<FindingCluster>;
  readonly ranked: ReadonlyArray<string>;
  readonly choice: Choice;
  readonly report: NextReport;
};

const modelOrder = (plan: OrderPlan): OrderExpected => {
  const clusters = Array.map([...new Set(Array.map(plan.findings, keyOf))], (key) =>
    modelCluster(plan, key),
  );
  const ranked = Array.sort(
    clusters,
    Order.make<FindingCluster>((left, right) => {
      const diff = compareTuples(tupleOf(left), tupleOf(right));
      return diff < 0 ? -1 : diff > 0 ? 1 : 0;
    }),
  );
  const choice = modelChoice(plan, ranked);
  return {
    classes: Array.map(CLASSIFIED, (id): readonly [string, RuleClassView] => [
      id,
      classOf(id, plan.custom),
    ]),
    clusters,
    ranked: Array.map(ranked, ({ key }) => key),
    choice,
    report: reportOf(choice.objective),
  };
};

const S_SETUP = "setup-first";
const S_SETUP_BLOCKS = "setup-blocks-outrank-input-order";
const S_LOCK = "lock-gate";
const S_CLUSTER = "cluster-objective";
const S_PERSON = "person-only-gate";
const S_RUNG = "rung-objective";
const S_DONE = "done";
const S_FILES_CAP = "files-capped";
const S_SAMPLES_CAP = "samples-capped";
const S_SINGLE_FILE = "single-file-scope";
const S_CUSTOM = "custom-rule";
const S_VERIFY_LINT = "lint-cluster-verify";
const S_VERIFY_ORACLE = "oracle-cluster-verify";
const S_VERIFY_PACKAGE = "oracle-cluster-without-workspace";
const S_RANK_RULE = "rule-decides-rank";
const RANK_STATES: ReadonlyArray<string> = [
  "layer-decides-rank",
  "class-decides-rank",
  "kind-decides-rank",
  "findings-decide-rank",
  S_RANK_RULE,
  "key-decides-rank",
];

const STAGE_STATES: Readonly<Record<Stage, string>> = {
  setup: S_SETUP,
  lock: S_LOCK,
  cluster: S_CLUSTER,
  person: S_PERSON,
  rung: S_RUNG,
  done: S_DONE,
};

const verifyStates = (expected: OrderExpected): ReadonlyArray<string> => {
  const top = Option.getOrUndefined(
    Array.findFirst(expected.clusters, ({ key }) => key === expected.ranked[0]),
  );
  return expected.choice.stage !== "cluster" || top === undefined
    ? []
    : top.step === "lint"
      ? [S_VERIFY_LINT]
      : top.step === "oracle"
        ? [top.scope.workspace === undefined ? S_VERIFY_PACKAGE : S_VERIFY_ORACLE]
        : [];
};

const orderStates = (plan: OrderPlan, expected: OrderExpected): ReadonlyArray<string> => {
  const ranked = Array.flatMap(expected.ranked, (key) =>
    Array.filter(expected.clusters, (cluster) => cluster.key === key),
  );
  return [
    STAGE_STATES[expected.choice.stage],
    ...(expected.choice.stage === "setup" &&
    Array.some(
      plan.setup,
      ({ blocks }) => BLOCK_RANK[blocks] < BLOCK_RANK[pick(plan.setup, 0).blocks],
    )
      ? [S_SETUP_BLOCKS]
      : []),
    ...(Array.some(expected.clusters, ({ omitted }) => omitted.files > 0) ? [S_FILES_CAP] : []),
    ...(Array.some(expected.clusters, ({ omitted }) => omitted.samples > 0) ? [S_SAMPLES_CAP] : []),
    ...(Array.some(expected.clusters, ({ scope }) => scope.file !== undefined)
      ? [S_SINGLE_FILE]
      : []),
    ...(plan.custom.length > 0 ? [S_CUSTOM] : []),
    ...verifyStates(expected),
    ...Array.flatMap(ranked.slice(1), (cluster, index) => {
      const state = RANK_STATES[firstDifference(tupleOf(pick(ranked, index)), tupleOf(cluster))];
      return state === undefined ? [] : [state];
    }),
  ];
};

const findingArbitrary: fc.Arbitrary<FindingPlan> = fc.record({
  step: fc.nat({ max: STEPS.length - 1 }),
  rule: fc.nat({ max: FINDING_RULES.length - 1 }),
  group: fc.nat({ max: 4 }),
  workspace: fc.nat({ max: FINDING_WORKSPACES.length }),
  kind: fc.nat({ max: KINDS.length }),
  file: fc.nat({ max: FILES.length }),
  line: fc.nat({ max: 3 }),
  message: fc.nat({ max: 3 }),
});

const setupArbitrary: fc.Arbitrary<SetupPlan> = fc.record({
  rule: fc.nat({ max: SETUP_RULES.length - 1 }),
  blocks: fc.nat({ max: BLOCKS.length - 1 }),
  commands: fc.nat({ max: SETUP_COMMANDS.length }),
});

const orderArbitrary: fc.Arbitrary<OrderHistory> = fc.record({
  setup: fc.oneof(
    { arbitrary: fc.array(setupArbitrary, { maxLength: 0 }), weight: 3 },
    { arbitrary: fc.array(setupArbitrary, { minLength: 1, maxLength: 3 }), weight: 1 },
  ),
  lock: fc.oneof(
    { arbitrary: fc.constant(null), weight: 3 },
    {
      arbitrary: fc.record({
        added: fc.nat({ max: 2 }),
        changed: fc.nat({ max: 2 }),
        removed: fc.nat({ max: 2 }),
      }),
      weight: 1,
    },
  ),
  findings: fc.array(findingArbitrary, { maxLength: 40 }),
  custom: fc.array(fc.boolean(), { minLength: CUSTOM_IDS.length, maxLength: CUSTOM_IDS.length }),
  ways: fc.array(fc.array(fc.nat({ max: SAFETIES.length - 1 }), { maxLength: 3 }), {
    minLength: FINDING_RULES.length,
    maxLength: FINDING_RULES.length,
  }),
  guarded: fc.array(fc.boolean(), {
    minLength: FINDING_RULES.length,
    maxLength: FINDING_RULES.length,
  }),
  rung: fc.nat({ max: RUNG_INPUTS.length }),
});

const finding = (
  rule: number,
  group: number,
  kind: number,
  file: number,
  step = 2,
  workspace = 0,
): FindingPlan => ({ step, rule, group, workspace, kind, file, line: 1, message: 0 });

const repeat = (count: number, make: (index: number) => FindingPlan): ReadonlyArray<FindingPlan> =>
  Array.map(range(count), make);

const NO_KIND = KINDS.length;

const NO_FILE = FILES.length;

const quiet = (
  findings: ReadonlyArray<FindingPlan>,
  overrides: Partial<OrderHistory> = {},
): OrderHistory => ({
  setup: [],
  lock: null,
  findings,
  custom: [false, false, false],
  ways: Array.map(FINDING_RULES, () => [1]),
  guarded: Array.map(FINDING_RULES, () => false),
  rung: 0,
  ...overrides,
});

const RANK_FINDINGS: ReadonlyArray<FindingPlan> = [
  finding(2, 2, 4, 0),
  finding(1, 3, 4, 1),
  ...repeat(2, (i) => finding(1, 2, 2, i)),
  finding(2, 1, 4, 2),
  finding(1, 0, 0, 3, 9),
  ...repeat(3, (i) => finding(2, 0, 3, i)),
  ...repeat(2, (i) => finding(1, 1, 1, i)),
  finding(2, 3, NO_KIND, 4),
  finding(1, 4, 5, 5),
  ...repeat(2, (i) => finding(1, 3, 4, i + 2)),
  ...repeat(2, (i) => finding(2, 2, 4, i + 3)),
  ...repeat(2, (i) => finding(2, 1, 4, i + 5)),
  finding(4, 0, 0, 6),
  finding(3, 0, 0, NO_FILE),
  finding(11, 0, 0, 7),
  finding(5, 0, 0, 7),
];

const OVERFLOW_FINDINGS: ReadonlyArray<FindingPlan> = Array.map(
  [0, 1, 1, 1, 2, 2, 3, 3, 3, 4, 5, 5, 6, 6, NO_FILE],
  (file, i) => finding(5, 0, 5, file, 9, i % 4),
);

const observeOrder = (
  next: Objectives,
  plan: OrderPlan,
  observe: (checkpoint: string, value: unknown) => void,
): void => {
  observe(
    "classes",
    attempt(() =>
      Array.map(CLASSIFIED, (id): readonly [string, unknown] => [
        id,
        next.classifyRule(id, plan.custom),
      ]),
    ),
  );
  const clusters = attempt(() => next.clusterFindings(plan.findings, plan.custom));
  observe("clusters", clusters);
  observe(
    "ranked",
    clusters === THREW
      ? THREW
      : attempt(() => Array.map(next.rankClusters(clusters), ({ key }) => key)),
  );
  const objective =
    clusters === THREW
      ? THREW
      : attempt(() =>
          next.chooseObjective({
            setup: plan.setup,
            lock: plan.lock,
            clusters: Array.map(clusters, (cluster) =>
              plan.guarded.includes(cluster.rule)
                ? { ...cluster, guard: guardOf(cluster.rule) }
                : cluster,
            ),
            rung: plan.rung,
            waysOf: (rule) => plan.ways.get(rule) ?? [],
          }),
        );
  observe("objective", objective);
  observe(
    "round-trip",
    objective === THREW ? THREW : attempt(() => roundTrip(next, reportOf(objective))),
  );
  observe(
    "error-round-trip",
    attempt(() => roundTrip(next, ERROR_OUTPUT)),
  );
  observe(
    "malformed",
    attempt(() => acceptedMalformed(next)),
  );
};

oracleProperty({
  id: "next-objective-order",
  owns: ["src/core/objective.ts"],
  law: ORDER_LAW,
  histories: {
    arbitrary: orderArbitrary,
    runs: 100,
    fixedSeeds: [1],
    bases: 1,
    states: [
      S_SETUP,
      S_SETUP_BLOCKS,
      S_LOCK,
      S_CLUSTER,
      S_PERSON,
      S_RUNG,
      S_DONE,
      S_FILES_CAP,
      S_SAMPLES_CAP,
      S_SINGLE_FILE,
      S_CUSTOM,
      S_VERIFY_LINT,
      S_VERIFY_ORACLE,
      S_VERIFY_PACKAGE,
      ...RANK_STATES,
    ],
    constructed: [
      {
        name: "a setup finding that blocks lint outranks an earlier one that blocks nothing, ahead of a differing lock",
        enters: [S_SETUP, S_SETUP_BLOCKS, S_SINGLE_FILE],
        build: (): OrderHistory =>
          quiet([finding(1, 0, 0, 0)], {
            setup: [
              { rule: 0, blocks: 3, commands: 1 },
              { rule: 1, blocks: 1, commands: 2 },
              { rule: 2, blocks: 1, commands: 0 },
            ],
            lock: { added: 1, changed: 1, removed: 1 },
          }),
      },
      {
        name: "a differing lock stops before the clusters",
        enters: [S_LOCK, S_SINGLE_FILE],
        build: (): OrderHistory =>
          quiet([finding(7, 0, 0, 0, 10)], { lock: { added: 2, changed: 0, removed: 1 } }),
      },
      {
        name: "every rank axis decides between neighbors",
        enters: [S_CLUSTER, S_SINGLE_FILE, S_VERIFY_LINT, ...RANK_STATES],
        build: (): OrderHistory =>
          quiet(RANK_FINDINGS, { guarded: Array.map(FINDING_RULES, (_, index) => index === 1) }),
      },
      {
        name: "an overflowing cluster keeps five files and ten samples",
        enters: [S_CLUSTER, S_FILES_CAP, S_SAMPLES_CAP, S_VERIFY_LINT],
        build: (): OrderHistory =>
          quiet(OVERFLOW_FINDINGS, { ways: Array.map(FINDING_RULES, () => []) }),
      },
      {
        name: "a custom rule whose every way needs a person becomes a human gate",
        enters: [S_PERSON, S_CUSTOM, S_SINGLE_FILE],
        build: (): OrderHistory =>
          quiet([finding(6, 0, 4, 0), finding(6, 0, 4, 0), finding(4, 0, 0, 1)], {
            custom: [true, false, true],
            ways: Array.map(FINDING_RULES, (_, index) => (index === 6 ? [2, 2] : [2, 0])),
          }),
      },
      {
        name: "an oracle cluster verifies its own package",
        enters: [S_CLUSTER, S_VERIFY_ORACLE, S_SINGLE_FILE],
        build: (): OrderHistory => quiet([finding(7, 1, 2, 0, 10, 1)]),
      },
      {
        name: "an oracle cluster without a workspace verifies every package",
        enters: [S_CLUSTER, S_VERIFY_PACKAGE],
        build: (): OrderHistory =>
          quiet([finding(8, 1, 2, NO_FILE, 10, FINDING_WORKSPACES.length)], {
            ways: Array.map(FINDING_RULES, () => [2, 1, 0]),
          }),
      },
      ...Array.map(RUNG_INPUTS, (_, index) => ({
        name: `with nothing left to fix, rung input ${index + 1} is the objective`,
        enters: [S_RUNG],
        build: (): OrderHistory => quiet([], { rung: index + 1 }),
      })),
      {
        name: "nothing left is done",
        enters: [S_DONE],
        build: (): OrderHistory => quiet([]),
      },
      {
        name: "a rule id that prefixes another ranks first although its key sorts later",
        enters: [S_CLUSTER, S_RANK_RULE, S_VERIFY_LINT, S_SINGLE_FILE],
        build: (): OrderHistory =>
          quiet([finding(PREFIXED_RULE + 1, 0, 3, 1, 9), finding(PREFIXED_RULE, 0, 3, 0, 9)]),
      },
    ],
  },
  resolve: resolveOrder,
  model: (plan): OrderExpected => modelOrder(plan),
  driver: (plan, observe) => {
    observe("load", objectives === THREW ? THREW : "loaded");
    if (objectives !== THREW) {
      observeOrder(objectives, plan, observe);
    }
  },
  check: (_plan, observations, expected) =>
    differs("load", "module load", observed(observations, "load")?.value, "loaded") ??
    differs(
      "classes",
      "rule classes",
      observed(observations, "classes")?.value,
      expected.classes,
    ) ??
    differs("clusters", "clusters", observed(observations, "clusters")?.value, expected.clusters) ??
    differs("ranked", "cluster rank", observed(observations, "ranked")?.value, expected.ranked) ??
    differs(
      "objective",
      "objective priority",
      observed(observations, "objective")?.value,
      expected.choice.objective,
    ) ??
    differs(
      "round-trip",
      "json round trip",
      observed(observations, "round-trip")?.value,
      expected.report,
    ) ??
    differs(
      "error-round-trip",
      "json round trip",
      observed(observations, "error-round-trip")?.value,
      ERROR_OUTPUT,
    ) ??
    differs("malformed", "malformed output", observed(observations, "malformed")?.value, []) ??
    pass,
  reached: (plan, _trace, expected) => orderStates(plan, expected),
  calibrations: [
    {
      name: "a lock gate that waits behind the clusters fails",
      law: "objective priority",
      history: { constructed: "a differing lock stops before the clusters" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "objective"
            ? { ...observation, value: { _tag: "Done" } }
            : observation,
        ),
    },
    {
      name: "accepting a report of another version fails",
      law: "malformed output",
      history: { constructed: "nothing left is done" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "malformed"
            ? { ...observation, value: ["report version"] }
            : observation,
        ),
    },
    {
      name: "an uncapped sample list fails",
      law: "clusters",
      history: { constructed: "an overflowing cluster keeps five files and ten samples" },
      corrupt: (observations, plan) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "clusters"
            ? {
                ...observation,
                value: Array.map(modelOrder(plan).clusters, (cluster) => ({
                  ...cluster,
                  samples: Array.map(plan.findings, ({ sample }) => sample),
                })),
              }
            : observation,
        ),
    },
  ],
});

const LADDER_LAW = {
  statement: Array.join(
    [
      "The ladder puts every rung in one list, in order:",
      "- On, if config or default sets its guard.",
      "- Missing, when the repository needs an absent guard.",
      "- Skipped, with a reason, otherwise.",
      "Rungs start with sunsets, papercuts, kinds, ui, database, ambient env, tsconfig, lint bugs, and lint style.",
      "Dead code, testing, effect, effect transport, file size, thin shell, oracle, first law, and strict oracles follow.",
      "Oracle lock, law hygiene, e2e, prose, and context come last.",
      "The ladder ignores oracle files in service or ui, and enables e2e for e2e, service, or app ui workspaces.",
      "The next rung is the first missing, or nothing.",
      "- It carries a layer, skill, verify command, and any missing oracle install.",
      "- Its snippet has no comments and takes repo sizes.",
    ],
    "\n",
  ),
  authority:
    "Starship M5 blueprint (#34), section Rung ladder, with the M2 pyramid packs and the M3 kind-derived strict ownership of shared, domain, and vendor packages; starship#48, items 3 to 5 (service and ui kinds hold no oracle tests, and Starship.thinShell() takes no required option); starship#87 (e2e rung activates whenever an e2e, service, or ui workspace exists); starship#171 and GLOSSARY.md, UI library (a repository of ui libraries alone has no app for an E2E test to drive); starship#136 (vendor transport, the oracle lock, and law hygiene are on unless the config sets them to false).",
  limits:
    "One to 24 repositories per history, each with one to four workspaces over a seven-entry dependency pool; why texts and skip reasons are judged as present, not by wording; every config declares one fixed tooling workspace that the e2e pack and strict rules name.",
} satisfies OracleLaw;

type WorkspaceKind = StarshipKind | "none";

type WorkspacePlan = {
  readonly kind: WorkspaceKind;
  readonly ui: boolean;
  readonly library: boolean;
  readonly deps: ReadonlyArray<number>;
  readonly uses: ReadonlyArray<number>;
  readonly servers: number;
  readonly e2e: boolean;
  readonly oracleFiles: number;
};

type PackFlags = {
  readonly sunsets: boolean;
  readonly papercuts: boolean;
  readonly database: boolean;
  readonly ambientEnv: boolean;
  readonly effect: boolean;
  readonly fileSize: boolean;
  readonly thinShell: boolean;
  readonly oracle: boolean;
  readonly e2e: boolean;
  readonly context: boolean;
  readonly tsconfig: boolean;
  readonly lintBugs: boolean;
  readonly lintStyle: boolean;
  readonly deadCode: boolean;
  readonly testing: boolean;
  readonly prose: boolean;
};

type Scenario = {
  readonly core: boolean;
  readonly packs: PackFlags;
  readonly ban: number;
  readonly strict: number;
  readonly lock: number;
  readonly maxChars: number;
  readonly banFake: number;
  readonly workspaces: ReadonlyArray<WorkspacePlan>;
  readonly rootEffect: boolean;
  readonly maxCodeLines: number;
  readonly install: boolean;
};

type LadderHistory = { readonly scenarios: ReadonlyArray<Scenario> };

type Repository = { readonly scenario: Scenario; readonly signals: RepoSignals };

type LadderPlan = { readonly repositories: ReadonlyArray<Repository> };

const DEPS: ReadonlyArray<string> = [
  "effect",
  "react",
  "vue",
  "drizzle-orm",
  "pg",
  "lodash",
  "zod",
];

const DEP = { effect: 0, react: 1, vue: 2, drizzle: 3, pg: 4, lodash: 5 } as const;

const UI_DEPS: ReadonlySet<string> = new Set([
  "react",
  "react-dom",
  "preact",
  "solid-js",
  "vue",
  "svelte",
  "next",
  "astro",
  "@tanstack/react-start",
  "react-router",
]);

const DB_DEPS: ReadonlySet<string> = new Set([
  "drizzle-orm",
  "@effect/sql",
  "@effect/sql-pg",
  "@effect/sql-mysql2",
  "@effect/sql-sqlite-bun",
  "@effect/sql-sqlite-node",
  "@effect/sql-d1",
  "@effect/sql-drizzle",
  "postgres",
  "pg",
  "kysely",
  "@prisma/client",
  "mysql2",
  "better-sqlite3",
  "@libsql/client",
  "@neondatabase/serverless",
  "@planetscale/database",
]);

const WORKSPACE_NAMES: ReadonlyArray<string> = ["@acme/w0", "@acme/w1", "@acme/w2", "@acme/w3"];

const INSTALL = "bun add --dev --exact @tanstack/oracles@0.0.8 fast-check@4.11.0";

const E2E_WORKSPACE = "@acme/e2e";

const signalsOf = (scenario: Scenario): RepoSignals => ({
  workspaces: Array.map(scenario.workspaces, (workspace, index) => ({
    name: pick(WORKSPACE_NAMES, index),
    kind: workspace.kind === "none" ? undefined : workspace.kind,
    ui: workspace.ui,
    library: workspace.library,
    dependencies: [
      ...Array.map(workspace.deps, (dep) => pick(DEPS, dep)),
      ...Array.map(
        Array.filter(workspace.uses, (use) => use !== index && use < scenario.workspaces.length),
        (use) => pick(WORKSPACE_NAMES, use),
      ),
    ],
    serverPaths:
      workspace.servers === 0
        ? []
        : workspace.servers === 1
          ? ["src/server"]
          : ["src/server", "src/server.ts"],
    e2e: workspace.e2e,
    oracleFiles: workspace.oracleFiles,
  })),
  rootDependencies: scenario.rootEffect ? ["effect"] : ["lodash"],
  maxCodeLines: scenario.maxCodeLines,
  oracleInstall: scenario.install ? INSTALL : undefined,
});

const when = (flag: boolean, pack: Pack): ReadonlyArray<Pack> => (flag ? [pack] : []);

const UNSET = 0;

const OFF = 1;

const SET = 2;

const oracleOptions = ({ strict, lock, maxChars, banFake }: Scenario): Omit<OraclePack, "pack"> => {
  const options: Draft<Omit<OraclePack, "pack">> = {};
  if (strict !== 0) {
    options.strict = strict === 1 ? [] : [{ packages: [E2E_WORKSPACE] }];
  }
  if (lock !== UNSET) {
    options.lock = lock === OFF ? false : {};
  }
  if (maxChars !== UNSET) {
    options.maxStatementChars = maxChars === OFF ? false : 1600;
  }
  if (banFake !== UNSET) {
    options.banFakeAttribution = banFake !== OFF;
  }
  return options;
};

const configOf = (scenario: Scenario): StarshipConfig => {
  const { core, packs, ban } = scenario;
  return Starship.define({
    workspaces: { packages: { [E2E_WORKSPACE]: { kind: "tooling" } } },
    packs: [
      core ? Starship.core() : Starship.boundaries(),
      ...when(packs.tsconfig, Starship.tsconfig()),
      ...when(packs.lintBugs, Starship.lintBugs()),
      ...when(packs.lintStyle, Starship.lintStyle()),
      ...when(packs.deadCode, Starship.deadCode()),
      ...when(packs.testing, Starship.testing()),
      ...when(packs.prose, Starship.prose()),
      ...when(packs.sunsets, Starship.sunsets()),
      ...when(packs.papercuts, Starship.papercuts()),
      ...when(packs.database, Starship.database({ package: "@acme/db" })),
      ...when(packs.ambientEnv, Starship.ambientEnv()),
      ...when(
        packs.effect,
        Starship.effect(ban === UNSET ? {} : { banVendorTransport: ban !== OFF }),
      ),
      ...when(packs.fileSize, Starship.fileSize({ budgets: [{ max: 500, paths: ["src/**"] }] })),
      ...when(packs.thinShell, Starship.thinShell()),
      ...when(packs.oracle, Starship.oracle(oracleOptions(scenario))),
      ...when(packs.e2e, Starship.e2e({ workspaces: [E2E_WORKSPACE] })),
      ...when(packs.context, Starship.context()),
    ],
  });
};

type RungView = Omit<RungObjectiveInput, "why"> & { readonly why: boolean };

type ModelRung = {
  readonly id: RungId;
  readonly on: boolean;
  readonly applies: boolean;
  readonly view: RungView;
};

const LEDGERS = "starship check --only ledgers";
const DAG = "starship check --only dag";
const LINT = "starship lint";
const ORACLE = "starship oracle";

const inPacks = (snippet: string): RungConfig => ({
  file: "starship.config.ts",
  at: "packs",
  snippet,
});

const inOptions = (target: string, snippet: string): RungConfig => ({
  file: "starship.config.ts",
  at: "pack-options",
  target,
  snippet,
});

const inWorkspaces = (snippet: string): RungConfig => ({
  file: "starship.config.ts",
  at: "workspaces",
  snippet,
});

const rung = (
  id: RungId,
  layer: PyramidLayer,
  skill: string,
  verify: string,
  state: { readonly on: boolean; readonly applies?: boolean },
  config?: RungConfig,
  install?: string,
): ModelRung => {
  const view: Draft<RungView> = { rung: id, layer, why: true, skill, verify };
  if (config !== undefined) {
    view.config = config;
  }
  if (install !== undefined) {
    view.install = install;
  }
  return { id, on: state.on, applies: state.applies ?? true, view };
};

const strings = (names: ReadonlyArray<string>): string =>
  Array.join(
    Array.map(names, (name) => `"${name}"`),
    ", ",
  );

const modelRungs = (scenario: Scenario, signals: RepoSignals): ReadonlyArray<ModelRung> => {
  const workspaces = signals.workspaces;
  const names = new Set(Array.map(workspaces, ({ name }) => name));
  const product = Array.some(workspaces, ({ kind }) => kind !== undefined && kind !== "tooling");
  const uis = Array.filter(
    workspaces,
    ({ kind, serverPaths, dependencies }) =>
      kind === "ui" &&
      serverPaths.length > 0 &&
      Array.some(dependencies, (dep) => UI_DEPS.has(dep)),
  );
  const dbUsers = Array.filter(workspaces, ({ dependencies }) =>
    Array.some(dependencies, (dep) => DB_DEPS.has(dep)),
  );
  const dependentsOf = (name: string): number =>
    Array.filter(workspaces, ({ dependencies }) => dependencies.includes(name)).length;
  const most = Math.max(0, ...Array.map(dbUsers, ({ name }) => dependentsOf(name)));
  const database = Option.getOrUndefined(
    Array.findFirst(dbUsers, ({ name }) => dependentsOf(name) === most),
  )?.name;
  const effectUsed =
    signals.rootDependencies.includes("effect") ||
    Array.some(workspaces, ({ dependencies }) => dependencies.includes("effect"));
  const { packs, core } = scenario;
  const oracleOwners = Array.filter(
    workspaces,
    ({ kind, oracleFiles }) => oracleFiles !== 0 && kind !== "service" && kind !== "ui",
  );
  const strictKind = Array.some(
    workspaces,
    ({ kind }) => kind === "shared" || kind === "domain" || kind === "vendor",
  );
  return [
    rung(
      "sunsets",
      "inputs",
      "sunsets",
      LEDGERS,
      { on: packs.sunsets },
      inPacks("Starship.sunsets(),"),
    ),
    rung(
      "papercuts",
      "inputs",
      "log-papercut",
      LEDGERS,
      { on: packs.papercuts },
      inPacks("Starship.papercuts(),"),
    ),
    rung(
      "kinds",
      "architecture",
      "starship-architecture",
      DAG,
      { on: product, applies: workspaces.length >= 2 },
      inWorkspaces(
        Array.join(
          Array.map(
            Array.filter(workspaces, ({ dependencies }) =>
              Array.every(dependencies, (dep) => !names.has(dep)),
            ),
            ({ name }) => `"${name}": { kind: "shared" },`,
          ),
          "\n",
        ),
      ),
    ),
    rung(
      "ui",
      "architecture",
      "starship-architecture",
      DAG,
      { on: uis.length > 0 && Array.every(uis, ({ ui }) => ui), applies: uis.length > 0 },
      inWorkspaces(
        Array.join(
          Array.map(
            Array.filter(uis, ({ ui }) => !ui),
            ({ name, serverPaths }) =>
              `"${name}": { kind: "ui", ui: { serverPaths: [${strings(serverPaths)}], allowServer: [] } },`,
          ),
          "\n",
        ),
      ),
    ),
    rung(
      "database",
      "architecture",
      "starship-architecture",
      DAG,
      { on: packs.database, applies: dbUsers.length > 0 },
      inPacks(database === undefined ? "" : `Starship.database({ package: "${database}" }),`),
    ),
    rung(
      "ambientEnv",
      "architecture",
      "starship-effect",
      LINT,
      { on: packs.ambientEnv, applies: product },
      inPacks('Starship.ambientEnv({ allow: [{ kind: ["service", "ui", "tooling"] }] }),'),
    ),
    rung(
      "tsconfig",
      "static",
      "starship-architecture",
      "starship check --only tsconfig",
      { on: core || packs.tsconfig },
      inPacks("Starship.tsconfig(),"),
    ),
    rung(
      "lintBugs",
      "static",
      "starship-architecture",
      LINT,
      { on: core || packs.lintBugs },
      inPacks("Starship.lintBugs(),"),
    ),
    rung(
      "lintStyle",
      "static",
      "starship-architecture",
      LINT,
      { on: core || packs.lintStyle },
      inPacks("Starship.lintStyle(),"),
    ),
    rung(
      "deadCode",
      "static",
      "starship-architecture",
      "starship check --only deadcode",
      { on: core || packs.deadCode },
      inPacks("Starship.deadCode(),"),
    ),
    rung(
      "testing",
      "specs",
      "starship-architecture",
      LINT,
      { on: core || packs.testing },
      inPacks("Starship.testing(),"),
    ),
    rung(
      "effect",
      "architecture",
      "starship-effect",
      LINT,
      { on: packs.effect, applies: effectUsed },
      inPacks("Starship.effect(),"),
    ),
    rung(
      "effect-transport",
      "architecture",
      "starship-effect",
      LINT,
      {
        on: packs.effect && scenario.ban !== OFF,
        applies: effectUsed && Array.some(workspaces, ({ kind }) => kind === "vendor"),
      },
      inOptions("effect", "banVendorTransport: true,"),
    ),
    rung(
      "fileSize",
      "static",
      "starship-architecture",
      LINT,
      { on: packs.fileSize },
      inPacks(
        `Starship.fileSize({ budgets: [{ max: ${50 * Math.max(1, Math.ceil(signals.maxCodeLines / 50))}, paths: ["**/src/**"] }] }),`,
      ),
    ),
    rung(
      "thinShell",
      "static",
      "starship-architecture",
      LINT,
      {
        on: packs.thinShell,
        applies: Array.some(workspaces, ({ kind }) => kind === "service" || kind === "ui"),
      },
      inPacks("Starship.thinShell(),"),
    ),
    rung(
      "oracle",
      "specs",
      "oracles-setup",
      ORACLE,
      { on: packs.oracle },
      inPacks("Starship.oracle(),"),
      signals.oracleInstall,
    ),
    rung("oracle-first-law", "specs", "oracles-explore", ORACLE, {
      on: oracleOwners.length > 0,
    }),
    rung(
      "oracle-strict",
      "specs",
      "oracles-design",
      ORACLE,
      { on: packs.oracle && (scenario.strict === 2 || strictKind) },
      inOptions(
        "oracle",
        `strict: [{ packages: [${strings(Array.map(oracleOwners, ({ name }) => name))}] }],`,
      ),
    ),
    rung(
      "oracle-lock",
      "specs",
      "oracles-review",
      "starship check --only lock",
      { on: packs.oracle && scenario.lock !== OFF },
      inOptions("oracle", "lock: {},"),
    ),
    rung(
      "oracle-law-hygiene",
      "specs",
      "oracles-design",
      LINT,
      { on: packs.oracle && scenario.maxChars !== OFF && scenario.banFake !== OFF },
      inOptions("oracle", "maxStatementChars: 1600, banFakeAttribution: true,"),
    ),
    rung(
      "e2e",
      "specs",
      "starship-architecture",
      "starship check --only e2e",
      {
        on: packs.e2e,
        applies:
          Array.some(workspaces, ({ e2e }) => e2e) ||
          Array.some(
            workspaces,
            ({ kind, library }) => kind === "service" || (kind === "ui" && !library),
          ),
      },
      Array.some(workspaces, ({ e2e }) => e2e)
        ? inPacks(
            `Starship.e2e({ workspaces: [${strings(
              Array.map(
                Array.filter(workspaces, ({ e2e }) => e2e),
                ({ name }) => name,
              ),
            )}], coverage: false }),`,
          )
        : undefined,
    ),
    rung(
      "prose",
      "context",
      "writing",
      "starship check --only prose",
      { on: core || packs.prose },
      inPacks("Starship.prose(),"),
    ),
    rung(
      "context",
      "context",
      "writing",
      "starship check --only context",
      { on: packs.context },
      inPacks("Starship.context(),"),
    ),
  ];
};

type StatesView = {
  readonly on: ReadonlyArray<RungId>;
  readonly missing: ReadonlyArray<RungId>;
  readonly skipped: ReadonlyArray<{ readonly rung: RungId; readonly reason: boolean }>;
};

type LadderExpected = {
  readonly states: ReadonlyArray<StatesView>;
  readonly next: ReadonlyArray<RungView | null>;
};

const modelStates = (rungs: ReadonlyArray<ModelRung>): StatesView => ({
  on: Array.flatMap(rungs, ({ id, on }) => (on ? [id] : [])),
  missing: Array.flatMap(rungs, ({ id, on, applies }) => (!on && applies ? [id] : [])),
  skipped: Array.flatMap(rungs, ({ id, on, applies }) =>
    !on && !applies ? [{ rung: id, reason: true }] : [],
  ),
});

const modelLadder = (plan: LadderPlan): LadderExpected => {
  const rungs = Array.map(plan.repositories, ({ scenario, signals }) =>
    modelRungs(scenario, signals),
  );
  return {
    states: Array.map(rungs, modelStates),
    next: Array.map(
      rungs,
      (list) =>
        Option.getOrUndefined(Array.findFirst(list, ({ on, applies }) => !on && applies))?.view ??
        null,
    ),
  };
};

const statesView = ({ on, missing, skipped }: RungStates): StatesView => ({
  on,
  missing,
  skipped: Array.map(skipped, ({ rung: id, reason }) => ({
    rung: id,
    reason: typeof reason === "string" && reason.length > 0,
  })),
});

const nextView = (next: RungObjectiveInput | undefined): RungView | null =>
  next === undefined ? null : { ...next, why: typeof next.why === "string" && next.why.length > 0 };

const ladderStates = (plan: LadderPlan): ReadonlyArray<string> =>
  Array.flatMap(plan.repositories, ({ scenario, signals }) => {
    const rungs = modelRungs(scenario, signals);
    const first = Option.getOrUndefined(
      Array.findFirst(rungs, ({ on, applies }) => !on && applies),
    );
    return [
      first === undefined ? "complete" : `next:${first.id}`,
      ...Array.map(
        Array.filter(rungs, ({ on, applies }) => !on && !applies),
        ({ id }) => `skipped:${id}`,
      ),
      ...(Array.some(rungs, ({ on, applies }) => on && !applies) ? ["on-without-signal"] : []),
      ...(Array.some(scenario.workspaces, ({ library }) => library) &&
      Array.some(rungs, ({ id, on, applies }) => id === "e2e" && !on && !applies)
        ? ["libraries-without-app"]
        : []),
    ];
  });

const RUNG_IDS: ReadonlyArray<RungId> = [
  "sunsets",
  "papercuts",
  "kinds",
  "ui",
  "database",
  "ambientEnv",
  "tsconfig",
  "lintBugs",
  "lintStyle",
  "deadCode",
  "testing",
  "effect",
  "effect-transport",
  "fileSize",
  "thinShell",
  "oracle",
  "oracle-first-law",
  "oracle-strict",
  "oracle-lock",
  "oracle-law-hygiene",
  "e2e",
  "prose",
  "context",
];

const CONDITIONAL_RUNGS: ReadonlyArray<RungId> = [
  "kinds",
  "ui",
  "database",
  "ambientEnv",
  "effect",
  "effect-transport",
  "thinShell",
  "e2e",
];

const likely = fc.oneof(
  { arbitrary: fc.constant(true), weight: 5 },
  { arbitrary: fc.constant(false), weight: 1 },
);

const workspaceArbitrary: fc.Arbitrary<WorkspacePlan> = fc.record({
  kind: fc.constantFrom<WorkspaceKind>(
    "none",
    "shared",
    "platform",
    "domain",
    "vendor",
    "service",
    "ui",
    "tooling",
  ),
  ui: fc.boolean(),
  library: fc.boolean(),
  deps: fc.uniqueArray(fc.nat({ max: DEPS.length - 1 }), { maxLength: 3 }),
  uses: fc.uniqueArray(fc.nat({ max: WORKSPACE_NAMES.length - 1 }), { maxLength: 2 }),
  servers: fc.integer({ min: 0, max: 2 }),
  e2e: fc.boolean(),
  oracleFiles: fc.nat({ max: 2 }),
});

const scenarioArbitrary: fc.Arbitrary<Scenario> = fc.record({
  core: fc.boolean(),
  packs: fc.record({
    sunsets: likely,
    papercuts: likely,
    database: likely,
    ambientEnv: likely,
    effect: likely,
    fileSize: likely,
    thinShell: likely,
    oracle: likely,
    e2e: likely,
    context: likely,
    tsconfig: likely,
    lintBugs: likely,
    lintStyle: likely,
    deadCode: likely,
    testing: likely,
    prose: likely,
  }),
  ban: fc.nat({ max: 2 }),
  strict: fc.nat({ max: 2 }),
  lock: fc.nat({ max: 2 }),
  maxChars: fc.nat({ max: 2 }),
  banFake: fc.nat({ max: 2 }),
  workspaces: fc.array(workspaceArbitrary, { minLength: 1, maxLength: WORKSPACE_NAMES.length }),
  rootEffect: fc.boolean(),
  maxCodeLines: fc.nat({ max: 600 }),
  install: fc.boolean(),
});

const ALL_PACKS: PackFlags = {
  sunsets: true,
  papercuts: true,
  database: true,
  ambientEnv: true,
  effect: true,
  fileSize: true,
  thinShell: true,
  oracle: true,
  e2e: true,
  context: true,
  tsconfig: true,
  lintBugs: true,
  lintStyle: true,
  deadCode: true,
  testing: true,
  prose: true,
};

const space = (kind: WorkspaceKind, overrides: Partial<WorkspacePlan> = {}): WorkspacePlan => ({
  kind,
  ui: false,
  library: false,
  deps: [],
  uses: [],
  servers: 1,
  e2e: false,
  oracleFiles: 0,
  ...overrides,
});

const FULL: Scenario = {
  core: true,
  packs: ALL_PACKS,
  ban: SET,
  strict: 2,
  lock: SET,
  maxChars: SET,
  banFake: SET,
  workspaces: [
    space("ui", { ui: true, deps: [DEP.react, DEP.effect, DEP.drizzle], uses: [1] }),
    space("vendor", { deps: [DEP.pg], oracleFiles: 1 }),
    space("tooling", { e2e: true, uses: [0] }),
  ],
  rootEffect: true,
  maxCodeLines: 420,
  install: true,
};

const without = (flags: Partial<PackFlags>, rest: Partial<Scenario> = {}): Scenario => ({
  ...FULL,
  ...rest,
  packs: { ...FULL.packs, ...flags },
});

const pyramid = (flags: Partial<PackFlags>): Scenario => without(flags, { core: false });

const FIRST_MISSING: Readonly<Record<RungId, Scenario>> = {
  sunsets: without({ sunsets: false }),
  papercuts: without({ papercuts: false }),
  kinds: without(
    {},
    {
      workspaces: [
        space("tooling", { uses: [1], deps: [DEP.effect] }),
        space("tooling", { deps: [DEP.lodash] }),
        space("none", { e2e: true, oracleFiles: 2 }),
      ],
    },
  ),
  ui: without(
    {},
    {
      workspaces: [
        space("ui", { ui: true, deps: [DEP.react] }),
        space("ui", { deps: [DEP.vue, DEP.effect], servers: 2, oracleFiles: 1 }),
        space("service", { deps: [DEP.lodash] }),
        space("shared", { deps: [DEP.react] }),
      ],
    },
  ),
  database: without(
    { database: false },
    {
      workspaces: [
        space("ui", { ui: true, deps: [DEP.react, DEP.drizzle], uses: [1] }),
        space("platform", { deps: [DEP.pg] }),
        space("vendor", { deps: [DEP.drizzle], uses: [1], oracleFiles: 1 }),
      ],
    },
  ),
  ambientEnv: without({ ambientEnv: false }),
  tsconfig: pyramid({ tsconfig: false }),
  lintBugs: pyramid({ lintBugs: false }),
  lintStyle: pyramid({ lintStyle: false }),
  deadCode: pyramid({ deadCode: false }),
  testing: pyramid({ testing: false }),
  effect: without({ effect: false }),
  "effect-transport": without({}, { ban: OFF }),
  fileSize: without({ fileSize: false }),
  thinShell: without(
    { thinShell: false },
    { workspaces: [space("service", { deps: [DEP.effect] })] },
  ),
  oracle: without({ oracle: false }),
  "oracle-first-law": without(
    {},
    {
      workspaces: [
        space("ui", { ui: true, deps: [DEP.react], oracleFiles: 1 }),
        space("service", { oracleFiles: 2 }),
        space("vendor", { deps: [DEP.effect] }),
      ],
    },
  ),
  "oracle-strict": without(
    {},
    {
      strict: 0,
      workspaces: [
        space("ui", { ui: true, deps: [DEP.react], oracleFiles: 1 }),
        space("platform", { oracleFiles: 1 }),
        space("tooling", { oracleFiles: 2, e2e: true }),
      ],
    },
  ),
  "oracle-lock": without({}, { lock: OFF }),
  "oracle-law-hygiene": without({}, { banFake: OFF }),
  e2e: without({ e2e: false }),
  prose: pyramid({ prose: false }),
  context: without({ context: false }),
};

const STARSHIP_SHAPED: Scenario = {
  ...FULL,
  packs: { ...ALL_PACKS, database: false, ambientEnv: false, thinShell: false, e2e: false },
  ban: UNSET,
  lock: UNSET,
  maxChars: UNSET,
  banFake: UNSET,
  workspaces: [space("tooling", { deps: [DEP.effect], oracleFiles: 2 })],
  install: false,
};

const NO_EFFECT: Scenario = {
  ...STARSHIP_SHAPED,
  packs: { ...STARSHIP_SHAPED.packs, effect: false },
  rootEffect: false,
  workspaces: [space("tooling", { deps: [DEP.lodash], oracleFiles: 1 })],
};

const SIGNAL_FREE: Scenario = {
  ...FULL,
  workspaces: [space("shared", { oracleFiles: 1 })],
  rootEffect: false,
  install: false,
};

const LIBRARIES_ALONE: Scenario = without(
  { e2e: false },
  {
    workspaces: [
      space("ui", { ui: true, library: true, deps: [DEP.react, DEP.effect], servers: 0 }),
      space("vendor", { oracleFiles: 1 }),
    ],
  },
);

const LIBRARIES_WITH_APP: Scenario = {
  ...LIBRARIES_ALONE,
  workspaces: [
    ...LIBRARIES_ALONE.workspaces,
    space("ui", { deps: [DEP.react], uses: [0], servers: 0 }),
  ],
};

oracleProperty({
  id: "next-rung-ladder",
  owns: ["src/core/ladder.ts", "src/core/ladder-signals.ts"],
  law: LADDER_LAW,
  histories: {
    arbitrary: fc.record({
      scenarios: fc.array(scenarioArbitrary, { minLength: 1, maxLength: RUNG_IDS.length + 1 }),
    }),
    runs: 100,
    fixedSeeds: [1],
    bases: 1,
    states: [
      ...Array.map(RUNG_IDS, (id) => `next:${id}`),
      "complete",
      ...Array.map(CONDITIONAL_RUNGS, (id) => `skipped:${id}`),
      "on-without-signal",
      "libraries-without-app",
    ],
    constructed: [
      {
        name: "each rung in turn is the first missing one",
        enters: Array.map(RUNG_IDS, (id) => `next:${id}`),
        build: (): LadderHistory => ({ scenarios: Array.map(RUNG_IDS, (id) => FIRST_MISSING[id]) }),
      },
      {
        name: "a single tooling package with Effect and oracles is complete with the rest skipped",
        enters: [
          "complete",
          "skipped:kinds",
          "skipped:ui",
          "skipped:database",
          "skipped:ambientEnv",
          "skipped:effect",
          "skipped:effect-transport",
          "skipped:thinShell",
          "skipped:e2e",
        ],
        build: (): LadderHistory => ({ scenarios: [STARSHIP_SHAPED, NO_EFFECT, FULL] }),
      },
      {
        name: "ui libraries alone skip e2e, and an app beside them needs it",
        enters: ["skipped:e2e", "next:e2e", "libraries-without-app"],
        build: (): LadderHistory => ({ scenarios: [LIBRARIES_ALONE, LIBRARIES_WITH_APP] }),
      },
      {
        name: "a configured pack stays on without its repository signal",
        enters: ["complete", "on-without-signal"],
        build: (): LadderHistory => ({ scenarios: [SIGNAL_FREE] }),
      },
    ],
  },
  resolve: (history): LadderPlan => ({
    repositories: Array.map(history.scenarios, (scenario) => ({
      scenario,
      signals: signalsOf(scenario),
    })),
  }),
  model: (plan): LadderExpected => modelLadder(plan),
  driver: (plan, observe) => {
    observe("load", ladder === THREW ? THREW : "loaded");
    const runs = Array.map(plan.repositories, ({ scenario, signals }) => {
      const config = attempt(() => configOf(scenario));
      return ladder === THREW || config === THREW
        ? { states: THREW, next: THREW }
        : {
            states: attempt(() => statesView(ladder.rungStates(config, signals))),
            next: attempt(() => nextView(ladder.nextRung(config, signals))),
          };
    });
    observe(
      "states",
      Array.map(runs, ({ states }) => states),
    );
    observe(
      "next",
      Array.map(runs, ({ next }) => next),
    );
  },
  check: (_plan, observations, expected) =>
    differs("load", "module load", observed(observations, "load")?.value, "loaded") ??
    differs("states", "rung states", observed(observations, "states")?.value, expected.states) ??
    differs("next", "next rung", observed(observations, "next")?.value, expected.next) ??
    pass,
  reached: (plan) => ladderStates(plan),
  calibrations: [
    {
      name: "a ladder that never skips a rung fails",
      law: "rung states",
      history: {
        constructed:
          "a single tooling package with Effect and oracles is complete with the rest skipped",
      },
      corrupt: (observations, plan) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "states"
            ? {
                ...observation,
                value: Array.map(modelLadder(plan).states, (states) => ({
                  ...states,
                  missing: [...states.missing, ...Array.map(states.skipped, ({ rung: id }) => id)],
                  skipped: [],
                })),
              }
            : observation,
        ),
    },
    {
      name: "a next rung that ignores the ladder order fails",
      law: "next rung",
      history: { constructed: "each rung in turn is the first missing one" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "next" ? { ...observation, value: [] } : observation,
        ),
    },
  ],
});
