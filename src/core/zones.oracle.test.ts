import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import type { Observation, OracleLaw } from "@stacbuild/starship/oracle";
import { Result, Schema } from "effect";
import { CORE_RULE_META } from "./diagnostics.ts";
import { globCovers } from "./glob.ts";
import type { CompiledPolicy, CompiledWorkspace, RuleMeta, ZoneRule } from "./schema.ts";
import { evaluateZones, shadowedZonePaths } from "./zones.ts";

const LAW = {
  statement: [
    "The zone check reports each path that a path of an earlier zone covers.",
    "- Reports follow declaration order and name both zones and both paths.",
    "- When several earlier paths cover it, the report takes the first.",
    "- One glob covers another only when it holds every file the other holds.",
    "- A glob covers a path without wildcards exactly when it holds that path.",
    "- Each report becomes a shadowed-zone finding on starship.config.ts, with the rule's metadata.",
    "- Zones without overlap give no report.",
  ].join("\n"),
  authority:
    "Starship M2 blueprint, sections 0 (D6: shadowed zones are a dag-step finding and first match still wins) and 1.4 (globCovers and shadowedZonePaths).",
  limits:
    "Up to ten glob pairs come from a fixed pool of literal paths and *, ?, and ** globs; soundness is judged on every file of up to three segments over a five-segment alphabet. Zone tables hold up to four zones of up to two paths; only the first zone's paths use wildcards, so every later path is literal.",
} satisfies OracleLaw;

const GLOBS = [
  "src",
  "src/a",
  "src/a/b",
  "./src/a/",
  "src/ab",
  "lib",
  "src/*",
  "src/**",
  "src/a*",
  "src/*b",
  "src/?",
  "src/?b",
  "src/*/b",
  "src/**/b",
  "**/b",
  "**",
  "*",
];

const LITERALS = [
  "src",
  "src/a",
  "src/a/b",
  "./src/a/",
  "src/ab",
  "src/b",
  "lib",
  "lib/a",
  "lib/a/b",
  "a",
];

const ALPHABET = ["src", "a", "b", "ab", "ba"];

const UNIVERSE: ReadonlyArray<string> = [0, 1, 2, 3].flatMap((depth) =>
  Array.from({ length: ALPHABET.length ** depth }, (_unused, index) =>
    Array.from(
      { length: depth },
      (_segment, position) =>
        ALPHABET[Math.floor(index / ALPHABET.length ** position) % ALPHABET.length] ?? "",
    ).join("/"),
  ),
);

type Pair = {
  readonly q: string;
  readonly p: string;
};

type ZonePlan = {
  readonly paths: ReadonlyArray<string>;
};

type ZoneTablePlan = {
  readonly first: ZonePlan;
  readonly rest: ReadonlyArray<ZonePlan>;
};

type WorkspacePlan = {
  readonly zones: ZoneTablePlan | null;
};

type ZonesHistory = {
  readonly pairs: ReadonlyArray<Pair>;
  readonly workspaces: ReadonlyArray<WorkspacePlan>;
};

type Report = {
  readonly zone: string;
  readonly path: string;
  readonly coveringZone: string;
  readonly coveringPath: string;
};

type CoverVerdict = boolean | "either";

type ObservedCover = CoverVerdict | "threw";

type Summary = {
  readonly rule: string;
  readonly file: string | undefined;
  readonly meta: unknown;
  readonly missing: ReadonlyArray<string>;
};

type Expected = {
  readonly covers: ReadonlyArray<CoverVerdict>;
  readonly reports: ReadonlyArray<ReadonlyArray<Report>>;
  readonly findings: ReadonlyArray<ReadonlyArray<string>>;
};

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
  observations.find((observation) => observation.checkpoint === checkpoint);

const segmentsOf = (path: string): ReadonlyArray<string> =>
  path.split(/[\\/]/).filter((segment) => segment !== "" && segment !== ".");

const compiled = new Map<string, RegExp>();

const referenceWithin = (pattern: string, path: string): boolean => {
  const cached = compiled.get(pattern);
  const regex =
    cached ??
    new RegExp(
      `^${[...segmentsOf(pattern), "**"]
        .map((segment) =>
          segment === "**"
            ? "(?:/[^/]+)*"
            : `/${segment
                .replaceAll(/[.+^${}()|[\]\\]/g, String.raw`\$&`)
                .replaceAll("*", "[^/]*")
                .replaceAll("?", "[^/]")}`,
        )
        .join("")}$`,
    );
  compiled.set(pattern, regex);
  return regex.test(
    segmentsOf(path)
      .map((segment) => `/${segment}`)
      .join(""),
  );
};

const isLiteral = (path: string): boolean => !/[*?]/.test(path);

const witnesses = (pair: Pair): ReadonlyArray<string> =>
  UNIVERSE.filter((file) => referenceWithin(pair.p, file) && !referenceWithin(pair.q, file));

const coverVerdict = (pair: Pair): CoverVerdict =>
  isLiteral(pair.p)
    ? referenceWithin(pair.q, pair.p)
    : witnesses(pair).length > 0
      ? false
      : "either";

const zoneName = (index: number): string => `z${index}`;

const workspaceName = (index: number): string => `@acme/w${index}`;

const zonePlans = (table: ZoneTablePlan | null): ReadonlyArray<ZonePlan> =>
  table === null ? [] : [table.first, ...table.rest];

const zonesOf = (plans: ReadonlyArray<ZonePlan>): ReadonlyArray<ZoneRule> =>
  plans.flatMap((plan, index) => {
    const [first, ...rest] = plan.paths;
    return first === undefined ? [] : [{ name: zoneName(index), paths: [first, ...rest] }];
  });

const modelReports = (plans: ReadonlyArray<ZonePlan>): ReadonlyArray<Report> =>
  plans.flatMap((plan, index) =>
    plan.paths.flatMap((path) => {
      const covering = plans
        .slice(0, index)
        .flatMap((earlier, position) =>
          earlier.paths.map((candidate) => ({ zone: zoneName(position), path: candidate })),
        )
        .find((candidate) => referenceWithin(candidate.path, path));
      return covering === undefined
        ? []
        : [
            {
              zone: zoneName(index),
              path,
              coveringZone: covering.zone,
              coveringPath: covering.path,
            },
          ];
    }),
  );

const workspaceOf = (plan: WorkspacePlan, index: number): CompiledWorkspace => {
  const base: CompiledWorkspace = {
    name: workspaceName(index),
    dir: `pkgs/w${index}`,
    kind: "service",
  };
  return plan.zones === null ? base : { ...base, zones: zonesOf(zonePlans(plan.zones)) };
};

const policyOf = (history: ZonesHistory): CompiledPolicy => ({
  workspaces: history.workspaces.map(workspaceOf),
  unresolved: [],
  stalePackages: [],
  unusedGlobs: [],
  ormPackages: [],
  hosts: [],
  rules: [],
});

const ObservedFinding = Schema.Struct({
  rule: Schema.String,
  file: Schema.optionalKey(Schema.String),
  detail: Schema.String,
  meta: Schema.Unknown,
});

const ObservedFindings = Schema.Array(ObservedFinding);

const META: RuleMeta = CORE_RULE_META["starship/shadowed-zone"];

const mentionsOf = (workspace: string, report: Report): ReadonlyArray<string> => [
  `"${workspace}"`,
  `zone "${report.zone}" path "${report.path}"`,
  `zone "${report.coveringZone}" path "${report.coveringPath}"`,
];

const summarized = (
  value: unknown,
  expected: ReadonlyArray<ReadonlyArray<string>>,
): ReadonlyArray<Summary> | "malformed" => {
  const decoded = Schema.decodeUnknownResult(ObservedFindings)(value);
  return Result.isFailure(decoded)
    ? "malformed"
    : decoded.success.map((found, index) => ({
        rule: found.rule,
        file: found.file,
        meta: found.meta,
        missing: (expected[index] ?? []).filter((mention) => !found.detail.includes(mention)),
      }));
};

const owedFindings = (expected: ReadonlyArray<ReadonlyArray<string>>): ReadonlyArray<Summary> =>
  expected.map(() => ({
    rule: "starship/shadowed-zone",
    file: "starship.config.ts",
    meta: META,
    missing: [],
  }));

const ObservedCovers = Schema.Array(Schema.Union([Schema.Boolean, Schema.Literal("threw")]));

const judgedCovers = (
  value: unknown,
  expected: ReadonlyArray<CoverVerdict>,
): ReadonlyArray<ObservedCover> | "malformed" => {
  const decoded = Schema.decodeUnknownResult(ObservedCovers)(value);
  return Result.isFailure(decoded)
    ? "malformed"
    : decoded.success.map((verdict, index) =>
        expected[index] === "either" && verdict !== "threw" ? "either" : verdict,
      );
};

const STATE_LITERAL_COVERED = "literal-path-covered";
const STATE_LITERAL_OUTSIDE = "literal-path-not-covered";
const STATE_WILDCARD_WITNESS = "wildcard-path-escapes-cover";
const STATE_SHADOWED = "later-zone-path-shadowed";
const STATE_PARTLY = "zone-partly-shadowed";
const STATE_FIRST_COVER = "first-covering-path-named";
const STATE_SAME_ZONE = "overlap-inside-one-zone-ignored";
const STATE_DISJOINT = "disjoint-zones-yield-nothing";
const STATE_NO_ZONES = "workspace-without-zones";

const pairStates = (pair: Pair): ReadonlyArray<string> => {
  const verdict = coverVerdict(pair);
  return [
    verdict === true ? STATE_LITERAL_COVERED : "",
    verdict === false && isLiteral(pair.p) ? STATE_LITERAL_OUTSIDE : "",
    verdict === false && !isLiteral(pair.p) ? STATE_WILDCARD_WITNESS : "",
  ].filter((state) => state !== "");
};

const workspaceStates = (plan: WorkspacePlan): ReadonlyArray<string> => {
  if (plan.zones === null) {
    return [STATE_NO_ZONES];
  }
  const zones = zonePlans(plan.zones);
  const reports = modelReports(zones);
  return [
    reports.length > 0 ? STATE_SHADOWED : zones.length > 1 ? STATE_DISJOINT : "",
    zones.some(
      (zone, index) =>
        reports.some((report) => report.zone === zoneName(index)) &&
        zone.paths.some(
          (path) =>
            !reports.some((report) => report.zone === zoneName(index) && report.path === path),
        ),
    )
      ? STATE_PARTLY
      : "",
    reports.some((report) => {
      const index = Number(report.zone.slice(1));
      return (
        zones
          .slice(0, index)
          .flatMap((zone) => zone.paths)
          .filter((candidate) => referenceWithin(candidate, report.path)).length > 1
      );
    })
      ? STATE_FIRST_COVER
      : "",
    zones.some((zone) =>
      zone.paths.some((path, index) =>
        zone.paths.some((other, position) => position !== index && referenceWithin(other, path)),
      ),
    )
      ? STATE_SAME_ZONE
      : "",
  ].filter((state) => state !== "");
};

const zonePlanArbitrary = (pool: ReadonlyArray<string>): fc.Arbitrary<ZonePlan> =>
  fc.record({ paths: fc.uniqueArray(fc.constantFrom(...pool), { minLength: 1, maxLength: 2 }) });

const workspaceArbitrary: fc.Arbitrary<WorkspacePlan> = fc.record({
  zones: fc.option(
    fc.record({
      first: zonePlanArbitrary(GLOBS),
      rest: fc.array(zonePlanArbitrary(LITERALS), { maxLength: 3 }),
    }),
    { nil: null, freq: 4 },
  ),
});

oracleProperty({
  id: "zone-shadowing",
  owns: [
    "src/core/zones.ts#shadowedZonePaths",
    "src/core/zones.ts#evaluateZones",
    "src/core/glob.ts#globCovers",
  ],
  law: LAW,
  histories: {
    arbitrary: fc.record({
      pairs: fc.array(
        fc.record({
          q: fc.constantFrom(...GLOBS),
          p: fc.constantFrom(...GLOBS, ...LITERALS),
        }),
        { minLength: 1, maxLength: 10 },
      ),
      workspaces: fc.array(workspaceArbitrary, { minLength: 1, maxLength: 2 }),
    }),
    runs: 150,
    fixedSeeds: [1],
    states: [
      STATE_LITERAL_COVERED,
      STATE_LITERAL_OUTSIDE,
      STATE_WILDCARD_WITNESS,
      STATE_SHADOWED,
      STATE_PARTLY,
      STATE_FIRST_COVER,
      STATE_SAME_ZONE,
      STATE_DISJOINT,
      STATE_NO_ZONES,
    ],
    constructed: [
      {
        name: "every cover verdict and a partly shadowed zone",
        enters: [
          STATE_LITERAL_COVERED,
          STATE_LITERAL_OUTSIDE,
          STATE_WILDCARD_WITNESS,
          STATE_SHADOWED,
          STATE_PARTLY,
          STATE_FIRST_COVER,
          STATE_SAME_ZONE,
          STATE_NO_ZONES,
        ],
        build: () => ({
          pairs: [
            { q: "src/*", p: "src/a/b" },
            { q: "src/a", p: "src" },
            { q: "src/a*", p: "src/?" },
            { q: "**", p: "src/**/b" },
            { q: "src/?", p: "src/?b" },
            { q: "src/*b", p: "src/a" },
            { q: "src/*/b", p: "src/**/b" },
            { q: "**/b", p: "src" },
            { q: "src/a", p: "src/ab" },
          ],
          workspaces: [
            {
              zones: {
                first: { paths: ["src/**", "lib"] },
                rest: [
                  { paths: ["src/a", "src/a/b"] },
                  { paths: ["lib/a", "src/a/b"] },
                  { paths: ["a", "lib/a/b"] },
                ],
              },
            },
            { zones: null },
          ],
        }),
      },
      {
        name: "disjoint zones yield nothing",
        enters: [STATE_DISJOINT],
        build: (generated: ZonesHistory): ZonesHistory => ({
          pairs: generated.pairs,
          workspaces: [
            {
              zones: {
                first: { paths: ["src/*/b"] },
                rest: [{ paths: ["lib"] }, { paths: ["a"] }],
              },
            },
          ],
        }),
      },
    ],
  },
  model: (history): Expected => ({
    covers: history.pairs.map(coverVerdict),
    reports: history.workspaces.map((plan) => modelReports(zonePlans(plan.zones))),
    findings: history.workspaces.flatMap((plan, index) =>
      modelReports(zonePlans(plan.zones)).map((report) => mentionsOf(workspaceName(index), report)),
    ),
  }),
  driver: (history, observe) => {
    observe(
      "covers",
      history.pairs.map((pair) => attempt(() => globCovers(pair.q, pair.p))),
    );
    observe(
      "reports",
      history.workspaces.map((plan) =>
        attempt(() => shadowedZonePaths(zonesOf(zonePlans(plan.zones)))),
      ),
    );
    observe(
      "findings",
      attempt(() => evaluateZones(policyOf(history))),
    );
  },
  check: (_history, observations, expected) =>
    differs(
      "covers",
      "glob cover verdicts",
      judgedCovers(observed(observations, "covers")?.value, expected.covers),
      expected.covers,
    ) ??
    differs(
      "reports",
      "shadowed paths",
      observed(observations, "reports")?.value,
      expected.reports,
    ) ??
    differs(
      "findings",
      "shadowed-zone findings",
      summarized(observed(observations, "findings")?.value, expected.findings),
      owedFindings(expected.findings),
    ) ??
    pass,
  reached: (history) => [
    ...history.pairs.flatMap(pairStates),
    ...history.workspaces.flatMap(workspaceStates),
  ],
  calibrations: [
    {
      name: "a cover that lets a file escape fails",
      law: "glob cover verdicts",
      history: { constructed: "every cover verdict and a partly shadowed zone" },
      corrupt: (observations) =>
        observations.map((observation) =>
          observation.checkpoint === "covers"
            ? { ...observation, value: [true, true, true, true, true, true, true, true, true] }
            : observation,
        ),
    },
    {
      name: "reporting a shadowed path under the wrong covering zone fails",
      law: "shadowed paths",
      history: { constructed: "every cover verdict and a partly shadowed zone" },
      corrupt: (observations) =>
        observations.map((observation) =>
          observation.checkpoint === "reports"
            ? {
                ...observation,
                value: [
                  [{ zone: "z1", path: "src/a", coveringZone: "z0", coveringPath: "lib" }],
                  [],
                ],
              }
            : observation,
        ),
    },
  ],
});
