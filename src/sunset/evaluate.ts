import { Array, Function, Record, String } from "effect";
import type { Order } from "effect";
import type { DagDependencyField, Sunset } from "./schema.ts";

export type SunsetFinding = {
  readonly level: "fail" | "warn";
  readonly kind: "schema" | "orphan" | "semver" | "command" | "command-error" | "expired";
  readonly id: string;
  readonly detail: string;
  readonly owner?: string;
  readonly reason?: string;
  readonly remove?: string;
  readonly handoff?: string;
};

export type SunsetsReport = {
  readonly count: number;
  readonly entries: ReadonlyArray<Sunset>;
  readonly findings: ReadonlyArray<SunsetFinding>;
  readonly stale?: ReadonlyArray<string>;
};

export type SunsetImportWaiver = {
  readonly sunset: string;
  readonly manifest: string;
  readonly specifier: string;
};

export type SunsetDagEdgeWaiver = {
  readonly sunset: string;
  readonly manifest: string;
  readonly dependency: string;
  readonly field: typeof DagDependencyField.Type;
};

export type SunsetLintOverride = {
  readonly files: ReadonlyArray<string>;
  readonly excludeFiles?: ReadonlyArray<string>;
  readonly rules: Readonly<Record<string, "off">>;
};

export type SunsetWaivers = {
  readonly quarantinedPaths: ReadonlyArray<string>;
  readonly imports: ReadonlyArray<SunsetImportWaiver>;
  readonly dagEdges: ReadonlyArray<SunsetDagEdgeWaiver>;
  readonly lintOverrides: ReadonlyArray<SunsetLintOverride>;
  readonly ownershipPaths: ReadonlyArray<string>;
};

export type SunsetEvaluation = SunsetsReport & {
  readonly active: ReadonlyArray<Sunset>;
  readonly waivers: SunsetWaivers;
};

export type CommandRun = {
  readonly exitCode: number | null;
  readonly signalCode: string | null;
  readonly stderr: string;
};

export type SunsetFacts = {
  readonly today: string;
  readonly warnDue: boolean;
  readonly trackedFiles: ReadonlyArray<string>;
  readonly glob: (pattern: string) => (path: string) => boolean;
  readonly versions: (name: string) => ReadonlyArray<string>;
  readonly satisfies: (version: string, range: string) => boolean;
  readonly runCommand: ((run: string) => CommandRun) | undefined;
};

type TrackedFacts = Pick<SunsetFacts, "trackedFiles" | "glob">;

type EntryFacts = SunsetFacts & { readonly stale: ReadonlySet<string> };

const SEMVER_COMPARATOR =
  /^(?:>=|<=|>|<|=|\^|~)?(?:\d+|\*)(?:\.(?:\d+|x|X|\*))?(?:\.(?:\d+|x|X|\*)(?:-[0-9A-Za-z.-]+)?)?(?:\+[0-9A-Za-z.-]+)?$/;

const EXPIRY_HANDOFF =
  "Hand this back to the human owner to decide (retire now using `remove`, or explicitly extend `expires`). Never silently bump `expires`.";

const TRIGGER_HANDOFF =
  "Hand this back to the human owner to decide (retire now using `remove`, or adjust the trigger if the condition changed). Extending `expires` alone does not clear a satisfied trigger.";

function isValidCalendarDate(date: string): boolean {
  const time = Date.parse(`${date}T00:00:00Z`);
  return !Number.isNaN(time) && String.slice(0, 10)(new Date(time).toISOString()) === date;
}

function isValidSemverRange(range: string): boolean {
  return Array.every(String.split(range, "||"), (part) => {
    const branch = String.trim(part);
    const hyphen = String.split(branch, /\s+-\s+/);
    const tokens = hyphen.length === 2 ? hyphen : String.split(branch, /\s+/);
    return Array.every(tokens, (token) => SEMVER_COMPARATOR.test(token));
  });
}

export function normalizeRepoPath(path: string): string {
  return String.replace(
    /\/+$/,
    "",
  )(String.replace(/^\.\//, "")(String.replaceAll("\\", "/")(path)));
}

function isSafeRepoPattern(pattern: string): boolean {
  const segments = String.split(
    String.replace(/^\.\//, "")(String.replaceAll("\\", "/")(pattern)),
    "/",
  );
  return (
    pattern.length > 0 &&
    pattern !== "." &&
    pattern !== "./" &&
    !String.startsWith("/")(pattern) &&
    !segments.includes("..")
  );
}

function patternMatcher(facts: TrackedFacts, pattern: string): (path: string) => boolean {
  if (!isSafeRepoPattern(pattern)) {
    return () => false;
  }
  const normalized = normalizeRepoPath(pattern);
  const matchers = [facts.glob(normalized), facts.glob(`${normalized}/**`)];
  return (path) => Array.some(matchers, (matches) => matches(path));
}

function matchesAnyRepoFile(facts: TrackedFacts, pattern: string): boolean {
  const matches = patternMatcher(facts, pattern);
  return Array.some(facts.trackedFiles, matches);
}

function coveredByPaths(facts: SunsetFacts, entry: Sunset, path: string): boolean {
  const file = normalizeRepoPath(path);
  return Array.some(entry.paths, (pattern) => patternMatcher(facts, pattern)(file));
}

type PathWaiverProblem = {
  readonly kind: "schema" | "orphan";
  readonly detail: string;
};

function pathWaiverProblems(
  facts: EntryFacts,
  entry: Sunset,
  label: string,
  path: string,
): ReadonlyArray<PathWaiverProblem> {
  if (!isSafeRepoPattern(path)) {
    return [{ kind: "schema", detail: `${label} must stay a repo-relative path` }];
  }
  return [
    ...(facts.stale.has(path)
      ? [{ kind: "orphan" as const, detail: `${label} matches no tracked repository file` }]
      : []),
    ...(coveredByPaths(facts, entry, path)
      ? []
      : [{ kind: "schema" as const, detail: `${label} is not covered by this entry's paths` }]),
  ];
}

function lintWaiverProblems(facts: EntryFacts, entry: Sunset): ReadonlyArray<PathWaiverProblem> {
  return Array.flatMap(entry.waiveLint ?? [], (waiver) =>
    pathWaiverProblems(facts, entry, `lint waiver ${waiver.rule} at ${waiver.path}`, waiver.path),
  );
}

function ownershipWaiverProblems(
  facts: EntryFacts,
  entry: Sunset,
): ReadonlyArray<PathWaiverProblem> {
  return Array.flatMap(entry.waiveOwnership ?? [], (waiver) =>
    pathWaiverProblems(facts, entry, `ownership waiver at ${waiver.path}`, waiver.path),
  );
}

function waiverManifests(entry: Sunset): ReadonlyArray<string> {
  return [
    ...new Set([
      ...Array.map(entry.waiveDagEdges ?? [], (waiver) => waiver.manifest),
      ...Array.map(entry.waiveImports ?? [], (waiver) => waiver.manifest),
    ]),
  ];
}

export const stalePaths: {
  (facts: TrackedFacts): (entries: ReadonlyArray<Sunset>) => ReadonlyArray<string>;
  (entries: ReadonlyArray<Sunset>, facts: TrackedFacts): ReadonlyArray<string>;
} = Function.dual(
  2,
  (entries: ReadonlyArray<Sunset>, facts: TrackedFacts): ReadonlyArray<string> => {
    const paths = new Set(
      Array.flatMap(entries, (entry) => [
        ...entry.paths,
        ...Array.map(entry.waiveLint ?? [], (waiver) => waiver.path),
        ...Array.map(entry.waiveOwnership ?? [], (waiver) => waiver.path),
        ...waiverManifests(entry),
      ]),
    );
    return Array.filter([...paths], (path) => !matchesAnyRepoFile(facts, path));
  },
);

function livePart(entry: Sunset, stale: ReadonlySet<string>): Sunset {
  const atLivePath = ({ path }: { readonly path: string }): boolean => !stale.has(path);
  const withLiveManifest = ({ manifest }: { readonly manifest: string }): boolean =>
    !stale.has(manifest);
  return {
    ...entry,
    paths: Array.filter(entry.paths, (path) => !stale.has(path)),
    waiveDagEdges: Array.filter(entry.waiveDagEdges ?? [], withLiveManifest),
    waiveImports: Array.filter(entry.waiveImports ?? [], withLiveManifest),
    waiveLint: Array.filter(entry.waiveLint ?? [], atLivePath),
    waiveOwnership: Array.filter(entry.waiveOwnership ?? [], atLivePath),
  };
}

const localeOrder: Order.Order<string> = (a, b) => String.localeCompare(b)(a);

function lintOverrides(entries: ReadonlyArray<Sunset>): ReadonlyArray<SunsetLintOverride> {
  const byPath = new Map<string, Set<string>>();
  for (const waiver of Array.flatMap(entries, (entry) => entry.waiveLint ?? [])) {
    const path = normalizeRepoPath(waiver.path);
    if (isSafeRepoPattern(path)) {
      byPath.set(path, new Set([...(byPath.get(path) ?? []), waiver.rule]));
    }
  }
  return Array.map([...byPath], ([path, waived]) => ({
    files: [path, `${path}/**`],
    rules: Record.fromEntries(
      Array.map(Array.sort([...waived], localeOrder), (rule) => [rule, "off" as const]),
    ),
  }));
}

function ownershipPaths(entries: ReadonlyArray<Sunset>): ReadonlyArray<string> {
  return [
    ...new Set(
      Array.flatMap(entries, (entry) =>
        Array.flatMap(entry.waiveOwnership ?? [], (waiver) => {
          const path = normalizeRepoPath(waiver.path);
          return isSafeRepoPattern(path) ? [path] : [];
        }),
      ),
    ),
  ];
}

export function sunsetWaivers(entries: ReadonlyArray<Sunset>): SunsetWaivers {
  return {
    quarantinedPaths: Array.flatMap(entries, (entry) =>
      entry.quarantine === true ? entry.paths : [],
    ),
    imports: Array.flatMap(entries, (entry) =>
      Array.map(entry.waiveImports ?? [], (waiver) => ({
        sunset: entry.id,
        manifest: normalizeRepoPath(waiver.manifest),
        specifier: waiver.specifier,
      })),
    ),
    dagEdges: Array.flatMap(entries, (entry) =>
      Array.map(entry.waiveDagEdges ?? [], (waiver) => ({
        sunset: entry.id,
        manifest: normalizeRepoPath(waiver.manifest),
        dependency: waiver.dependency,
        field: waiver.field,
      })),
    ),
    lintOverrides: lintOverrides(entries),
    ownershipPaths: ownershipPaths(entries),
  };
}

export function activeSunsets(report: SunsetsReport): ReadonlyArray<Sunset> {
  const revoked = new Set(
    Array.map(
      Array.filter(
        report.findings,
        (finding) => finding.level === "fail" && finding.kind !== "orphan",
      ),
      (finding) => finding.id,
    ),
  );
  const stale = new Set(report.stale);
  return Array.filter(
    Array.map(
      Array.filter(report.entries, (entry) => !revoked.has(entry.id)),
      (entry) => livePart(entry, stale),
    ),
    (entry) => entry.paths.length > 0,
  );
}

function semverFindings(
  facts: SunsetFacts,
  entry: Sunset,
  due: SunsetFinding["level"],
): ReadonlyArray<SunsetFinding> {
  if (entry.trigger.kind !== "semver") {
    return [];
  }
  const { package: name, condition } = entry.trigger;
  if (!isValidSemverRange(condition)) {
    return [
      {
        level: "fail",
        kind: "schema",
        id: entry.id,
        detail: `invalid semver condition "${condition}" for package ${name}`,
      },
    ];
  }
  const versions = facts.versions(name);
  if (versions.length === 0) {
    return [
      {
        level: "fail",
        kind: "schema",
        id: entry.id,
        detail: `cannot resolve exact installed version for package "${name}"`,
        owner: entry.owner,
        handoff:
          "Verify the package name matches node_modules or an exact pin in the root or a workspace package.json (or use `bun` with packageManager).",
      },
    ];
  }
  if (!Array.every(versions, (version) => facts.satisfies(version, condition))) {
    return [];
  }
  return [
    {
      level: due,
      kind: "semver",
      id: entry.id,
      detail: `retirement trigger satisfied: ${Array.join(
        Array.map(versions, (version) => `${name}@${version}`),
        ", ",
      )} ${versions.length === 1 ? "satisfies" : "all satisfy"} ${condition}`,
      owner: entry.owner,
      reason: entry.reason,
      remove: entry.remove,
      handoff: TRIGGER_HANDOFF,
    },
  ];
}

function commandFindings(
  facts: SunsetFacts,
  entry: Sunset,
  due: SunsetFinding["level"],
): ReadonlyArray<SunsetFinding> {
  if (entry.trigger.kind !== "command" || facts.runCommand === undefined) {
    return [];
  }
  const { run } = entry.trigger;
  const result = facts.runCommand(run);
  if (result.exitCode === 0) {
    return [
      {
        level: due,
        kind: "command",
        id: entry.id,
        detail: `retirement command exited 0: ${run}`,
        owner: entry.owner,
        reason: entry.reason,
        remove: entry.remove,
        handoff: TRIGGER_HANDOFF,
      },
    ];
  }
  if (result.exitCode === 1) {
    return [];
  }
  const stderr = String.trim(result.stderr);
  const cause =
    result.signalCode === null
      ? `exited with code ${result.exitCode}`
      : `terminated by signal ${result.signalCode}`;
  return [
    {
      level: "fail",
      kind: "command-error",
      id: entry.id,
      detail: `retirement command failed (${cause}): ${run}${stderr.length > 0 ? ` (${String.split(stderr, "\n")[0]})` : ""}`,
      owner: entry.owner,
      handoff:
        "Command triggers must exit 1 while pending and 0 when ready to retire. Fix the command or binary dependency.",
    },
  ];
}

function entryFindings(
  facts: EntryFacts,
  entry: Sunset,
  due: SunsetFinding["level"],
): ReadonlyArray<SunsetFinding> {
  const expiresValid = entry.expires === undefined || isValidCalendarDate(entry.expires);
  return [
    ...(expiresValid
      ? []
      : [
          {
            level: "fail" as const,
            kind: "schema" as const,
            id: entry.id,
            detail: `invalid expires date: ${entry.expires}`,
          },
        ]),
    ...Array.flatMap(waiverManifests(entry), (manifest) =>
      coveredByPaths(facts, entry, manifest)
        ? []
        : [
            {
              level: "fail" as const,
              kind: "schema" as const,
              id: entry.id,
              detail: `waiver manifest ${manifest} is not covered by this entry's paths`,
              owner: entry.owner,
              handoff:
                "List the waiver's package.json in `paths` so retiring the workaround retires the waiver.",
            },
          ],
    ),
    ...Array.map(lintWaiverProblems(facts, entry), ({ kind, detail }) => ({
      level: "fail" as const,
      kind,
      id: entry.id,
      detail,
      owner: entry.owner,
      handoff:
        "Point each `waiveLint` path at files this entry lists in `paths`, or remove the waiver once the rule passes there.",
    })),
    ...Array.map(ownershipWaiverProblems(facts, entry), ({ kind, detail }) => ({
      level: "fail" as const,
      kind,
      id: entry.id,
      detail,
      owner: entry.owner,
      handoff:
        "Point each `waiveOwnership` path at files this entry lists in `paths`, or remove the waiver once oracles own those files.",
    })),
    ...Array.flatMap(entry.paths, (pattern) =>
      facts.stale.has(pattern)
        ? [
            {
              level: "fail" as const,
              kind: "orphan" as const,
              id: entry.id,
              detail: `path matches no tracked repository file (${pattern})`,
              owner: entry.owner,
              handoff:
                "If the workaround was deleted, remove this entry from sunsets.yaml in the same PR.",
            },
          ]
        : [],
    ),
    ...semverFindings(facts, entry, due),
    ...commandFindings(facts, entry, due),
    ...(expiresValid && entry.expires !== undefined && entry.expires <= facts.today
      ? [
          {
            level: due,
            kind: "expired" as const,
            id: entry.id,
            detail: `expired on ${entry.expires} (today: ${facts.today})`,
            owner: entry.owner,
            reason: entry.reason,
            remove: entry.remove,
            handoff: EXPIRY_HANDOFF,
          },
        ]
      : []),
  ];
}

export const evaluateSunsets: {
  (facts: SunsetFacts): (entries: ReadonlyArray<Sunset>) => SunsetEvaluation;
  (entries: ReadonlyArray<Sunset>, facts: SunsetFacts): SunsetEvaluation;
} = Function.dual(2, (entries: ReadonlyArray<Sunset>, facts: SunsetFacts): SunsetEvaluation => {
  if (!isValidCalendarDate(facts.today)) {
    return {
      count: 0,
      entries: [],
      findings: [
        {
          level: "fail",
          kind: "schema",
          id: "sunsets.yaml",
          detail: `invalid today date passed to checkSunsets: ${facts.today}`,
        },
      ],
      active: [],
      waivers: sunsetWaivers([]),
    };
  }
  const due = facts.warnDue ? "warn" : "fail";
  const stale = stalePaths(entries, facts);
  const entryFacts = { ...facts, stale: new Set(stale) };
  const seen = new Set<string>();
  const findings = Array.flatMap(entries, (entry): ReadonlyArray<SunsetFinding> => {
    if (seen.has(entry.id)) {
      return [{ level: "fail", kind: "schema", id: entry.id, detail: "duplicate sunset id" }];
    }
    seen.add(entry.id);
    return entryFindings(entryFacts, entry, due);
  });
  const report = { count: entries.length, entries, findings, stale };
  const active = activeSunsets(report);
  return { ...report, active, waivers: sunsetWaivers(active) };
});
