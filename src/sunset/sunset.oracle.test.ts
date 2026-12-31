import { differs, fc, oracleProperty, pass, violation } from "@stacbuild/starship/oracle";
import type { Observation, OracleLaw, Verdict } from "@stacbuild/starship/oracle";
import { Array, Option, Order, Record, Result, Schema, String } from "effect";
import { evaluateSunsets, sunsetWaivers } from "./evaluate.ts";
import type { CommandRun, SunsetFinding, SunsetWaivers } from "./evaluate.ts";
import type { Sunset } from "./schema.ts";

const attempt = <A>(run: () => A): A | "threw" => {
  try {
    return run();
  } catch {
    return "threw";
  }
};

const observed = (
  observations: ReadonlyArray<Observation>,
  checkpoint: string,
): Observation | undefined =>
  Option.getOrUndefined(
    Array.findFirst(observations, (observation) => observation.checkpoint === checkpoint),
  );

const API_MANIFEST_BACKSLASHED = globalThis.String.raw`apps\api\package.json`;

const LIB_BACKSLASHED = globalThis.String.raw`lib\b.ts`;

const TRACKED = ["apps/web/package.json", "apps/web/src/a.ts", "apps/api/package.json", "lib/b.ts"];

const ENTRY_PATHS: ReadonlyMap<string, string | null> = new Map([
  ["apps/web", "apps/web"],
  ["./apps/web/", "apps/web"],
  ["apps/web/src/a.ts", "apps/web/src/a.ts"],
  [API_MANIFEST_BACKSLASHED, "apps/api/package.json"],
  ["lib/b.ts", "lib/b.ts"],
  ["gone/c.ts", "gone/c.ts"],
  [".", null],
  ["./", null],
  ["/lib/b.ts", null],
  ["apps/../lib/b.ts", null],
]);

const MANIFESTS: ReadonlyMap<string, string> = new Map([
  ["apps/web/package.json", "apps/web/package.json"],
  ["./apps/web/package.json", "apps/web/package.json"],
  ["apps/api/package.json", "apps/api/package.json"],
  [API_MANIFEST_BACKSLASHED, "apps/api/package.json"],
]);

const LINT_PATHS: ReadonlyMap<string, string | null> = new Map([
  ["apps/web/src/a.ts", "apps/web/src/a.ts"],
  ["./apps/web/src/", "apps/web/src"],
  [LIB_BACKSLASHED, "lib/b.ts"],
  ["gone/c.ts", "gone/c.ts"],
  ["apps/api/package.json", "apps/api/package.json"],
  ["../outside.ts", null],
  ["./", null],
  ["/lib/b.ts", null],
]);

const LINT_RULES = ["starship/boundary-imports", "no-console", "bun:test/expect-expect"];

const TODAYS: ReadonlyMap<string, boolean> = new Map([
  ["2026-06-01", true],
  ["2026-06-02", true],
  ["2026-02-30", false],
  ["2026-6-1", false],
]);

const EXPIRIES: ReadonlyMap<string, boolean> = new Map([
  ["2026-05-31", true],
  ["2026-06-01", true],
  ["2026-06-02", true],
  ["2027-01-15", true],
  ["2026-02-30", false],
  ["2026-13-01", false],
]);

const RANGES: ReadonlyMap<string, boolean> = new Map([
  [">=1.0.0", true],
  ["^1.2 || ~2.x", true],
  ["1.0.0 - 2.0.0", true],
  [">=1.0.0 <2.0.0-rc.1", true],
  ["=1.2.3+build.5", true],
  ["*", true],
  ["not-a-range", false],
  ["1.0.0 ||", false],
  ["  ", false],
  ["1 - 2 - 3", false],
  ["v1.0.0", false],
  [">= 1.0.0", false],
  ["1.2.3.4", false],
]);

const VERSIONS = ["0.9.0", "1.0.0", "2.0.0"];

const PACKAGES = ["p", "q", "r"] as const;

type PackageName = (typeof PACKAGES)[number];

type CommandOutcome = {
  readonly run: CommandRun;
  readonly cause: string | null;
  readonly line: string | null;
};

const COMMANDS: ReadonlyMap<string, CommandOutcome> = new Map([
  ["ready", { run: { exitCode: 0, signalCode: null, stderr: "" }, cause: null, line: null }],
  ["pending", { run: { exitCode: 1, signalCode: null, stderr: "" }, cause: null, line: null }],
  [
    "broken",
    {
      run: { exitCode: 127, signalCode: null, stderr: "sh: broken: not found\nsecond line\n" },
      cause: "exited with code 127",
      line: "sh: broken: not found",
    },
  ],
  [
    "killed",
    {
      run: { exitCode: null, signalCode: "SIGTERM", stderr: "" },
      cause: "terminated by signal SIGTERM",
      line: null,
    },
  ],
  [
    "blank",
    {
      run: { exitCode: 2, signalCode: null, stderr: "  \n " },
      cause: "exited with code 2",
      line: null,
    },
  ],
]);

const IDS = ["s0", "s1", "s2", "s3"];

type TriggerPlan =
  | {
      readonly kind: "semver";
      readonly package: PackageName;
      readonly condition: string;
      readonly expires: string | null;
    }
  | { readonly kind: "command"; readonly run: string; readonly expires: string }
  | { readonly kind: "state"; readonly expires: string };

type DagEdgePlan = {
  readonly manifest: string;
  readonly dependency: string;
  readonly field: "dependencies" | "devDependencies";
};

type ImportPlan = {
  readonly manifest: string;
  readonly specifier: string;
};

type LintPlan = {
  readonly rule: string;
  readonly path: string;
};

type EntryPlan = {
  readonly id: string;
  readonly paths: ReadonlyArray<string>;
  readonly trigger: TriggerPlan;
  readonly quarantine: boolean | null;
  readonly dagEdges: ReadonlyArray<DagEdgePlan>;
  readonly imports: ReadonlyArray<ImportPlan>;
  readonly lint: ReadonlyArray<LintPlan>;
  readonly ownership: ReadonlyArray<string>;
};

type SunsetHistory = {
  readonly today: string;
  readonly warnDue: boolean;
  readonly runCommands: boolean;
  readonly tracked: ReadonlyArray<string>;
  readonly installed: Readonly<Record<PackageName, ReadonlyArray<string>>>;
  readonly satisfying: ReadonlyArray<string>;
  readonly entries: ReadonlyArray<EntryPlan>;
};

const keys = <V>(table: ReadonlyMap<string, V>): ReadonlyArray<string> => [...table.keys()];

const expiresArbitrary = fc.constantFrom(...keys(EXPIRIES));

const triggerArbitrary: fc.Arbitrary<TriggerPlan> = fc.oneof(
  fc.record({
    kind: fc.constant("semver"),
    package: fc.constantFrom(...PACKAGES),
    condition: fc.constantFrom(...keys(RANGES)),
    expires: fc.option(expiresArbitrary, { nil: null }),
  }),
  fc.record({
    kind: fc.constant("command"),
    run: fc.constantFrom(...keys(COMMANDS)),
    expires: expiresArbitrary,
  }),
  fc.record({ kind: fc.constant("state"), expires: expiresArbitrary }),
);

const entryArbitrary: fc.Arbitrary<EntryPlan> = fc.record({
  id: fc.constantFrom(...IDS),
  paths: fc.array(fc.constantFrom(...keys(ENTRY_PATHS)), { minLength: 1, maxLength: 3 }),
  trigger: triggerArbitrary,
  quarantine: fc.option(fc.boolean(), { nil: null }),
  dagEdges: fc.array(
    fc.record({
      manifest: fc.constantFrom(...keys(MANIFESTS)),
      dependency: fc.constantFrom("@x/api", "@x/web"),
      field: fc.constantFrom("dependencies", "devDependencies"),
    }),
    { maxLength: 2 },
  ),
  imports: fc.array(
    fc.record({
      manifest: fc.constantFrom(...keys(MANIFESTS)),
      specifier: fc.constantFrom("@x/api/client", "@x/api"),
    }),
    { maxLength: 2 },
  ),
  lint: fc.array(
    fc.record({
      rule: fc.constantFrom(...LINT_RULES),
      path: fc.constantFrom(...keys(LINT_PATHS)),
    }),
    { maxLength: 3 },
  ),
  ownership: fc.array(fc.constantFrom(...keys(LINT_PATHS)), { maxLength: 4 }),
});

const versionsArbitrary = fc.subarray(VERSIONS);

const historyArbitrary: fc.Arbitrary<SunsetHistory> = fc.record({
  today: fc.constantFrom(...keys(TODAYS)),
  warnDue: fc.boolean(),
  runCommands: fc.boolean(),
  tracked: fc.subarray(TRACKED),
  installed: fc.record({ p: versionsArbitrary, q: versionsArbitrary, r: versionsArbitrary }),
  satisfying: versionsArbitrary,
  entries: fc.array(entryArbitrary, { maxLength: 4 }),
});

const ownerOf = (index: number): string => `owner ${index}`;

const reasonOf = (index: number): string => `reason ${index}`;

const removeOf = (index: number): string => `remove ${index}`;

type WaiverFields = {
  quarantine?: boolean;
  waiveDagEdges?: ReadonlyArray<DagEdgePlan>;
  waiveImports?: ReadonlyArray<ImportPlan>;
  waiveLint?: ReadonlyArray<LintPlan>;
  waiveOwnership?: ReadonlyArray<{ readonly path: string }>;
};

const waiverFields = (plan: EntryPlan): WaiverFields => {
  const fields: WaiverFields = {};
  if (plan.quarantine !== null) {
    fields.quarantine = plan.quarantine;
  }
  if (plan.dagEdges.length > 0) {
    fields.waiveDagEdges = plan.dagEdges;
  }
  if (plan.imports.length > 0) {
    fields.waiveImports = plan.imports;
  }
  if (plan.lint.length > 0) {
    fields.waiveLint = plan.lint;
  }
  if (plan.ownership.length > 0) {
    fields.waiveOwnership = Array.map(plan.ownership, (path) => ({ path }));
  }
  return fields;
};

const sunsetOf = (plan: EntryPlan, index: number): Sunset => {
  const base = {
    id: plan.id,
    paths: plan.paths,
    reason: reasonOf(index),
    remove: removeOf(index),
    owner: ownerOf(index),
    ...waiverFields(plan),
  };
  const trigger = plan.trigger;
  switch (trigger.kind) {
    case "semver": {
      const entry = {
        ...base,
        trigger: {
          kind: "semver" as const,
          package: trigger.package,
          condition: trigger.condition,
        },
      };
      return trigger.expires === null ? entry : { ...entry, expires: trigger.expires };
    }
    case "command":
      return { ...base, trigger: { kind: "command", run: trigger.run }, expires: trigger.expires };
    case "state":
      return { ...base, trigger: { kind: "state", check: "Done" }, expires: trigger.expires };
  }
};

const resolvingGlob =
  (pattern: string) =>
  (path: string): boolean => {
    const segments: Array<string> = [];
    for (const segment of String.split(pattern, "/")) {
      if (segment === "..") {
        segments.pop();
      } else if (segment !== "." && segment !== "") {
        segments.push(segment);
      }
    }
    const resolved = Array.join(segments, "/");
    return resolved === "**"
      ? true
      : String.endsWith("/**")(resolved)
        ? String.startsWith(String.slice(0, -2)(resolved))(path)
        : resolved === path;
  };

type ObservedFinding = {
  readonly level: string;
  readonly kind: string;
  readonly id: string;
  readonly detail: string;
  readonly owner?: string;
  readonly reason?: string;
  readonly remove?: string;
  readonly handoff?: boolean;
};

const summarizeFinding = ({ handoff, ...rest }: SunsetFinding): ObservedFinding =>
  handoff === undefined ? rest : { ...rest, handoff: handoff.length > 0 };

type WaiverSummary = {
  readonly quarantinedPaths: ReadonlyArray<string>;
  readonly imports: ReadonlyArray<{
    readonly sunset: string;
    readonly manifest: string;
    readonly specifier: string;
  }>;
  readonly dagEdges: ReadonlyArray<{
    readonly sunset: string;
    readonly manifest: string;
    readonly dependency: string;
    readonly field: string;
  }>;
  readonly lintOverrides: ReadonlyArray<{
    readonly files: ReadonlyArray<string>;
    readonly rules: ReadonlyArray<readonly [string, string]>;
  }>;
  readonly ownershipPaths: ReadonlyArray<string>;
};

const summarizeWaivers = (waivers: SunsetWaivers): WaiverSummary => ({
  quarantinedPaths: waivers.quarantinedPaths,
  imports: waivers.imports,
  dagEdges: waivers.dagEdges,
  lintOverrides: Array.map(waivers.lintOverrides, (override) => ({
    files: override.files,
    rules: Record.toEntries(override.rules),
  })),
  ownershipPaths: waivers.ownershipPaths,
});

type ActiveSummary = { readonly id: string; readonly paths: ReadonlyArray<string> };

const summarizeActive = ({ id, paths }: ActiveSummary): ActiveSummary => ({ id, paths });

type Outcome = {
  readonly count: number;
  readonly ids: ReadonlyArray<string>;
  readonly findings: ReadonlyArray<ObservedFinding>;
  readonly stale: ReadonlyArray<string>;
  readonly active: ReadonlyArray<ActiveSummary>;
  readonly waivers: WaiverSummary;
  readonly declared: WaiverSummary;
};

type SunsetExpectation = Outcome & {
  readonly ran: ReadonlyArray<string>;
};

const normalOf = (table: ReadonlyMap<string, string | null>, text: string): string | null =>
  table.get(text) ?? null;

const holds = (normal: string, file: string): boolean =>
  file === normal || String.startsWith(`${normal}/`)(file);

const tracks = (history: SunsetHistory, normal: string | null): boolean =>
  normal !== null && Array.some(history.tracked, (file) => holds(normal, file));

const covers = (plan: EntryPlan, file: string): boolean =>
  Array.some(plan.paths, (path) => {
    const normal = normalOf(ENTRY_PATHS, path);
    return normal !== null && holds(normal, file);
  });

const manifestsOf = (plan: EntryPlan): ReadonlyArray<string> =>
  Array.map([...plan.dagEdges, ...plan.imports], (waiver) => waiver.manifest);

const staleOf = (history: SunsetHistory): ReadonlyArray<string> => {
  const untracked = (
    table: ReadonlyMap<string, string | null>,
    texts: ReadonlyArray<string>,
  ): ReadonlyArray<string> =>
    Array.filter(texts, (text) => !tracks(history, normalOf(table, text)));
  const stale = Array.flatMap(history.entries, (plan) => [
    ...untracked(ENTRY_PATHS, plan.paths),
    ...untracked(LINT_PATHS, [...Array.map(plan.lint, ({ path }) => path), ...plan.ownership]),
    ...untracked(MANIFESTS, manifestsOf(plan)),
  ]);
  return Array.sort([...new Set(stale)], Order.String);
};

const livePart = (history: SunsetHistory, plan: EntryPlan): EntryPlan => {
  const hasManifest = ({ manifest }: { readonly manifest: string }): boolean =>
    tracks(history, normalOf(MANIFESTS, manifest));
  return {
    ...plan,
    paths: Array.filter(plan.paths, (path) => tracks(history, normalOf(ENTRY_PATHS, path))),
    dagEdges: Array.filter(plan.dagEdges, hasManifest),
    imports: Array.filter(plan.imports, hasManifest),
    lint: Array.filter(plan.lint, ({ path }) => tracks(history, normalOf(LINT_PATHS, path))),
    ownership: Array.filter(plan.ownership, (path) => tracks(history, normalOf(LINT_PATHS, path))),
  };
};

const revokedIds = (findings: ReadonlyArray<ObservedFinding>): ReadonlySet<string> =>
  new Set(
    Array.map(
      Array.filter(findings, ({ level, kind }) => level === "fail" && kind !== "orphan"),
      ({ id }) => id,
    ),
  );

const activePlans = (
  history: SunsetHistory,
  findings: ReadonlyArray<ObservedFinding>,
): ReadonlyArray<EntryPlan> => {
  const revoked = revokedIds(findings);
  return Array.filter(
    Array.map(
      Array.filter(history.entries, (plan) => !revoked.has(plan.id)),
      (plan) => livePart(history, plan),
    ),
    (plan) => plan.paths.length > 0,
  );
};

const NO_WAIVERS: WaiverSummary = {
  quarantinedPaths: [],
  imports: [],
  dagEdges: [],
  lintOverrides: [],
  ownershipPaths: [],
};

const localeOrder: Order.Order<string> = (a, b) => String.localeCompare(b)(a);

const declaredOf = (plans: ReadonlyArray<EntryPlan>): WaiverSummary => {
  const lint = new Map<string, Set<string>>();
  for (const waiver of Array.flatMap(plans, (plan) => plan.lint)) {
    const normal = normalOf(LINT_PATHS, waiver.path);
    if (normal !== null) {
      lint.set(normal, new Set([...(lint.get(normal) ?? []), waiver.rule]));
    }
  }
  return {
    quarantinedPaths: Array.flatMap(plans, (plan) => (plan.quarantine === true ? plan.paths : [])),
    imports: Array.flatMap(plans, (plan) =>
      Array.map(plan.imports, (waiver) => ({
        sunset: plan.id,
        manifest: MANIFESTS.get(waiver.manifest) ?? waiver.manifest,
        specifier: waiver.specifier,
      })),
    ),
    dagEdges: Array.flatMap(plans, (plan) =>
      Array.map(plan.dagEdges, (waiver) => ({
        sunset: plan.id,
        manifest: MANIFESTS.get(waiver.manifest) ?? waiver.manifest,
        dependency: waiver.dependency,
        field: waiver.field,
      })),
    ),
    lintOverrides: Array.map([...lint], ([normal, rules]) => ({
      files: [normal, `${normal}/**`],
      rules: Array.map(Array.sort([...rules], localeOrder), (rule) => [rule, "off"] as const),
    })),
    ownershipPaths: [
      ...new Set(
        Array.flatMap(plans, (plan) =>
          Array.flatMap(plan.ownership, (path) => {
            const normal = normalOf(LINT_PATHS, path);
            return normal === null ? [] : [normal];
          }),
        ),
      ),
    ],
  };
};

const dueFinding = (
  level: string,
  kind: string,
  plan: EntryPlan,
  index: number,
  detail: string,
): ObservedFinding => ({
  level,
  kind,
  id: plan.id,
  detail,
  owner: ownerOf(index),
  reason: reasonOf(index),
  remove: removeOf(index),
  handoff: true,
});

const ownedFailure = (
  kind: string,
  plan: EntryPlan,
  index: number,
  detail: string,
): ObservedFinding => ({
  level: "fail",
  kind,
  id: plan.id,
  detail,
  owner: ownerOf(index),
  handoff: true,
});

const bareFailure = (plan: EntryPlan, detail: string): ObservedFinding => ({
  level: "fail",
  kind: "schema",
  id: plan.id,
  detail,
});

const semverVerdicts = (
  history: SunsetHistory,
  plan: EntryPlan,
  index: number,
  due: string,
): ReadonlyArray<ObservedFinding> => {
  const trigger = plan.trigger;
  if (trigger.kind !== "semver") {
    return [];
  }
  if (RANGES.get(trigger.condition) !== true) {
    return [
      bareFailure(
        plan,
        `invalid semver condition "${trigger.condition}" for package ${trigger.package}`,
      ),
    ];
  }
  const versions = history.installed[trigger.package];
  if (versions.length === 0) {
    return [
      ownedFailure(
        "schema",
        plan,
        index,
        `cannot resolve exact installed version for package "${trigger.package}"`,
      ),
    ];
  }
  if (!Array.every(versions, (version) => history.satisfying.includes(version))) {
    return [];
  }
  const listed = Array.join(
    Array.map(versions, (version) => `${trigger.package}@${version}`),
    ", ",
  );
  const verb = versions.length > 1 ? "all satisfy" : "satisfies";
  return [
    dueFinding(
      due,
      "semver",
      plan,
      index,
      `retirement trigger satisfied: ${listed} ${verb} ${trigger.condition}`,
    ),
  ];
};

const commandVerdicts = (
  history: SunsetHistory,
  plan: EntryPlan,
  index: number,
  due: string,
): ReadonlyArray<ObservedFinding> => {
  const trigger = plan.trigger;
  const outcome = trigger.kind === "command" ? COMMANDS.get(trigger.run) : undefined;
  if (trigger.kind !== "command" || outcome === undefined || !history.runCommands) {
    return [];
  }
  if (outcome.run.exitCode === 0) {
    return [dueFinding(due, "command", plan, index, `retirement command exited 0: ${trigger.run}`)];
  }
  return outcome.cause === null
    ? []
    : [
        ownedFailure(
          "command-error",
          plan,
          index,
          `retirement command failed (${outcome.cause}): ${trigger.run}${outcome.line === null ? "" : ` (${outcome.line})`}`,
        ),
      ];
};

const pathWaiverVerdicts = (
  history: SunsetHistory,
  plan: EntryPlan,
  index: number,
  label: string,
  path: string,
): ReadonlyArray<ObservedFinding> => {
  const normal = normalOf(LINT_PATHS, path);
  if (normal === null) {
    return [ownedFailure("schema", plan, index, `${label} must stay a repo-relative path`)];
  }
  return [
    ...(tracks(history, normal)
      ? []
      : [ownedFailure("orphan", plan, index, `${label} matches no tracked repository file`)]),
    ...(covers(plan, normal)
      ? []
      : [ownedFailure("schema", plan, index, `${label} is not covered by this entry's paths`)]),
  ];
};

const entryVerdicts = (
  history: SunsetHistory,
  plan: EntryPlan,
  index: number,
  due: string,
): ReadonlyArray<ObservedFinding> => {
  const expires = plan.trigger.expires;
  const expiresValid = expires === null || EXPIRIES.get(expires) === true;
  const manifests = [
    ...new Set(Array.map([...plan.dagEdges, ...plan.imports], (waiver) => waiver.manifest)),
  ];
  return [
    ...(expiresValid ? [] : [bareFailure(plan, `invalid expires date: ${expires}`)]),
    ...Array.flatMap(manifests, (manifest) =>
      covers(plan, MANIFESTS.get(manifest) ?? manifest)
        ? []
        : [
            ownedFailure(
              "schema",
              plan,
              index,
              `waiver manifest ${manifest} is not covered by this entry's paths`,
            ),
          ],
    ),
    ...Array.flatMap(plan.lint, (waiver) =>
      pathWaiverVerdicts(
        history,
        plan,
        index,
        `lint waiver ${waiver.rule} at ${waiver.path}`,
        waiver.path,
      ),
    ),
    ...Array.flatMap(plan.ownership, (path) =>
      pathWaiverVerdicts(history, plan, index, `ownership waiver at ${path}`, path),
    ),
    ...Array.flatMap(plan.paths, (path) =>
      tracks(history, normalOf(ENTRY_PATHS, path))
        ? []
        : [
            ownedFailure(
              "orphan",
              plan,
              index,
              `path matches no tracked repository file (${path})`,
            ),
          ],
    ),
    ...semverVerdicts(history, plan, index, due),
    ...commandVerdicts(history, plan, index, due),
    ...(expires !== null && expiresValid && expires <= history.today
      ? [dueFinding(due, "expired", plan, index, `expired on ${expires} (today: ${history.today})`)]
      : []),
  ];
};

const expectedOutcome = (history: SunsetHistory): SunsetExpectation => {
  const declared = declaredOf(history.entries);
  if (TODAYS.get(history.today) !== true) {
    return {
      count: 0,
      ids: [],
      findings: [
        {
          level: "fail",
          kind: "schema",
          id: "sunsets.yaml",
          detail: `invalid today date passed to checkSunsets: ${history.today}`,
        },
      ],
      stale: [],
      active: [],
      waivers: NO_WAIVERS,
      declared,
      ran: [],
    };
  }
  const due = history.warnDue ? "warn" : "fail";
  const findings = Array.flatMap(history.entries, (plan, index) =>
    Option.getOrElse(
      Array.findFirstIndex(history.entries, (other) => other.id === plan.id),
      () => -1,
    ) < index
      ? [bareFailure(plan, "duplicate sunset id")]
      : entryVerdicts(history, plan, index, due),
  );
  const active = activePlans(history, findings);
  const ran = history.runCommands
    ? Array.flatMap(history.entries, (plan, index) =>
        plan.trigger.kind === "command" &&
        Option.getOrElse(
          Array.findFirstIndex(history.entries, (other) => other.id === plan.id),
          () => -1,
        ) === index
          ? [plan.trigger.run]
          : [],
      )
    : [];
  return {
    count: history.entries.length,
    ids: Array.map(history.entries, (plan) => plan.id),
    findings,
    stale: staleOf(history),
    active: Array.map(active, summarizeActive),
    waivers: declaredOf(active),
    declared,
    ran,
  };
};

const drive = (history: SunsetHistory, observe: (checkpoint: string, value: unknown) => void) => {
  const ran: Array<string> = [];
  const entries = Array.map(history.entries, sunsetOf);
  observe(
    "evaluation",
    attempt((): Outcome => {
      const evaluation = evaluateSunsets(entries, {
        today: history.today,
        warnDue: history.warnDue,
        trackedFiles: history.tracked,
        glob: resolvingGlob,
        versions: (name) => {
          const known = Option.getOrUndefined(
            Array.findFirst(PACKAGES, (candidate) => candidate === name),
          );
          return known === undefined ? [] : history.installed[known];
        },
        satisfies: (version) => history.satisfying.includes(version),
        runCommand: history.runCommands
          ? (run) => {
              ran.push(run);
              return COMMANDS.get(run)?.run ?? { exitCode: 1, signalCode: null, stderr: "" };
            }
          : undefined,
      });
      return {
        count: evaluation.count,
        ids: Array.map(evaluation.entries, (entry) => entry.id),
        findings: Array.map(evaluation.findings, summarizeFinding),
        stale: Array.sort(evaluation.stale ?? [], Order.String),
        active: Array.map(evaluation.active, summarizeActive),
        waivers: summarizeWaivers(evaluation.waivers),
        declared: summarizeWaivers(sunsetWaivers(entries)),
      };
    }),
  );
  observe("commands", ran);
};

const ObservedFindingSchema = Schema.Struct({
  level: Schema.String,
  kind: Schema.String,
  id: Schema.String,
  detail: Schema.String,
  owner: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  remove: Schema.optionalKey(Schema.String),
  handoff: Schema.optionalKey(Schema.Boolean),
});

const ObservedWaivers = Schema.Struct({
  quarantinedPaths: Schema.Array(Schema.String),
  imports: Schema.Array(
    Schema.Struct({ sunset: Schema.String, manifest: Schema.String, specifier: Schema.String }),
  ),
  dagEdges: Schema.Array(
    Schema.Struct({
      sunset: Schema.String,
      manifest: Schema.String,
      dependency: Schema.String,
      field: Schema.String,
    }),
  ),
  lintOverrides: Schema.Array(
    Schema.Struct({
      files: Schema.Array(Schema.String),
      rules: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
    }),
  ),
  ownershipPaths: Schema.Array(Schema.String),
});

const ObservedOutcome = Schema.Struct({
  count: Schema.Finite,
  ids: Schema.Array(Schema.String),
  findings: Schema.Array(ObservedFindingSchema),
  stale: Schema.Array(Schema.String),
  active: Schema.Array(Schema.Struct({ id: Schema.String, paths: Schema.Array(Schema.String) })),
  waivers: ObservedWaivers,
  declared: ObservedWaivers,
});

type ObservedOutcome = typeof ObservedOutcome.Type;

const outcomeOf = (value: unknown): ObservedOutcome | undefined =>
  Result.getOrUndefined(
    Schema.decodeUnknownResult(ObservedOutcome)(value, { onExcessProperty: "error" }),
  );

const evaluationOf = (observations: ReadonlyArray<Observation>): Observation | undefined =>
  observed(observations, "evaluation");

const withOutcome =
  (change: (outcome: ObservedOutcome) => ObservedOutcome) =>
  (observations: ReadonlyArray<Observation>): ReadonlyArray<Observation> =>
    Array.map(observations, (observation) => {
      const outcome =
        observation.checkpoint === "evaluation" ? outcomeOf(observation.value) : undefined;
      return outcome === undefined ? observation : { ...observation, value: change(outcome) };
    });

const VERDICTS_LAW = {
  statement: Array.join(
    [
      "The check first confirms that today is a real date.",
      "It then judges each entry in order and reports:",
      "- Duplicate ids, invalid expiry dates, and passed ones.",
      "- Waivers outside the entry's paths or outside the repository.",
      "- Orphaned paths. An empty, escaping, or absolute path never matches.",
      "- Version triggers with bad syntax, a bad version, or a satisfied range.",
      "- Command triggers, after one run per id. Exit 0 means due and exit 1 means pending.",
      "- Any other exit, with its code or signal and its error output.",
      "A finding names the owner and handoff. A due finding adds the reason and what to remove.",
      "When due entries only warn, due findings become warnings. All other failures still fail.",
    ],
    "\n",
  ),
  authority:
    "Starship v2 blueprint, section 1.4 (SV3 self-oracles): `expires` boundaries and trigger verdicts for @stacbuild/starship/sunset, and the sunsets.yaml schema descriptions (command triggers exit 0 when ready and 1 while pending; paths must match a tracked file; waiver manifests, lint paths, and ownership paths must be covered by paths).",
  limits:
    "Entries come from fixed pools of four ids, ten entry paths, four manifests, eight lint paths, three rules, six expiry dates, four todays, thirteen ranges, three versions, and five command outcomes; tracked files are a subset of four files. The glob, version lookup, semver satisfaction, and command runner are injected: the oracle's glob resolves `.`, `..`, and leading `/` and matches literally with a trailing `**`, satisfaction ignores the range, and the law does not establish how the Bun shell lists files, reads versions, or spawns commands.",
} satisfies OracleLaw;

const REVOCATION_LAW = {
  statement: Array.join(
    [
      "An entry stays active while no failure other than an orphan carries its id.",
      "- A schema error or a broken command revokes every waiver of that id.",
      "- A due trigger or expiry revokes them too, unless due entries only warn.",
      "A path or manifest is stale when it matches no tracked file.",
      "- The report lists each stale path and manifest once.",
      "- An active entry drops its stale paths and their waivers, and keeps the others.",
      "- An entry with only stale paths waives nothing.",
      "Active waivers keep entry order:",
      "- Manifests come in normal form.",
      "- Each path inside the repository gets sorted lint rules, for itself and everything below it.",
      "- Each owned path inside the repository appears once, in normal form.",
      "The waiver list applies these rules across all entries.",
      "It never widens a waiver beyond the active entries.",
    ],
    "\n",
  ),
  authority:
    "Starship v2 blueprint, sections 1.2 (`Starship.sunsets`: active non-expired waivers) and 1.4 (strict waiver revocation when any finding fails), the hotfix rule that `--warn-due` downgrades due sunsets to warnings on main deploys, and Starship M3 blueprint, section 5 (`waiveOwnership` paths leave strict oracle ownership while their entry is active). Issue #217 (stacbuild/starship): a stale path still fails the check, and the other live paths and waivers of its valid, unexpired entry stay active.",
  limits:
    "Same pools and injected facts as the verdicts law. The law covers what evaluateSunsets and sunsetWaivers return; it does not establish how the CLI or the Oxlint config apply the waivers.",
} satisfies OracleLaw;

const S_EXPIRES_BEFORE = "expires-before-today";
const S_EXPIRES_TODAY = "expires-on-today";
const S_EXPIRES_AFTER = "expires-after-today";
const S_INVALID_EXPIRES = "invalid-expires";
const S_INVALID_TODAY = "invalid-today";
const S_SEMVER_ONE = "semver-satisfied-by-one-version";
const S_SEMVER_ALL = "semver-satisfied-by-every-version";
const S_SEMVER_PARTIAL = "semver-satisfied-by-some-versions";
const S_SEMVER_UNRESOLVED = "semver-version-unresolved";
const S_SEMVER_INVALID = "semver-range-invalid";
const S_COMMAND_READY = "command-exits-zero";
const S_COMMAND_PENDING = "command-exits-one";
const S_COMMAND_FAILED = "command-fails-with-stderr";
const S_COMMAND_BLANK = "command-fails-with-blank-stderr";
const S_COMMAND_SIGNAL = "command-killed-by-signal";
const S_COMMAND_SKIPPED = "commands-skipped";
const S_ORPHAN = "orphan-path";
const S_ESCAPING_PATH = "path-leaves-repository";
const S_UNCOVERED_MANIFEST = "waiver-manifest-uncovered";
const S_LINT_ESCAPING = "lint-path-leaves-repository";
const S_LINT_ORPHAN = "lint-path-orphan";
const S_LINT_UNCOVERED = "lint-path-uncovered";
const S_OWNERSHIP_ESCAPING = "ownership-path-leaves-repository";
const S_OWNERSHIP_ORPHAN = "ownership-path-orphan";
const S_OWNERSHIP_UNCOVERED = "ownership-path-uncovered";
const S_DUPLICATE = "duplicate-id";
const S_WARN_DUE = "warn-due-downgrades-due";
const S_WARN_DUE_FAILS = "warn-due-keeps-failures";

const isFirst = (history: SunsetHistory, plan: EntryPlan, index: number): boolean =>
  Option.getOrElse(
    Array.findFirstIndex(history.entries, (other) => other.id === plan.id),
    () => -1,
  ) === index;

const expiryState = (history: SunsetHistory, expires: string | null): ReadonlyArray<string> => {
  if (expires === null) {
    return [];
  }
  if (EXPIRIES.get(expires) !== true) {
    return [S_INVALID_EXPIRES];
  }
  return [
    expires < history.today
      ? S_EXPIRES_BEFORE
      : expires === history.today
        ? S_EXPIRES_TODAY
        : S_EXPIRES_AFTER,
  ];
};

const triggerState = (history: SunsetHistory, trigger: TriggerPlan): ReadonlyArray<string> => {
  if (trigger.kind === "semver") {
    const versions = history.installed[trigger.package];
    const satisfied = Array.filter(versions, (version) => history.satisfying.includes(version));
    if (RANGES.get(trigger.condition) !== true) {
      return [S_SEMVER_INVALID];
    }
    if (versions.length === 0) {
      return [S_SEMVER_UNRESOLVED];
    }
    if (satisfied.length === versions.length) {
      return [versions.length === 1 ? S_SEMVER_ONE : S_SEMVER_ALL];
    }
    return satisfied.length > 0 ? [S_SEMVER_PARTIAL] : [];
  }
  if (trigger.kind === "command") {
    if (!history.runCommands) {
      return [S_COMMAND_SKIPPED];
    }
    const outcome = COMMANDS.get(trigger.run);
    return outcome?.run.exitCode === 0
      ? [S_COMMAND_READY]
      : outcome?.run.exitCode === 1
        ? [S_COMMAND_PENDING]
        : outcome?.run.signalCode !== null
          ? [S_COMMAND_SIGNAL]
          : outcome.line === null
            ? [S_COMMAND_BLANK]
            : [S_COMMAND_FAILED];
  }
  return [];
};

const waiverStates = (history: SunsetHistory, plan: EntryPlan): ReadonlyArray<string> => [
  ...Array.flatMap(plan.paths, (path) => {
    const normal = normalOf(ENTRY_PATHS, path);
    return normal === null ? [S_ESCAPING_PATH] : tracks(history, normal) ? [] : [S_ORPHAN];
  }),
  ...Array.flatMap([...plan.dagEdges, ...plan.imports], (waiver) =>
    covers(plan, MANIFESTS.get(waiver.manifest) ?? waiver.manifest) ? [] : [S_UNCOVERED_MANIFEST],
  ),
  ...Array.flatMap(plan.lint, (waiver) => {
    const normal = normalOf(LINT_PATHS, waiver.path);
    if (normal === null) {
      return [S_LINT_ESCAPING];
    }
    return [
      ...(tracks(history, normal) ? [] : [S_LINT_ORPHAN]),
      ...(covers(plan, normal) ? [] : [S_LINT_UNCOVERED]),
    ];
  }),
  ...Array.flatMap(plan.ownership, (path) => {
    const normal = normalOf(LINT_PATHS, path);
    if (normal === null) {
      return [S_OWNERSHIP_ESCAPING];
    }
    return [
      ...(tracks(history, normal) ? [] : [S_OWNERSHIP_ORPHAN]),
      ...(covers(plan, normal) ? [] : [S_OWNERSHIP_UNCOVERED]),
    ];
  }),
];

const verdictStates = (history: SunsetHistory, expected: SunsetExpectation): Array<string> => {
  if (TODAYS.get(history.today) !== true) {
    return [S_INVALID_TODAY];
  }
  const hit = Array.flatMap(history.entries, (plan, index) =>
    isFirst(history, plan, index)
      ? [
          ...expiryState(history, plan.trigger.expires),
          ...triggerState(history, plan.trigger),
          ...waiverStates(history, plan),
        ]
      : [S_DUPLICATE],
  );
  if (history.warnDue && Array.some(expected.findings, (finding) => finding.level === "warn")) {
    hit.push(S_WARN_DUE);
  }
  if (history.warnDue && Array.some(expected.findings, (finding) => finding.level === "fail")) {
    hit.push(S_WARN_DUE_FAILS);
  }
  return hit;
};

const STATE_LATER: TriggerPlan = { kind: "state", expires: "2027-01-15" };

const plan = (
  id: string,
  paths: ReadonlyArray<string>,
  trigger: TriggerPlan,
  extra: Partial<
    Pick<EntryPlan, "quarantine" | "dagEdges" | "imports" | "lint" | "ownership">
  > = {},
): EntryPlan => ({
  id,
  paths,
  trigger,
  quarantine: null,
  dagEdges: [],
  imports: [],
  lint: [],
  ownership: [],
  ...extra,
});

const scene = (
  entries: ReadonlyArray<EntryPlan>,
  settings: Partial<Omit<SunsetHistory, "entries">> = {},
): SunsetHistory => ({
  today: "2026-06-01",
  warnDue: false,
  runCommands: true,
  tracked: TRACKED,
  installed: { p: [], q: [], r: [] },
  satisfying: [],
  entries,
  ...settings,
});

const semver = (pkg: PackageName, condition: string): TriggerPlan => ({
  kind: "semver",
  package: pkg,
  condition,
  expires: null,
});

const command = (run: string): TriggerPlan => ({ kind: "command", run, expires: "2027-01-15" });

const expiring = (expires: string): TriggerPlan => ({ kind: "state", expires });

type Verdicts = {
  readonly count: number;
  readonly ids: ReadonlyArray<string>;
  readonly findings: ReadonlyArray<ObservedFinding>;
};

const verdictsOf = ({ count, ids, findings }: Verdicts): Verdicts => ({ count, ids, findings });

oracleProperty({
  id: "sunset-verdicts",
  owns: ["src/sunset/evaluate.ts"],
  law: VERDICTS_LAW,
  histories: {
    arbitrary: historyArbitrary,
    runs: 200,
    fixedSeeds: [1],
    states: [
      S_EXPIRES_BEFORE,
      S_EXPIRES_TODAY,
      S_EXPIRES_AFTER,
      S_INVALID_EXPIRES,
      S_INVALID_TODAY,
      S_SEMVER_ONE,
      S_SEMVER_ALL,
      S_SEMVER_PARTIAL,
      S_SEMVER_UNRESOLVED,
      S_SEMVER_INVALID,
      S_COMMAND_READY,
      S_COMMAND_PENDING,
      S_COMMAND_FAILED,
      S_COMMAND_BLANK,
      S_COMMAND_SIGNAL,
      S_COMMAND_SKIPPED,
      S_ORPHAN,
      S_ESCAPING_PATH,
      S_UNCOVERED_MANIFEST,
      S_LINT_ESCAPING,
      S_LINT_ORPHAN,
      S_LINT_UNCOVERED,
      S_OWNERSHIP_ESCAPING,
      S_OWNERSHIP_ORPHAN,
      S_OWNERSHIP_UNCOVERED,
      S_DUPLICATE,
      S_WARN_DUE,
      S_WARN_DUE_FAILS,
    ],
    constructed: [
      {
        name: "expiry before, on, and after today",
        enters: [S_EXPIRES_BEFORE, S_EXPIRES_TODAY, S_EXPIRES_AFTER],
        build: () =>
          scene([
            plan("s0", ["lib/b.ts"], expiring("2026-05-31")),
            plan("s1", ["lib/b.ts"], expiring("2026-06-01")),
            plan("s2", ["lib/b.ts"], expiring("2026-06-02")),
          ]),
      },
      {
        name: "an impossible expiry date",
        enters: [S_INVALID_EXPIRES],
        build: () => scene([plan("s0", ["lib/b.ts"], expiring("2026-02-30"))]),
      },
      {
        name: "an impossible today",
        enters: [S_INVALID_TODAY],
        build: () =>
          scene([plan("s0", ["gone/c.ts"], expiring("2026-05-31"))], { today: "2026-02-30" }),
      },
      {
        name: "semver over one version, every version, no version, and a bad range",
        enters: [S_SEMVER_ONE, S_SEMVER_ALL, S_SEMVER_UNRESOLVED, S_SEMVER_INVALID],
        build: () =>
          scene(
            [
              plan("s0", ["lib/b.ts"], semver("p", ">=1.0.0")),
              plan("s1", ["lib/b.ts"], semver("q", "^1.2 || ~2.x")),
              plan("s2", ["lib/b.ts"], semver("r", "*")),
              plan("s3", ["lib/b.ts"], semver("p", "1.0.0 ||")),
            ],
            {
              installed: { p: ["1.0.0"], q: ["1.0.0", "2.0.0"], r: [] },
              satisfying: ["1.0.0", "2.0.0"],
            },
          ),
      },
      {
        name: "a semver range that one of two versions misses",
        enters: [S_SEMVER_PARTIAL],
        build: () =>
          scene([plan("s0", ["lib/b.ts"], semver("q", ">=1.0.0"))], {
            installed: { p: [], q: ["0.9.0", "1.0.0"], r: [] },
            satisfying: ["1.0.0"],
          }),
      },
      {
        name: "commands that exit 0, exit 1, fail, and are killed",
        enters: [S_COMMAND_READY, S_COMMAND_PENDING, S_COMMAND_FAILED, S_COMMAND_SIGNAL],
        build: () =>
          scene([
            plan("s0", ["lib/b.ts"], command("ready")),
            plan("s1", ["lib/b.ts"], command("pending")),
            plan("s2", ["lib/b.ts"], command("broken")),
            plan("s3", ["lib/b.ts"], command("killed")),
          ]),
      },
      {
        name: "a command failing with only whitespace on stderr",
        enters: [S_COMMAND_BLANK],
        build: () => scene([plan("s0", ["lib/b.ts"], command("blank"))]),
      },
      {
        name: "a ready command with commands skipped",
        enters: [S_COMMAND_SKIPPED],
        build: () => scene([plan("s0", ["lib/b.ts"], command("ready"))], { runCommands: false }),
      },
      {
        name: "orphaned and escaping paths with broken waivers",
        enters: [
          S_ORPHAN,
          S_ESCAPING_PATH,
          S_UNCOVERED_MANIFEST,
          S_LINT_ESCAPING,
          S_LINT_ORPHAN,
          S_LINT_UNCOVERED,
          S_OWNERSHIP_ESCAPING,
          S_OWNERSHIP_ORPHAN,
          S_OWNERSHIP_UNCOVERED,
        ],
        build: () =>
          scene([
            plan("s0", ["gone/c.ts", "/lib/b.ts", "."], STATE_LATER),
            plan("s1", ["apps/web"], STATE_LATER, {
              dagEdges: [
                {
                  manifest: API_MANIFEST_BACKSLASHED,
                  dependency: "@x/api",
                  field: "dependencies",
                },
              ],
              lint: [
                { rule: "no-console", path: "../outside.ts" },
                { rule: "no-console", path: "gone/c.ts" },
                { rule: "no-console", path: LIB_BACKSLASHED },
              ],
              ownership: ["/lib/b.ts", "gone/c.ts", LIB_BACKSLASHED],
            }),
          ]),
      },
      {
        name: "a repeated id",
        enters: [S_DUPLICATE],
        build: () =>
          scene([
            plan("s0", ["lib/b.ts"], STATE_LATER),
            plan("s0", ["gone/c.ts"], command("ready")),
          ]),
      },
      {
        name: "warn-due over a due entry and an orphan",
        enters: [S_WARN_DUE, S_WARN_DUE_FAILS],
        build: () =>
          scene(
            [
              plan("s0", ["lib/b.ts"], expiring("2026-05-31")),
              plan("s1", ["gone/c.ts"], STATE_LATER),
            ],
            { warnDue: true },
          ),
      },
    ],
  },
  model: (history: SunsetHistory): SunsetExpectation => expectedOutcome(history),
  driver: drive,
  check: (_history, observations, expected) => {
    const raw = evaluationOf(observations)?.value;
    const outcome = outcomeOf(raw);
    return (
      differs(
        "evaluation",
        "verdicts",
        outcome === undefined ? raw : verdictsOf(outcome),
        verdictsOf(expected),
      ) ??
      differs(
        "commands",
        "command runs",
        observed(observations, "commands")?.value,
        expected.ran,
      ) ??
      pass
    );
  },
  reached: (history, _observations, expected) => verdictStates(history, expected),
  calibrations: [
    {
      name: "treating an expiry on today as not yet due fails",
      law: "verdicts",
      history: { constructed: "expiry before, on, and after today" },
      corrupt: withOutcome((outcome) => ({
        ...outcome,
        findings: Array.filter(outcome.findings, (finding) => finding.id !== "s1"),
      })),
    },
    {
      name: "downgrading an orphan under warn-due fails",
      law: "verdicts",
      history: { constructed: "warn-due over a due entry and an orphan" },
      corrupt: withOutcome((outcome) => ({
        ...outcome,
        findings: Array.map(outcome.findings, (finding) => ({ ...finding, level: "warn" })),
      })),
    },
    {
      name: "running a command while commands are skipped fails",
      law: "command runs",
      history: { constructed: "a ready command with commands skipped" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "commands"
            ? { ...observation, value: ["ready"] }
            : observation,
        ),
    },
  ],
});

const R_ACTIVE = "clean-entry-waives";
const R_REVOKED = "failing-entry-revoked";
const R_EXPIRED_REVOKED = "expired-entry-revoked";
const R_WARN_DUE_KEEPS = "warn-due-keeps-waivers";
const R_DUPLICATE_REVOKES = "repeated-id-revokes-first-entry";
const R_LINT_MERGED = "lint-rules-merge-on-one-path";
const R_NORMALIZED = "waiver-paths-normalized";
const R_ESCAPING_DROPPED = "escaping-lint-path-dropped";
const R_QUARANTINE_ACTIVE = "quarantine-active";
const R_QUARANTINE_REVOKED = "quarantine-revoked";
const R_OWNERSHIP_ACTIVE = "ownership-waived-once-per-path";
const R_OWNERSHIP_REVOKED = "ownership-waiver-revoked";
const R_OWNERSHIP_ESCAPING_DROPPED = "escaping-ownership-path-dropped";
const R_STALE_PATH = "stale-path-beside-live-path";
const R_STALE_LINT = "stale-lint-path-beside-live-one";
const R_STALE_OWNERSHIP = "stale-ownership-path-beside-live-one";
const R_STALE_IMPORT = "stale-import-manifest-beside-live-one";
const R_STALE_EDGE = "stale-edge-manifest-beside-live-one";
const R_STALE_REPEATED = "stale-path-listed-once";
const R_ALL_STALE = "only-stale-paths-revoked";
const R_STALE_WARN_DUE = "warn-due-keeps-live-waivers-beside-stale-path";
const R_STALE_EXPIRED = "expiry-beside-stale-path-revoked";
const R_STALE_SCHEMA = "schema-error-beside-stale-path-revoked";
const R_STALE_COMMAND = "broken-command-beside-stale-path-revoked";

const declares = (plan: EntryPlan): boolean =>
  plan.quarantine === true ||
  plan.dagEdges.length + plan.imports.length + plan.lint.length + plan.ownership.length > 0;

const isPart = (part: number, whole: number): boolean => part > 0 && part < whole;

const staleStates = (
  entry: EntryPlan,
  live: EntryPlan,
  own: ReadonlyArray<ObservedFinding>,
): ReadonlyArray<string> => {
  if (live.paths.length === 0) {
    return [R_ALL_STALE];
  }
  if (live.paths.length === entry.paths.length) {
    return [];
  }
  const failsWith = (kind: string): boolean =>
    Array.some(own, (finding) => finding.level === "fail" && finding.kind === kind);
  const revoked = revokedIds(own).size > 0;
  const reached: ReadonlyArray<readonly [string, boolean]> = [
    [R_STALE_PATH, !revoked],
    [R_STALE_LINT, !revoked && isPart(live.lint.length, entry.lint.length)],
    [R_STALE_OWNERSHIP, !revoked && isPart(live.ownership.length, entry.ownership.length)],
    [R_STALE_IMPORT, !revoked && isPart(live.imports.length, entry.imports.length)],
    [R_STALE_EDGE, !revoked && isPart(live.dagEdges.length, entry.dagEdges.length)],
    [
      R_STALE_WARN_DUE,
      !revoked && declares(live) && Array.some(own, (finding) => finding.level === "warn"),
    ],
    [R_STALE_EXPIRED, failsWith("expired")],
    [R_STALE_SCHEMA, failsWith("schema")],
    [R_STALE_COMMAND, failsWith("command-error")],
  ];
  return Array.flatMap(reached, ([state, entered]) => (entered ? [state] : []));
};

const revocationStates = (history: SunsetHistory, expected: SunsetExpectation): Array<string> => {
  if (TODAYS.get(history.today) !== true) {
    return [];
  }
  const active = activePlans(history, expected.findings);
  const hit = Array.flatMap(history.entries, (entry, index) => {
    const own = Array.filter(expected.findings, (finding) => finding.id === entry.id);
    const live = livePart(history, entry);
    const revoked = !Array.some(active, (plan) => plan.id === entry.id);
    return Array.filter(
      [
        ...staleStates(entry, live, own),
        ...(declares(entry) && revoked
          ? [
              R_REVOKED,
              ...(!history.warnDue && Array.some(own, (finding) => finding.kind === "expired")
                ? [R_EXPIRED_REVOKED]
                : []),
              ...(isFirst(history, entry, index) &&
              Array.some(own, (finding) => finding.detail === "duplicate sunset id")
                ? [R_DUPLICATE_REVOKES]
                : []),
            ]
          : []),
        ...(declares(live) && !revoked
          ? [
              R_ACTIVE,
              ...(Array.some(own, (finding) => finding.level === "warn") ? [R_WARN_DUE_KEEPS] : []),
            ]
          : []),
        ...(entry.quarantine === true
          ? [revoked ? R_QUARANTINE_REVOKED : R_QUARANTINE_ACTIVE]
          : []),
        ...(!revoked &&
        (Array.some(manifestsOf(live), (manifest) => MANIFESTS.get(manifest) !== manifest) ||
          Array.some(
            [...Array.map(live.lint, (waiver) => waiver.path), ...live.ownership],
            (path) => normalOf(LINT_PATHS, path) !== path,
          ))
          ? [R_NORMALIZED]
          : []),
        ...(Array.some(entry.lint, (waiver) => normalOf(LINT_PATHS, waiver.path) === null)
          ? [R_ESCAPING_DROPPED]
          : []),
        ...(entry.ownership.length > 0 ? [revoked ? R_OWNERSHIP_REVOKED : ""] : []),
        ...(Array.some(entry.ownership, (path) => normalOf(LINT_PATHS, path) === null)
          ? [R_OWNERSHIP_ESCAPING_DROPPED]
          : []),
      ],
      (state) => state !== "",
    );
  });
  if (
    expected.waivers.ownershipPaths.length <
    Array.flatMap(active, (entry) => entry.ownership).length
  ) {
    hit.push(R_OWNERSHIP_ACTIVE);
  }
  const stalePaths = Array.flatMap(history.entries, (entry) =>
    Array.filter(entry.paths, (path) => expected.stale.includes(path)),
  );
  if (new Set(stalePaths).size < stalePaths.length) {
    hit.push(R_STALE_REPEATED);
  }
  if (Array.some(expected.waivers.lintOverrides, (override) => override.rules.length > 1)) {
    hit.push(R_LINT_MERGED);
  }
  return hit;
};

const declaredBy = (
  active: ReadonlyArray<EntryPlan>,
  outcome: ObservedOutcome,
): string | undefined => {
  const waivers = outcome.waivers;
  for (const waiver of waivers.imports) {
    if (
      !Array.some(
        active,
        (entry) =>
          entry.id === waiver.sunset &&
          Array.some(
            entry.imports,
            (declared) =>
              MANIFESTS.get(declared.manifest) === waiver.manifest &&
              declared.specifier === waiver.specifier,
          ),
      )
    ) {
      return `import waiver ${waiver.specifier} for ${waiver.manifest} by ${waiver.sunset}`;
    }
  }
  for (const waiver of waivers.dagEdges) {
    if (
      !Array.some(
        active,
        (entry) =>
          entry.id === waiver.sunset &&
          Array.some(
            entry.dagEdges,
            (declared) =>
              MANIFESTS.get(declared.manifest) === waiver.manifest &&
              declared.dependency === waiver.dependency &&
              declared.field === waiver.field,
          ),
      )
    ) {
      return `DAG edge waiver ${waiver.manifest} -> ${waiver.dependency} by ${waiver.sunset}`;
    }
  }
  for (const override of waivers.lintOverrides) {
    for (const [rule] of override.rules) {
      if (
        !Array.some(active, (entry) =>
          Array.some(
            entry.lint,
            (declared) =>
              declared.rule === rule && normalOf(LINT_PATHS, declared.path) === override.files[0],
          ),
        )
      ) {
        return `lint override ${rule} at ${override.files[0] ?? ""}`;
      }
    }
  }
  const ownership = Option.getOrUndefined(
    Array.findFirst(
      waivers.ownershipPaths,
      (path) =>
        !Array.some(active, (entry) =>
          Array.some(entry.ownership, (declared) => normalOf(LINT_PATHS, declared) === path),
        ),
    ),
  );
  if (ownership !== undefined) {
    return `ownership waiver at ${ownership}`;
  }
  return Array.map(
    Array.filter(
      waivers.quarantinedPaths,
      (path) =>
        !Array.some(active, (entry) => entry.quarantine === true && entry.paths.includes(path)),
    ),
    (path) => `quarantine of ${path}`,
  )[0];
};

const revocation = (history: SunsetHistory, outcome: ObservedOutcome): Verdict | undefined => {
  const widened = declaredBy(activePlans(history, outcome.findings), outcome);
  return widened === undefined
    ? undefined
    : violation(
        "evaluation",
        `${widened} is active, but no active entry declares it at a live path`,
        "revocation",
      );
};

oracleProperty({
  id: "sunset-revocation",
  owns: ["src/sunset/evaluate.ts"],
  law: REVOCATION_LAW,
  histories: {
    arbitrary: historyArbitrary,
    runs: 200,
    fixedSeeds: [1],
    states: [
      R_ACTIVE,
      R_REVOKED,
      R_EXPIRED_REVOKED,
      R_WARN_DUE_KEEPS,
      R_DUPLICATE_REVOKES,
      R_LINT_MERGED,
      R_NORMALIZED,
      R_ESCAPING_DROPPED,
      R_QUARANTINE_ACTIVE,
      R_QUARANTINE_REVOKED,
      R_OWNERSHIP_ACTIVE,
      R_OWNERSHIP_REVOKED,
      R_OWNERSHIP_ESCAPING_DROPPED,
      R_STALE_PATH,
      R_STALE_LINT,
      R_STALE_OWNERSHIP,
      R_STALE_IMPORT,
      R_STALE_EDGE,
      R_STALE_REPEATED,
      R_ALL_STALE,
      R_STALE_WARN_DUE,
      R_STALE_EXPIRED,
      R_STALE_SCHEMA,
      R_STALE_COMMAND,
    ],
    constructed: [
      {
        name: "a stale path drops only its own waivers",
        enters: [
          R_ACTIVE,
          R_STALE_PATH,
          R_STALE_LINT,
          R_STALE_OWNERSHIP,
          R_STALE_IMPORT,
          R_STALE_EDGE,
          R_STALE_REPEATED,
          R_QUARANTINE_ACTIVE,
        ],
        build: () =>
          scene(
            [
              plan("s0", ["apps/web", API_MANIFEST_BACKSLASHED, "gone/c.ts"], STATE_LATER, {
                quarantine: true,
                dagEdges: [
                  {
                    manifest: "apps/web/package.json",
                    dependency: "@x/api",
                    field: "dependencies",
                  },
                  {
                    manifest: "apps/api/package.json",
                    dependency: "@x/web",
                    field: "dependencies",
                  },
                ],
                imports: [
                  { manifest: "apps/web/package.json", specifier: "@x/api/client" },
                  { manifest: "apps/api/package.json", specifier: "@x/api" },
                ],
                lint: [
                  { rule: "no-console", path: "apps/web/src/a.ts" },
                  { rule: "no-console", path: "gone/c.ts" },
                ],
                ownership: ["apps/web/src/a.ts", "gone/c.ts"],
              }),
              plan("s1", ["gone/c.ts", "lib/b.ts"], STATE_LATER, {
                lint: [{ rule: "no-console", path: LIB_BACKSLASHED }],
              }),
            ],
            { tracked: ["apps/web/package.json", "apps/web/src/a.ts", "lib/b.ts"] },
          ),
      },
      {
        name: "a clean entry keeps every declared waiver",
        enters: [R_ACTIVE, R_LINT_MERGED, R_NORMALIZED, R_QUARANTINE_ACTIVE, R_OWNERSHIP_ACTIVE],
        build: () =>
          scene([
            plan("s0", ["apps/web", "lib/b.ts"], STATE_LATER, {
              quarantine: true,
              dagEdges: [
                {
                  manifest: "./apps/web/package.json",
                  dependency: "@x/api",
                  field: "dependencies",
                },
              ],
              imports: [{ manifest: "apps/web/package.json", specifier: "@x/api/client" }],
              lint: [
                { rule: "starship/boundary-imports", path: "./apps/web/src/" },
                { rule: "no-console", path: "./apps/web/src/" },
                { rule: "bun:test/expect-expect", path: LIB_BACKSLASHED },
              ],
              ownership: ["./apps/web/src/", LIB_BACKSLASHED, "apps/web/src/a.ts", LIB_BACKSLASHED],
            }),
          ]),
      },
      {
        name: "an expired entry and an entry with only stale paths waive nothing",
        enters: [
          R_REVOKED,
          R_EXPIRED_REVOKED,
          R_QUARANTINE_REVOKED,
          R_OWNERSHIP_REVOKED,
          R_ALL_STALE,
        ],
        build: () =>
          scene([
            plan("s0", ["apps/web"], expiring("2026-05-31"), {
              quarantine: true,
              dagEdges: [
                { manifest: "apps/web/package.json", dependency: "@x/api", field: "dependencies" },
              ],
            }),
            plan("s1", ["gone/c.ts"], STATE_LATER, {
              quarantine: true,
              lint: [{ rule: "no-console", path: "gone/c.ts" }],
              ownership: ["gone/c.ts"],
            }),
          ]),
      },
      {
        name: "an expiry, a schema error, or a broken command beside a stale path revokes the entry",
        enters: [R_REVOKED, R_STALE_EXPIRED, R_STALE_SCHEMA, R_STALE_COMMAND],
        build: () =>
          scene([
            plan("s0", ["apps/web", "gone/c.ts"], expiring("2026-05-31"), {
              imports: [{ manifest: "apps/web/package.json", specifier: "@x/api" }],
              lint: [{ rule: "no-console", path: "apps/web/src/a.ts" }],
            }),
            plan("s1", ["apps/web", "gone/c.ts"], STATE_LATER, {
              quarantine: true,
              lint: [
                { rule: "no-console", path: "apps/web/src/a.ts" },
                { rule: "no-console", path: LIB_BACKSLASHED },
              ],
            }),
            plan("s2", ["apps/web", "gone/c.ts"], command("broken"), {
              ownership: ["apps/web/src/a.ts"],
            }),
          ]),
      },
      {
        name: "warn-due keeps the live waivers of due entries, with or without a stale path",
        enters: [R_WARN_DUE_KEEPS, R_ACTIVE, R_STALE_WARN_DUE],
        build: () =>
          scene(
            [
              plan("s0", ["apps/web"], expiring("2026-06-01"), {
                imports: [{ manifest: "apps/web/package.json", specifier: "@x/api/client" }],
              }),
              plan("s1", ["gone/c.ts", "apps/web"], expiring("2026-05-31"), {
                imports: [{ manifest: "apps/web/package.json", specifier: "@x/api" }],
              }),
            ],
            { warnDue: true },
          ),
      },
      {
        name: "a repeated id revokes the first entry",
        enters: [R_DUPLICATE_REVOKES],
        build: () =>
          scene([
            plan("s0", ["apps/web"], STATE_LATER, {
              imports: [{ manifest: "apps/web/package.json", specifier: "@x/api/client" }],
            }),
            plan("s0", ["lib/b.ts"], STATE_LATER),
          ]),
      },
      {
        name: "escaping lint paths are dropped from the declared overrides",
        enters: [R_ESCAPING_DROPPED, R_OWNERSHIP_ESCAPING_DROPPED],
        build: () =>
          scene([
            plan("s0", ["apps/web"], STATE_LATER, {
              lint: [
                { rule: "no-console", path: "../outside.ts" },
                { rule: "no-console", path: "./" },
                { rule: "no-console", path: "/lib/b.ts" },
              ],
              ownership: ["../outside.ts", "./", "/lib/b.ts", "apps/web/src/a.ts"],
            }),
          ]),
      },
    ],
  },
  model: (history: SunsetHistory): SunsetExpectation => expectedOutcome(history),
  driver: drive,
  check: (history, observations, expected) => {
    const raw = evaluationOf(observations)?.value;
    const outcome = outcomeOf(raw);
    return (
      (outcome === undefined ? undefined : revocation(history, outcome)) ??
      differs(
        "evaluation",
        "revocation",
        outcome === undefined ? raw : { active: outcome.active, waivers: outcome.waivers },
        { active: expected.active, waivers: expected.waivers },
      ) ??
      differs("evaluation", "stale paths", outcome?.stale ?? raw, expected.stale) ??
      differs("evaluation", "declared waivers", outcome?.declared ?? raw, expected.declared) ??
      pass
    );
  },
  reached: (history, _observations, expected) => revocationStates(history, expected),
  calibrations: [
    {
      name: "revoking the live waivers beside a stale path fails",
      law: "revocation",
      history: { constructed: "a stale path drops only its own waivers" },
      corrupt: withOutcome((outcome) => ({ ...outcome, active: [], waivers: NO_WAIVERS })),
    },
    {
      name: "keeping the waivers of a stale path fails",
      law: "revocation",
      history: { constructed: "a stale path drops only its own waivers" },
      corrupt: withOutcome((outcome) => ({ ...outcome, waivers: outcome.declared })),
    },
    {
      name: "leaving a stale path out of the report fails",
      law: "stale paths",
      history: { constructed: "a stale path drops only its own waivers" },
      corrupt: withOutcome((outcome) => ({ ...outcome, stale: Array.drop(outcome.stale, 1) })),
    },
    {
      name: "keeping the waivers of expired and orphaned entries fails",
      law: "revocation",
      history: { constructed: "an expired entry and an entry with only stale paths waive nothing" },
      corrupt: withOutcome((outcome) => ({ ...outcome, waivers: outcome.declared })),
    },
    {
      name: "waiving an import no entry declares fails",
      law: "revocation",
      history: { constructed: "a clean entry keeps every declared waiver" },
      corrupt: withOutcome((outcome) => ({
        ...outcome,
        waivers: {
          ...outcome.waivers,
          imports: [
            ...outcome.waivers.imports,
            { sunset: "s0", manifest: "apps/api/package.json", specifier: "@x/api" },
          ],
        },
      })),
    },
    {
      name: "waiving ownership of a path no entry declares fails",
      law: "revocation",
      history: { constructed: "a clean entry keeps every declared waiver" },
      corrupt: withOutcome((outcome) => ({
        ...outcome,
        waivers: {
          ...outcome.waivers,
          ownershipPaths: [...outcome.waivers.ownershipPaths, "apps/api/package.json"],
        },
      })),
    },
    {
      name: "listing lint rules out of order fails",
      law: "revocation",
      history: { constructed: "a clean entry keeps every declared waiver" },
      corrupt: withOutcome((outcome) => ({
        ...outcome,
        waivers: {
          ...outcome.waivers,
          lintOverrides: Array.map(outcome.waivers.lintOverrides, (override) => ({
            ...override,
            rules: Array.reverse(override.rules),
          })),
        },
      })),
    },
  ],
});
