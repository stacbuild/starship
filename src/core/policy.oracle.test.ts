import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import type { Observation, OracleLaw } from "@stacbuild/starship/oracle";
import { Array, Option, Record, Result, Schema, String } from "effect";
import { CORE_RULE_META } from "./diagnostics.ts";
import type { CoreRuleId, DependencyField, PolicyEdge } from "./diagnostics.ts";
import { matchGlob, matchGlobWithin, pathSegments } from "./glob.ts";
import type { OracleStrictRule, Pack } from "./packs.ts";
import {
  compilePolicy,
  evaluateAllowedPath,
  evaluateDependency,
  evaluateImport,
  evaluateWorkspaces,
  strictOwnershipOf,
  workspaceOf,
} from "./policy.ts";
import type { DiscoveredWorkspaceSummary, WaiverRecord } from "./policy.ts";
import { CompiledPolicy } from "./schema.ts";
import type {
  CustomRule,
  DenySelector,
  RuleMeta,
  RuleSelector,
  StarshipKind,
  WorkspaceDecl,
  ZoneRule,
} from "./schema.ts";
import { Starship } from "./starship.ts";
import type { StarshipConfig } from "./starship.ts";
import { evaluateZoneImport } from "./zones.ts";

type Kind = StarshipKind;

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

const referenceSegments = (path: string): ReadonlyArray<string> =>
  Array.filter(String.split(path, /[\\/]/), (segment) => segment !== "" && segment !== ".");

const referenceGlob = (pattern: string, path: string): boolean => {
  const source = Array.join(
    Array.map(referenceSegments(pattern), (segment) =>
      segment === "**"
        ? "(?:/[^/]+)*"
        : `/${String.replaceAll("?", "[^/]")(String.replaceAll("*", "[^/]*")(String.replaceAll(/[.+^${}()|[\]\\]/g, globalThis.String.raw`\$&`)(segment)))}`,
    ),
    "",
  );
  const subject = Array.join(
    Array.map(referenceSegments(path), (segment) => `/${segment}`),
    "",
  );
  return new RegExp(`^${source}$`).test(subject);
};

const ObservedFinding = Schema.Struct({
  rule: Schema.String,
  detail: Schema.String,
  file: Schema.optionalKey(Schema.String),
  meta: Schema.Unknown,
  edge: Schema.optionalKey(Schema.Unknown),
});

type OwedFinding = {
  readonly rule: string;
  readonly meta: RuleMeta;
  readonly file?: string;
  readonly edge?: PolicyEdge;
};

type ExpectedFinding = {
  readonly finding: OwedFinding;
  readonly mentions: ReadonlyArray<string>;
};

type SummarizedFinding = {
  readonly rule: string;
  readonly file?: string;
  readonly meta: unknown;
  readonly edge?: unknown;
  readonly missing: ReadonlyArray<string>;
  readonly clean: boolean;
};

type FindingSummary = SummarizedFinding | { readonly malformed: unknown } | "threw" | undefined;

const summarize = (value: unknown, mentions: ReadonlyArray<string>): FindingSummary => {
  if (value === undefined) {
    return undefined;
  }
  if (value === "threw") {
    return "threw";
  }
  const decoded = Schema.decodeUnknownResult(ObservedFinding)(value);
  if (Result.isFailure(decoded)) {
    return { malformed: value };
  }
  const { detail, ...rest } = decoded.success;
  return {
    ...rest,
    missing: Array.filter(mentions, (mention) => !String.includes(mention)(detail)),
    clean: !String.includes("undefined")(detail) && !String.includes("\n")(detail),
  };
};

const owed = (expected: ExpectedFinding | undefined): FindingSummary =>
  expected === undefined ? undefined : { ...expected.finding, missing: [], clean: true };

const UnknownList = Schema.Array(Schema.Unknown);

const judged = (
  value: unknown,
  expected: ReadonlyArray<ExpectedFinding | undefined>,
): ReadonlyArray<FindingSummary> | "malformed" => {
  const decoded = Schema.decodeUnknownResult(UnknownList)(value);
  return Result.isSuccess(decoded)
    ? Array.map(decoded.success, (item, index) => summarize(item, expected[index]?.mentions ?? []))
    : "malformed";
};

const coreFinding = (
  rule: CoreRuleId,
  mentions: ReadonlyArray<string>,
  extra: { readonly file?: string; readonly edge?: PolicyEdge } = {},
): ExpectedFinding => ({ finding: { rule, meta: CORE_RULE_META[rule], ...extra }, mentions });

const roundTrip = (policy: CompiledPolicy): CompiledPolicy => {
  const codec = Schema.fromJsonString(CompiledPolicy);
  const encoded = Result.getOrThrow(Schema.encodeResult(codec)(policy));
  return Result.getOrThrow(Schema.decodeResult(codec)(encoded));
};

const GLOB_LAW = {
  statement: Array.join(
    [
      "A glob matches a path exactly when its segments match the path's segments.",
      "- Both split on slashes and backslashes, and drop empty and single-dot segments.",
      "- A star matches any run of characters within one segment.",
      "- A question mark matches one character.",
      "- A double star matches zero or more whole segments.",
      "- Every other character matches itself.",
      "A glob holds a path when the glob, extended by a double-star segment, matches the path.",
      "Splitting a path returns exactly these segments.",
    ],
    "\n",
  ),
  authority:
    "Starship v2 blueprint, section 1.1 (globs and ui.serverPaths), approved for SV1: a pure, dependency-free matcher.",
  limits:
    "Patterns and paths are built from a small vocabulary of segments with ., +, *, and ? characters; no brace or class syntax.",
} satisfies OracleLaw;

const PATTERN_TOKENS = ["a", "b", "ab", "a.ts", "a+b", "*", "?", "a*", "*b", "*.ts", "?b", "**"];

const PATH_TOKENS = ["a", "b", "ab", "ba", "aab", "a.ts", "axts", "a+b", "aab"];

type PathStyle = "plain" | "dot" | "trailing" | "backslash";

type GlobHistory = {
  readonly pattern: ReadonlyArray<string>;
  readonly patternStyle: PathStyle;
  readonly path: ReadonlyArray<string>;
  readonly pathStyle: PathStyle;
};

const styled = (segments: ReadonlyArray<string>, style: PathStyle): string =>
  style === "dot"
    ? `./${Array.join(segments, "/")}`
    : style === "trailing"
      ? `${Array.join(segments, "/")}/`
      : style === "backslash"
        ? Array.join(segments, "\\")
        : Array.join(segments, "/");

const styleArbitrary: fc.Arbitrary<PathStyle> = fc.constantFrom(
  "plain",
  "dot",
  "trailing",
  "backslash",
);

const STATE_SPAN_ZERO = "double-star-spans-no-segment";
const STATE_SPAN_MANY = "double-star-spans-several-segments";
const STATE_STAR = "star-matches-within-a-segment";
const STATE_QUESTION = "question-mark-matches-one-character";
const STATE_LITERAL_DOT = "literal-dot-rejects-other-character";
const STATE_NORMALIZED = "normalized-separators-and-dots";
const STATE_EMPTY_PATH = "empty-path";

oracleProperty({
  id: "glob-matching",
  owns: ["src/core/glob.ts"],
  law: GLOB_LAW,
  histories: {
    arbitrary: fc.record({
      pattern: fc.array(fc.constantFrom(...PATTERN_TOKENS), { maxLength: 4 }),
      patternStyle: styleArbitrary,
      path: fc.array(fc.constantFrom(...PATH_TOKENS), { maxLength: 4 }),
      pathStyle: styleArbitrary,
    }),
    runs: 300,
    fixedSeeds: [1],
    states: [
      STATE_SPAN_ZERO,
      STATE_SPAN_MANY,
      STATE_STAR,
      STATE_QUESTION,
      STATE_LITERAL_DOT,
      STATE_NORMALIZED,
      STATE_EMPTY_PATH,
    ],
    constructed: [
      {
        name: "a/**/b matches a/b",
        enters: [STATE_SPAN_ZERO],
        build: () => ({
          pattern: ["a", "**", "b"],
          patternStyle: "plain",
          path: ["a", "b"],
          pathStyle: "plain",
        }),
      },
      {
        name: "a/**/b matches a/ab/ba/b",
        enters: [STATE_SPAN_MANY],
        build: () => ({
          pattern: ["a", "**", "b"],
          patternStyle: "plain",
          path: ["a", "ab", "ba", "b"],
          pathStyle: "plain",
        }),
      },
      {
        name: "*.ts matches a.ts",
        enters: [STATE_STAR],
        build: () => ({
          pattern: ["*.ts"],
          patternStyle: "plain",
          path: ["a.ts"],
          pathStyle: "plain",
        }),
      },
      {
        name: "?b matches ab but not aab",
        enters: [STATE_QUESTION],
        build: () => ({ pattern: ["?b"], patternStyle: "plain", path: ["ab"], pathStyle: "plain" }),
      },
      {
        name: "a.ts does not match axts",
        enters: [STATE_LITERAL_DOT],
        build: () => ({
          pattern: ["a.ts"],
          patternStyle: "plain",
          path: ["axts"],
          pathStyle: "plain",
        }),
      },
      {
        name: "./a/b/ matches a\\b",
        enters: [STATE_NORMALIZED],
        build: () => ({
          pattern: ["a", "b"],
          patternStyle: "dot",
          path: ["a", "b"],
          pathStyle: "backslash",
        }),
      },
      {
        name: "a/**/b does not match a/ab",
        enters: [STATE_EMPTY_PATH],
        build: () => ({
          pattern: ["a", "**", "b"],
          patternStyle: "trailing",
          path: [],
          pathStyle: "dot",
        }),
      },
    ],
  },
  model: (history: GlobHistory) => {
    const pattern = styled(history.pattern, history.patternStyle);
    const path = styled(history.path, history.pathStyle);
    return {
      exact: referenceGlob(pattern, path),
      within: referenceGlob(`${pattern}/**`, path),
      segments: referenceSegments(path),
    };
  },
  driver: (history, observe) => {
    const pattern = styled(history.pattern, history.patternStyle);
    const path = styled(history.path, history.pathStyle);
    observe(
      "exact",
      attempt(() => matchGlob(pattern, path)),
    );
    observe(
      "within",
      attempt(() => matchGlobWithin(pattern, path)),
    );
    observe(
      "segments",
      attempt(() => pathSegments(path)),
    );
  },
  check: (_history, observations, expected) =>
    differs("exact", "matchGlob", observed(observations, "exact")?.value, expected.exact) ??
    differs(
      "within",
      "matchGlobWithin",
      observed(observations, "within")?.value,
      expected.within,
    ) ??
    differs(
      "segments",
      "pathSegments",
      observed(observations, "segments")?.value,
      expected.segments,
    ) ??
    pass,
  reached: (history, _observations, expected) => {
    const hit: Array<string> = [];
    const doubleStar = history.pattern.indexOf("**");
    if (expected.exact && doubleStar !== -1) {
      const span = history.path.length - (history.pattern.length - 1);
      hit.push(...(span === 0 ? [STATE_SPAN_ZERO] : span > 1 ? [STATE_SPAN_MANY] : []));
    }
    if (
      expected.exact &&
      Array.some(history.pattern, (token) => String.includes("*")(token) && token !== "**")
    ) {
      hit.push(STATE_STAR);
    }
    if (expected.exact && Array.some(history.pattern, (token) => String.includes("?")(token))) {
      hit.push(STATE_QUESTION);
    }
    if (!expected.exact && history.pattern.includes("a.ts") && history.path.includes("axts")) {
      hit.push(STATE_LITERAL_DOT);
    }
    if (expected.exact && history.patternStyle !== "plain" && history.pathStyle !== "plain") {
      hit.push(STATE_NORMALIZED);
    }
    if (history.path.length === 0) {
      hit.push(STATE_EMPTY_PATH);
    }
    return hit;
  },
  calibrations: [
    {
      name: "letting a literal dot match any character fails",
      law: "matchGlob",
      history: { constructed: "a.ts does not match axts" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "exact" ? { ...observation, value: true } : observation,
        ),
    },
  ],
});

const ZONE_LAW = {
  statement: Array.join(
    [
      "A file belongs to the first zone with a path that holds it.",
      "- A file outside every zone may import any file.",
      "- Files of one zone may import each other.",
      "- A zone may import a file outside every zone, unless it forbids external files.",
      "- A zone may import another zone, unless it denies that zone or its allow list omits it.",
      "Any other import is an import-zone finding.",
      "The finding names both files and carries the rule's metadata.",
    ],
    "\n",
  ),
  authority:
    "Starship v2 blueprint, section 1.1 (ui zones), approved for SV1 as intra-package import-zones.",
  limits:
    "Zones are directories src/z0 to src/z2 and files sit directly in or below them; zone paths are literal directories.",
} satisfies OracleLaw;

type ZonePlan = {
  readonly allowZones: ReadonlyArray<number> | null;
  readonly denyZones: ReadonlyArray<number>;
  readonly allowExternal: boolean | null;
};

type ZoneQuery = {
  readonly from: number | null;
  readonly to: number | null;
  readonly fromStyle: PathStyle;
  readonly deep: boolean;
};

type ZoneHistory = {
  readonly zones: ReadonlyArray<ZonePlan>;
  readonly queries: ReadonlyArray<ZoneQuery>;
};

const zoneName = (index: number): string => `z${index}`;

const zoneFile = (zone: number | null, deep: boolean): ReadonlyArray<string> =>
  zone === null ? ["lib", "f.ts"] : ["src", zoneName(zone), ...(deep ? ["deep"] : []), "f.ts"];

const zonesOf = (history: ZoneHistory): ReadonlyArray<ZoneRule> =>
  Array.map(history.zones, (zone, index) => {
    const base: ZoneRule = {
      name: zoneName(index),
      paths: [`src/${zoneName(index)}`],
      denyZones: Array.map(zone.denyZones, zoneName),
    };
    const allow: ZoneRule =
      zone.allowZones === null
        ? base
        : { ...base, allowZones: Array.map(zone.allowZones, zoneName) };
    return zone.allowExternal === null ? allow : { ...allow, allowExternal: zone.allowExternal };
  });

const zoneIndex = fc.nat({ max: 2 });

type ZoneFiles = {
  readonly from: string;
  readonly to: string;
};

const zoneQueryFiles = (query: ZoneQuery): ZoneFiles => ({
  from: styled(zoneFile(query.from, false), query.fromStyle),
  to: Array.join(zoneFile(query.to, query.deep), "/"),
});

const STATE_ZONE_DENY = "zone-denies-zone";
const STATE_ZONE_ALLOW_OMITS = "zone-allow-list-omits-zone";
const STATE_ZONE_ALLOWED = "zone-allows-zone";
const STATE_ZONE_EXTERNAL_BLOCKED = "zone-blocks-unzoned-file";
const STATE_ZONE_EXTERNAL_ALLOWED = "zone-allows-unzoned-file";
const STATE_ZONE_SAME = "same-zone-import";
const STATE_ZONE_UNZONED_SOURCE = "unzoned-source";

const zoneVerdict = (history: ZoneHistory, query: ZoneQuery): string => {
  const from = query.from === null ? undefined : history.zones[query.from];
  const target = query.to !== null && history.zones[query.to] !== undefined ? query.to : null;
  if (from === undefined) {
    return STATE_ZONE_UNZONED_SOURCE;
  }
  if (query.from === target) {
    return STATE_ZONE_SAME;
  }
  if (target === null) {
    return from.allowExternal === false ? STATE_ZONE_EXTERNAL_BLOCKED : STATE_ZONE_EXTERNAL_ALLOWED;
  }
  return from.denyZones.includes(target)
    ? STATE_ZONE_DENY
    : from.allowZones !== null && !from.allowZones.includes(target)
      ? STATE_ZONE_ALLOW_OMITS
      : STATE_ZONE_ALLOWED;
};

const ZONE_BLOCKED = new Set([
  STATE_ZONE_DENY,
  STATE_ZONE_ALLOW_OMITS,
  STATE_ZONE_EXTERNAL_BLOCKED,
]);

const zoneHistory = (
  zones: ReadonlyArray<ZonePlan>,
  queries: ReadonlyArray<ZoneQuery>,
): ZoneHistory => ({
  zones,
  queries,
});

const OPEN_ZONE: ZonePlan = { allowZones: null, denyZones: [], allowExternal: null };

oracleProperty({
  id: "zone-imports",
  owns: ["src/core/zones.ts#evaluateZoneImport"],
  law: ZONE_LAW,
  histories: {
    arbitrary: fc.record({
      zones: fc.array(
        fc.record({
          allowZones: fc.option(fc.uniqueArray(zoneIndex, { maxLength: 2 }), { nil: null }),
          denyZones: fc.uniqueArray(zoneIndex, { maxLength: 2 }),
          allowExternal: fc.option(fc.boolean(), { nil: null }),
        }),
        { minLength: 1, maxLength: 3 },
      ),
      queries: fc.array(
        fc.record({
          from: fc.option(zoneIndex, { nil: null }),
          to: fc.option(zoneIndex, { nil: null }),
          fromStyle: styleArbitrary,
          deep: fc.boolean(),
        }),
        { minLength: 1, maxLength: 8 },
      ),
    }),
    runs: 150,
    fixedSeeds: [1],
    states: [
      STATE_ZONE_DENY,
      STATE_ZONE_ALLOW_OMITS,
      STATE_ZONE_ALLOWED,
      STATE_ZONE_EXTERNAL_BLOCKED,
      STATE_ZONE_EXTERNAL_ALLOWED,
      STATE_ZONE_SAME,
      STATE_ZONE_UNZONED_SOURCE,
    ],
    constructed: [
      {
        name: "every zone verdict in one package",
        enters: [
          STATE_ZONE_DENY,
          STATE_ZONE_ALLOW_OMITS,
          STATE_ZONE_ALLOWED,
          STATE_ZONE_EXTERNAL_BLOCKED,
          STATE_ZONE_EXTERNAL_ALLOWED,
          STATE_ZONE_SAME,
          STATE_ZONE_UNZONED_SOURCE,
        ],
        build: () =>
          zoneHistory(
            [
              { allowZones: [0, 1], denyZones: [1], allowExternal: false },
              { allowZones: [1], denyZones: [], allowExternal: true },
              OPEN_ZONE,
            ],
            [
              { from: 0, to: 1, fromStyle: "dot", deep: true },
              { from: 0, to: 2, fromStyle: "plain", deep: false },
              { from: 1, to: 1, fromStyle: "plain", deep: true },
              { from: 0, to: null, fromStyle: "trailing", deep: false },
              { from: 1, to: null, fromStyle: "plain", deep: false },
              { from: null, to: 0, fromStyle: "plain", deep: false },
              { from: 2, to: 0, fromStyle: "backslash", deep: true },
            ],
          ),
      },
    ],
  },
  model: (history: ZoneHistory): ReadonlyArray<ExpectedFinding | undefined> =>
    Array.map(history.queries, (query) => {
      const files = zoneQueryFiles(query);
      return ZONE_BLOCKED.has(zoneVerdict(history, query))
        ? coreFinding("starship/import-zone", [
            files.from,
            files.to,
            `"${zoneName(query.from ?? 0)}"`,
          ])
        : undefined;
    }),
  driver: (history, observe) => {
    const zones = zonesOf(history);
    observe(
      "zones",
      Array.map(history.queries, (query) => {
        const files = zoneQueryFiles(query);
        return attempt(() => evaluateZoneImport(zones, files.from, files.to));
      }),
    );
  },
  check: (_history, observations, expected) =>
    differs(
      "zones",
      "zone verdicts",
      judged(observed(observations, "zones")?.value, expected),
      Array.map(expected, owed),
    ) ?? pass,
  reached: (history) => Array.map(history.queries, (query) => zoneVerdict(history, query)),
  calibrations: [
    {
      name: "allowing an import into a denied zone fails",
      law: "zone verdicts",
      history: { constructed: "every zone verdict in one package" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "zones" ? { ...observation, value: [undefined] } : observation,
        ),
    },
  ],
});

const ALLOWED_LAW = {
  statement: Array.join(
    [
      "A workspace that declares no allowed paths accepts every file.",
      "Every workspace accepts its test files.",
      "A workspace with allowed paths accepts any other file exactly when one path holds it.",
      "- A path names a file, a directory, or a glob of either.",
      "- A file outside them becomes an allowed-paths finding with that rule's metadata.",
      "- The finding names the file, the workspace, and the allowed paths joined by commas.",
    ],
    "\n",
  ),
  authority:
    "Track E F0 brief: allowedPaths on any workspace entry, enforced on every linted file by starship/allowed-paths.",
  limits:
    "One workspace with up to three allowed paths from a fixed pool of a file, a directory, and globs; files come from a fixed pool of package-relative paths.",
} satisfies OracleLaw;

const ALLOWED_WORKSPACE = "@acme/api";

const ALLOWED_POOL = ["src/index.ts", "src/handlers/**", "src/runtime", "*.config.ts"];

const ALLOWED_FILES: ReadonlyArray<ReadonlyArray<string>> = [
  ["src", "index.ts"],
  ["src", "handlers", "a.ts"],
  ["src", "handlers", "deep", "b.ts"],
  ["src", "runtime", "c.ts"],
  ["src", "util.ts"],
  ["vite.config.ts"],
  ["lib", "index.ts"],
];

type AllowedQuery = {
  readonly file: number;
  readonly style: PathStyle;
  readonly isTest: boolean;
};

type AllowedHistory = {
  readonly declared: ReadonlyArray<number> | null;
  readonly queries: ReadonlyArray<AllowedQuery>;
};

const STATE_ALLOWED_UNDECLARED = "workspace-without-allowed-paths";
const STATE_ALLOWED_FILE = "allowed-by-file-path";
const STATE_ALLOWED_GLOB = "allowed-by-glob";
const STATE_ALLOWED_DIRECTORY = "allowed-by-directory";
const STATE_ALLOWED_TEST = "test-file-outside-allowed-paths";
const STATE_ALLOWED_OUTSIDE = "file-outside-allowed-paths";

const allowedPathsOf = (history: AllowedHistory): ReadonlyArray<string> | undefined =>
  history.declared === null
    ? undefined
    : Array.map(history.declared, (index) => ALLOWED_POOL[index] ?? "");

const allowedFileOf = (query: AllowedQuery): string =>
  styled(ALLOWED_FILES[query.file] ?? [], query.style);

const allowedHolder = (paths: ReadonlyArray<string>, file: string): string | undefined =>
  Option.getOrUndefined(Array.findFirst(paths, (path) => referenceGlob(`${path}/**`, file)));

const allowedVerdict = (history: AllowedHistory, query: AllowedQuery): string => {
  const paths = allowedPathsOf(history);
  if (paths === undefined) {
    return STATE_ALLOWED_UNDECLARED;
  }
  const holder = allowedHolder(paths, allowedFileOf(query));
  if (holder === undefined) {
    return query.isTest ? STATE_ALLOWED_TEST : STATE_ALLOWED_OUTSIDE;
  }
  return String.includes("*")(holder)
    ? STATE_ALLOWED_GLOB
    : String.endsWith(".ts")(holder)
      ? STATE_ALLOWED_FILE
      : STATE_ALLOWED_DIRECTORY;
};

oracleProperty({
  id: "allowed-paths",
  owns: ["src/core/policy.ts#evaluateAllowedPath"],
  law: ALLOWED_LAW,
  histories: {
    arbitrary: fc.record({
      declared: fc.option(
        fc.uniqueArray(fc.nat({ max: ALLOWED_POOL.length - 1 }), { minLength: 1, maxLength: 3 }),
        { nil: null },
      ),
      queries: fc.array(
        fc.record({
          file: fc.nat({ max: ALLOWED_FILES.length - 1 }),
          style: styleArbitrary,
          isTest: fc.boolean(),
        }),
        { minLength: 1, maxLength: 8 },
      ),
    }),
    runs: 150,
    fixedSeeds: [1],
    states: [
      STATE_ALLOWED_UNDECLARED,
      STATE_ALLOWED_FILE,
      STATE_ALLOWED_GLOB,
      STATE_ALLOWED_DIRECTORY,
      STATE_ALLOWED_TEST,
      STATE_ALLOWED_OUTSIDE,
    ],
    constructed: [
      {
        name: "every allowed-path verdict in one workspace",
        enters: [
          STATE_ALLOWED_FILE,
          STATE_ALLOWED_GLOB,
          STATE_ALLOWED_DIRECTORY,
          STATE_ALLOWED_TEST,
          STATE_ALLOWED_OUTSIDE,
        ],
        build: (): AllowedHistory => ({
          declared: [0, 1, 2],
          queries: [
            { file: 0, style: "dot", isTest: false },
            { file: 2, style: "backslash", isTest: false },
            { file: 3, style: "plain", isTest: true },
            { file: 4, style: "plain", isTest: true },
            { file: 4, style: "plain", isTest: false },
            { file: 5, style: "trailing", isTest: false },
          ],
        }),
      },
      {
        name: "a workspace without allowed paths allows every file",
        enters: [STATE_ALLOWED_UNDECLARED],
        build: (): AllowedHistory => ({
          declared: null,
          queries: [
            { file: 4, style: "plain", isTest: false },
            { file: 6, style: "plain", isTest: true },
          ],
        }),
      },
    ],
  },
  model: (history: AllowedHistory): ReadonlyArray<ExpectedFinding | undefined> =>
    Array.map(history.queries, (query) =>
      allowedVerdict(history, query) === STATE_ALLOWED_OUTSIDE
        ? coreFinding("starship/allowed-paths", [
            allowedFileOf(query),
            ALLOWED_WORKSPACE,
            Array.join(allowedPathsOf(history) ?? [], ", "),
          ])
        : undefined,
    ),
  driver: (history, observe) => {
    const paths = allowedPathsOf(history);
    const workspace =
      paths === undefined
        ? { name: ALLOWED_WORKSPACE }
        : { name: ALLOWED_WORKSPACE, allowedPaths: paths };
    observe(
      "paths",
      Array.map(history.queries, (query) =>
        attempt(() =>
          evaluateAllowedPath(workspace, {
            fileRelative: allowedFileOf(query),
            isTest: query.isTest,
          }),
        ),
      ),
    );
  },
  check: (_history, observations, expected) =>
    differs(
      "paths",
      "allowed-path verdicts",
      judged(observed(observations, "paths")?.value, expected),
      Array.map(expected, owed),
    ) ?? pass,
  reached: (history) => Array.map(history.queries, (query) => allowedVerdict(history, query)),
  calibrations: [
    {
      name: "allowing a file outside the allowed paths fails",
      law: "allowed-path verdicts",
      history: { constructed: "every allowed-path verdict in one workspace" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "paths"
            ? { ...observation, value: [undefined, undefined, undefined, undefined, undefined] }
            : observation,
        ),
    },
  ],
});

const MEMBER_NAMES = ["@acme/p0", "@acme/p1", "@acme/p2", "@acme/p3", "@acme/p4", "@acme/p5"];

const DB_PACKAGE = "@acme/db";

const GHOST = "@acme/ghost";

const EXTERNALS = ["left-pad", "@ext/kit", "orm-kit", "@orm/core"];

const TARGET_NAMES = [...MEMBER_NAMES, DB_PACKAGE, GHOST, ...EXTERNALS];

const KINDS: ReadonlyArray<Kind> = [
  "service",
  "ui",
  "domain",
  "vendor",
  "platform",
  "shared",
  "tooling",
];

const LAYER: Readonly<Record<Exclude<Kind, "tooling">, number>> = {
  shared: 0,
  platform: 1,
  domain: 2,
  vendor: 2,
  service: 3,
  ui: 3,
};

const isolated = (kind: Kind): boolean => kind === "domain" || kind === "vendor";

type MemberPlan = {
  readonly kind: Kind;
  readonly db: boolean;
  readonly wire: boolean;
  readonly allowServer: ReadonlyArray<string> | null;
  readonly library: boolean;
  readonly serviceOnly: boolean | null;
};

type SelectorPlan =
  { readonly name: string } | { readonly first: Kind; readonly rest: ReadonlyArray<Kind> };

type DenyItemPlan = SelectorPlan | { readonly pattern: string };

type DenyPlan =
  | DenyItemPlan
  | {
      readonly list: { readonly first: DenyItemPlan; readonly rest: ReadonlyArray<DenyItemPlan> };
    };

type RulePlan = {
  readonly from: SelectorPlan;
  readonly deny: DenyPlan;
  readonly allowTests: boolean;
  readonly example: boolean;
};

type WaiverPlan = {
  readonly query: number;
  readonly active: boolean;
  readonly kind: WaiverRecord["kind"];
  readonly variant: "exact" | "other-from" | "other-target";
};

type ModelWorkspace = {
  readonly name: string;
  readonly kind: Kind;
  readonly db: string | null;
  readonly wire: boolean;
  readonly allowServer: ReadonlyArray<string> | null;
  readonly library: boolean;
  readonly serviceOnly: boolean | null;
};

const memberArbitrary: fc.Arbitrary<MemberPlan> = fc.oneof(
  fc.record({
    kind: fc.constant("ui"),
    db: fc.constant(false),
    wire: fc.constant(false),
    allowServer: fc.option(
      fc.uniqueArray(fc.constantFrom(...MEMBER_NAMES, DB_PACKAGE), { maxLength: 3 }),
      { nil: null },
    ),
    library: fc.constant(false),
    serviceOnly: fc.constant(null),
  }),
  fc.record({
    kind: fc.constant("ui"),
    db: fc.constant(false),
    wire: fc.constant(false),
    allowServer: fc.constant(null),
    library: fc.constant(true),
    serviceOnly: fc.constant(null),
  }),
  fc.record({
    kind: fc.constantFrom("domain", "vendor"),
    db: fc.boolean(),
    wire: fc.constant(false),
    allowServer: fc.constant(null),
    library: fc.constant(false),
    serviceOnly: fc.constant(null),
  }),
  fc.record({
    kind: fc.constant("shared"),
    db: fc.constant(false),
    wire: fc.boolean(),
    allowServer: fc.constant(null),
    library: fc.constant(false),
    serviceOnly: fc.constant(null),
  }),
  fc.record({
    kind: fc.constant("platform"),
    db: fc.constant(false),
    wire: fc.constant(false),
    allowServer: fc.constant(null),
    library: fc.constant(false),
    serviceOnly: fc.constantFrom(null, false, true),
  }),
  fc.record({
    kind: fc.constantFrom("service", "tooling"),
    db: fc.constant(false),
    wire: fc.constant(false),
    allowServer: fc.constant(null),
    library: fc.constant(false),
    serviceOnly: fc.constant(null),
  }),
);

const selectorArbitrary: fc.Arbitrary<SelectorPlan> = fc.oneof(
  fc.record({ name: fc.constantFrom(...TARGET_NAMES) }),
  fc.record({
    first: fc.constantFrom(...KINDS),
    rest: fc.uniqueArray(fc.constantFrom(...KINDS), { maxLength: 2 }),
  }),
);

const DENY_PATTERNS = [
  "@acme/*",
  "@orm/*",
  "orm-*",
  "*-pad",
  "*",
  "@ext/kit",
  "@ext/*",
  "node:*",
  "node:fs",
  "bun:*",
];

const denyItemArbitrary: fc.Arbitrary<DenyItemPlan> = fc.oneof(
  selectorArbitrary,
  fc.record({ pattern: fc.constantFrom(...DENY_PATTERNS) }),
);

const denyArbitrary: fc.Arbitrary<DenyPlan> = fc.oneof(
  denyItemArbitrary,
  fc.record({
    list: fc.record({
      first: denyItemArbitrary,
      rest: fc.array(denyItemArbitrary, { maxLength: 2 }),
    }),
  }),
);

const ruleArbitrary: fc.Arbitrary<RulePlan> = fc.record({
  from: selectorArbitrary,
  deny: denyArbitrary,
  allowTests: fc.boolean(),
  example: fc.boolean(),
});

const waiverArbitrary: fc.Arbitrary<WaiverPlan> = fc.record({
  query: fc.nat({ max: 7 }),
  active: fc.boolean(),
  kind: fc.constantFrom("dag-edge", "import"),
  variant: fc.constantFrom("exact", "other-from", "other-target"),
});

const RULE_WAYS: CustomRule["ways"] = [{ safety: "care", text: "Route it through a service." }];

const ruleId = (index: number): string => `acme/rule-${index}`;

const selectorOf = (plan: SelectorPlan): RuleSelector =>
  "name" in plan ? plan.name : { kind: [plan.first, ...plan.rest] };

const denyItemOf = (plan: DenyItemPlan): DenySelector =>
  "pattern" in plan ? plan.pattern : selectorOf(plan);

const denyOf = (plan: DenyPlan): CustomRule["deny"] => {
  if (!("list" in plan)) {
    return denyItemOf(plan);
  }
  return [denyItemOf(plan.list.first), ...Array.map(plan.list.rest, denyItemOf)];
};

const ruleOf = (plan: RulePlan, index: number): CustomRule => {
  const base: CustomRule = {
    id: ruleId(index),
    from: selectorOf(plan.from),
    deny: denyOf(plan.deny),
    why: "Keep these packages apart.",
    ways: RULE_WAYS,
    allowTests: plan.allowTests,
  };
  return plan.example ? { ...base, example: { finding: "a uses b", fixed: "a uses c" } } : base;
};

const ruleMetaOf = (plan: RulePlan, index: number): RuleMeta => {
  const base: RuleMeta = { id: ruleId(index), why: "Keep these packages apart.", ways: RULE_WAYS };
  return plan.example ? { ...base, example: { finding: "a uses b", fixed: "a uses c" } } : base;
};

const modelSelects = (plan: SelectorPlan, name: string, kind: Kind | undefined): boolean =>
  "name" in plan
    ? plan.name === name
    : kind !== undefined && (plan.first === kind || plan.rest.includes(kind));

const wildcard = (pattern: string, name: string): boolean => {
  if (pattern === "") {
    return name === "";
  }
  const [head, rest] = [Option.getOrUndefined(String.charAt(0)(pattern)), String.slice(1)(pattern)];
  return head === "*"
    ? wildcard(rest, name) ||
        (name !== "" &&
          Option.getOrUndefined(String.charAt(0)(name)) !== "/" &&
          wildcard(pattern, String.slice(1)(name)))
    : Option.getOrUndefined(String.charAt(0)(name)) === head &&
        wildcard(rest, String.slice(1)(name));
};

const modelDenies = (plan: DenyPlan, name: string, kind: Kind | undefined): boolean =>
  Array.some("list" in plan ? [plan.list.first, ...plan.list.rest] : [plan], (item) =>
    "pattern" in item ? wildcard(item.pattern, name) : modelSelects(item, name, kind),
  );

const DB_WORKSPACE: ModelWorkspace = {
  name: DB_PACKAGE,
  kind: "platform",
  db: null,
  wire: false,
  allowServer: null,
  library: false,
  serviceOnly: null,
};

const modelWorkspaces = (
  members: ReadonlyArray<MemberPlan>,
  database: boolean,
): ReadonlyArray<ModelWorkspace> => [
  ...Array.map(members, (member, index) => ({
    name: MEMBER_NAMES[index] ?? GHOST,
    kind: member.kind,
    db: member.db && database ? `slice${index}` : null,
    wire: member.kind === "shared" && member.wire,
    allowServer: member.allowServer,
    library: member.library,
    serviceOnly: member.serviceOnly,
  })),
  ...(database ? [DB_WORKSPACE] : []),
];

const modelReachable = (from: ModelWorkspace, to: ModelWorkspace): boolean => {
  if (from.kind === "tooling") {
    return true;
  }
  if (to.library) {
    return from.kind === "ui";
  }
  if (from.library) {
    return to.kind === "shared";
  }
  if (to.serviceOnly === true && from.serviceOnly !== true) {
    return from.kind === "service" || from.kind === "ui";
  }
  const downward = to.kind !== "tooling" && LAYER[to.kind] < LAYER[from.kind];
  return (
    downward || (from.kind === to.kind && (from.kind === "platform" || from.kind === "shared"))
  );
};

const modelEdge = (
  from: ModelWorkspace,
  to: ModelWorkspace,
  dev: boolean,
  server: boolean,
  database: boolean,
): CoreRuleId | undefined => {
  if (to.kind === "tooling") {
    return dev || from.kind === "tooling" ? undefined : "starship/tooling-no-prod-import";
  }
  if (!modelReachable(from, to)) {
    return isolated(from.kind) && isolated(to.kind)
      ? "starship/domain-vendor-isolation"
      : "starship/kind-matrix";
  }
  if (
    from.kind === "ui" &&
    to.kind !== "shared" &&
    !to.library &&
    !(server && (from.allowServer ?? []).includes(to.name))
  ) {
    return "starship/ui-browser-boundary";
  }
  if (database && to.name === DB_PACKAGE && isolated(from.kind) && from.db === null) {
    return "starship/db-owner-required";
  }
  return to.wire &&
    from.kind !== "service" &&
    from.kind !== "ui" &&
    from.kind !== "tooling" &&
    !from.wire
    ? "starship/wire-isolation"
    : undefined;
};

const firstRule = (
  rules: ReadonlyArray<RulePlan>,
  from: ModelWorkspace,
  target: string,
  targetKind: Kind | undefined,
  dev: boolean,
): number =>
  Option.getOrElse(
    Array.findFirstIndex(
      rules,
      (rule) =>
        !(dev && rule.allowTests) &&
        modelSelects(rule.from, from.name, from.kind) &&
        modelDenies(rule.deny, target, targetKind),
    ),
    () => -1,
  );

type DatabasePlan = {
  readonly prefix: boolean;
  readonly runtime: boolean;
  readonly allowed: boolean;
  readonly orm: boolean;
};

const BARE_DATABASE: DatabasePlan = { prefix: false, runtime: false, allowed: false, orm: false };

const databasePack = (plan: DatabasePlan): Pack => {
  const base = plan.orm
    ? { package: DB_PACKAGE, banOrmInShells: ["orm-kit", "@orm/core"] }
    : { package: DB_PACKAGE };
  const prefixed = plan.prefix ? { ...base, schemaPrefix: "tables/" } : base;
  const runtime = plan.runtime ? { ...prefixed, runtimeSubpath: "connect" } : prefixed;
  return Starship.database(plan.allowed ? { ...runtime, allowedSubpaths: ["migrate"] } : runtime);
};

const configOf = (
  members: ReadonlyArray<MemberPlan>,
  database: DatabasePlan | null,
  hosts: ReadonlyArray<string>,
  rules: ReadonlyArray<RulePlan>,
): StarshipConfig => {
  const entries: Array<[string, WorkspaceDecl]> = Array.map(members, (member, index) => {
    const base: WorkspaceDecl =
      member.db && database !== null
        ? { kind: member.kind, db: `slice${index}` }
        : { kind: member.kind };
    const wired: WorkspaceDecl =
      member.kind === "shared" && member.wire ? { ...base, wire: true } : base;
    const decl: WorkspaceDecl =
      member.serviceOnly === null
        ? wired
        : { ...wired, platform: { serviceOnly: member.serviceOnly } };
    return [
      MEMBER_NAMES[index] ?? GHOST,
      member.library
        ? { ...decl, ui: { library: true } }
        : member.allowServer === null
          ? decl
          : { ...decl, ui: { serverPaths: ["src/server"], allowServer: member.allowServer } },
    ];
  });
  const dbEntry: [string, WorkspaceDecl] = [DB_PACKAGE, { kind: "platform" }];
  const packages = Record.fromEntries(database === null ? entries : [...entries, dbEntry]);
  const packs: Array<Pack> = [Starship.core(), Starship.effect({ hosts })];
  const [first, ...rest] = Array.map(rules, ruleOf);
  return Starship.define({
    workspaces: { packages },
    packs: [
      ...packs,
      ...(database === null ? [] : [databasePack(database)]),
      ...(first === undefined ? [] : [Starship.rules([first, ...rest])]),
    ],
  });
};

const discoveredOf = (
  members: ReadonlyArray<MemberPlan>,
  database: boolean,
): ReadonlyArray<DiscoveredWorkspaceSummary> => [
  ...Array.map(members, (_member, index) => ({
    name: MEMBER_NAMES[index] ?? GHOST,
    dir: `pkgs/p${index}`,
  })),
  ...(database ? [{ name: DB_PACKAGE, dir: "pkgs/db" }] : []),
];

const waiverRecords = (
  waivers: ReadonlyArray<WaiverPlan>,
  edges: ReadonlyArray<{ readonly from: string; readonly target: string }>,
): ReadonlyArray<WaiverRecord> =>
  Array.flatMap(waivers, (waiver) => {
    const edge = edges[waiver.query % Math.max(edges.length, 1)];
    if (edge === undefined) {
      return [];
    }
    return [
      {
        status: waiver.active ? "active" : "inactive",
        kind: waiver.kind,
        from: waiver.variant === "other-from" ? GHOST : edge.from,
        target: waiver.variant === "other-target" ? `${edge.target}-other` : edge.target,
      },
    ];
  });

const waivedBy = (
  records: ReadonlyArray<WaiverRecord>,
  kind: WaiverRecord["kind"],
  from: string,
  target: string,
): boolean =>
  Array.some(
    records,
    (record) =>
      record.status === "active" &&
      record.kind === kind &&
      record.from === from &&
      record.target === target,
  );

const DEPENDENCY_LAW = {
  statement: Array.join(
    [
      "A dependency gets the first match:",
      "- tooling-no-prod-import: production needs tooling.",
      "- domain-vendor-isolation: domain or vendor needs another.",
      "- kind-matrix: target not lower in service/ui, domain/vendor, platform, shared.",
      "- kind-matrix: ui library needs more than shared.",
      "- kind-matrix: domain, vendor, or plain platform needs service-only platform.",
      "- ui-browser-boundary: ui needs an unlisted package above shared.",
      "- db-owner-required: sliceless domain or vendor needs the database.",
      "- wire-isolation: non-wire below service and ui needs wire.",
      "- Custom rule denies it, unless it allows dev.",
      "Platform and shared allow their kind. Ui allows libraries.",
      "Tooling and undeclared sources pass.",
      "Only exact active waivers hide findings. JSON copies match.",
    ],
    "\n",
  ),
  authority:
    "Starship v2 blueprint, sections 1.1 (downward DAG, tooling dev-only) and 1.2 (core, database, effect, and rules packs; active sunset waivers only), approved for SV1; starship#48, item 3 (service and ui kinds that only tooling depends on); starship#88 (wire isolation below service, ui, and tooling); starship#171 and GLOSSARY.md, UI library (ui packages that several apps share); starship#194 and GLOSSARY.md, Service-only platform (platform packages that domain, vendor, shared, and other platform packages never reach).",
  limits:
    "Up to six declared packages, one database package, two custom rules whose deny is one selector or a list of exact names, scope globs, node:/bun: modules, and kinds, and four waivers; dependency specs are names, not resolved paths.",
} satisfies OracleLaw;

type DependencyQuery = {
  readonly from: string;
  readonly to: string;
  readonly field: DependencyField;
};

type DependencyHistory = {
  readonly members: ReadonlyArray<MemberPlan>;
  readonly database: boolean;
  readonly rules: ReadonlyArray<RulePlan>;
  readonly queries: ReadonlyArray<DependencyQuery>;
  readonly waivers: ReadonlyArray<WaiverPlan>;
};

type DependencyOutcome = {
  readonly base: ExpectedFinding | undefined;
  readonly waived: ExpectedFinding | undefined;
};

const dependencyRecords = (history: DependencyHistory): ReadonlyArray<WaiverRecord> =>
  waiverRecords(
    history.waivers,
    Array.map(history.queries, (query) => ({ from: query.from, target: query.to })),
  );

const expectedDependency = (
  history: DependencyHistory,
  query: DependencyQuery,
): DependencyOutcome => {
  const workspaces = modelWorkspaces(history.members, history.database);
  const from = Option.getOrUndefined(
    Array.findFirst(workspaces, (workspace) => workspace.name === query.from),
  );
  const to = Option.getOrUndefined(
    Array.findFirst(workspaces, (workspace) => workspace.name === query.to),
  );
  if (from === undefined) {
    return { base: undefined, waived: undefined };
  }
  const dev = query.field === "devDependencies";
  const edge: PolicyEdge = { from: query.from, to: query.to, field: query.field };
  const builtIn = to === undefined ? undefined : modelEdge(from, to, dev, true, history.database);
  const cause =
    builtIn === "starship/kind-matrix" && to?.serviceOnly === true ? ["serviceOnly: true"] : [];
  const custom = firstRule(history.rules, from, query.to, to?.kind, dev);
  const customPlan = history.rules[custom];
  const base: ExpectedFinding | undefined =
    builtIn !== undefined
      ? coreFinding(builtIn, [query.from, query.to, ...cause], { edge })
      : customPlan === undefined
        ? undefined
        : {
            finding: { rule: ruleId(custom), meta: ruleMetaOf(customPlan, custom), edge },
            mentions: [query.from, query.to],
          };
  return {
    base,
    waived: waivedBy(dependencyRecords(history), "dag-edge", query.from, query.to)
      ? undefined
      : base,
  };
};

const STATE_DEP_TOOLING_PROD = "production-edge-to-tooling-rejected";
const STATE_DEP_TOOLING_DEV = "dev-edge-to-tooling-accepted";
const STATE_DEP_ISOLATION = "domain-vendor-edge-rejected";
const STATE_DEP_UPWARD = "upward-edge-rejected";
const STATE_DEP_DOWNWARD = "downward-edge-accepted";
const STATE_DEP_UI_GATED = "ui-edge-outside-allow-server-rejected";
const STATE_DEP_UI_ALLOWED = "ui-edge-in-allow-server-accepted";
const STATE_DEP_UI_PURE = "ui-without-server-config-reaches-below-shared-rejected";
const STATE_DEP_SHELL_TARGET = "edge-into-service-or-ui-rejected";
const STATE_DEP_TOOLING_SHELL = "tooling-edge-into-service-or-ui-accepted";
const STATE_DEP_LIBRARY_USED = "ui-edge-to-library-accepted";
const STATE_DEP_LIBRARY_ABOVE = "library-edge-above-shared-rejected";
const STATE_DEP_LIBRARY_HIDDEN = "non-ui-edge-to-library-rejected";
const STATE_DEP_SERVICE_ONLY_USED = "service-edge-to-service-only-platform-accepted";
const STATE_DEP_SERVICE_ONLY_SERVED = "ui-edge-to-service-only-platform-accepted";
const STATE_DEP_SERVICE_ONLY_PEER = "edge-between-service-only-platforms-accepted";
const STATE_DEP_SERVICE_ONLY_HIDDEN = "lower-edge-to-service-only-platform-rejected";
const STATE_DEP_SERVICE_ONLY_OFF = "domain-edge-to-platform-with-service-only-off-accepted";
const STATE_DEP_DB_OWNER = "database-edge-without-db-rejected";
const STATE_DEP_WIRE_BLOCKED = "non-wire-below-shell-to-wire-rejected";
const STATE_DEP_WIRE_ALLOWED = "shell-or-wire-to-wire-accepted";
const STATE_DEP_CUSTOM_KIND = "custom-kind-selector-hit";
const STATE_DEP_CUSTOM_NAME = "custom-name-selector-hit";
const STATE_DEP_CUSTOM_PATTERN = "custom-pattern-selector-hit";
const STATE_DEP_CUSTOM_LIST = "custom-deny-list-hit";
const STATE_DEP_ALLOW_TESTS = "custom-rule-exempts-dev-edge";
const STATE_DEP_WAIVED = "active-waiver-suppresses-finding";
const STATE_DEP_INACTIVE = "inactive-waiver-changes-nothing";
const STATE_DEP_NEAR_MISS = "near-miss-waiver-changes-nothing";
const STATE_DEP_GHOST = "undeclared-source-ignored";

const dependencyStates = (history: DependencyHistory): ReadonlyArray<string> => {
  const workspaces = modelWorkspaces(history.members, history.database);
  const records = dependencyRecords(history);
  return Array.flatMap(history.queries, (query) => {
    const hit: Array<string> = [];
    const from = Option.getOrUndefined(
      Array.findFirst(workspaces, (workspace) => workspace.name === query.from),
    );
    const to = Option.getOrUndefined(
      Array.findFirst(workspaces, (workspace) => workspace.name === query.to),
    );
    const outcome = expectedDependency(history, query);
    const rule = outcome.base?.finding.rule;
    if (from === undefined) {
      return [STATE_DEP_GHOST];
    }
    const dev = query.field === "devDependencies";
    hit.push(
      ...(rule === "starship/tooling-no-prod-import" ? [STATE_DEP_TOOLING_PROD] : []),
      ...(to?.kind === "tooling" && dev && from.kind !== "tooling" ? [STATE_DEP_TOOLING_DEV] : []),
      ...(rule === "starship/domain-vendor-isolation" ? [STATE_DEP_ISOLATION] : []),
      ...(rule === "starship/kind-matrix" ? [STATE_DEP_UPWARD] : []),
      ...(rule === "starship/ui-browser-boundary" ? [STATE_DEP_UI_GATED] : []),
      ...(rule === "starship/ui-browser-boundary" && from.allowServer === null
        ? [STATE_DEP_UI_PURE]
        : []),
      ...(to?.library === true && from.kind === "ui" && rule === undefined
        ? [STATE_DEP_LIBRARY_USED]
        : []),
      ...(from.library && to?.library === false && rule === "starship/kind-matrix"
        ? [STATE_DEP_LIBRARY_ABOVE]
        : []),
      ...(to?.library === true && from.kind !== "ui" && rule === "starship/kind-matrix"
        ? [STATE_DEP_LIBRARY_HIDDEN]
        : []),
      ...((to?.kind === "service" || (to?.kind === "ui" && !to.library)) && from.kind !== "tooling"
        ? [STATE_DEP_SHELL_TARGET]
        : []),
      ...((to?.kind === "service" || to?.kind === "ui") && from.kind === "tooling"
        ? [STATE_DEP_TOOLING_SHELL]
        : []),
      ...(to?.serviceOnly === true && from.kind === "service" && rule === undefined
        ? [STATE_DEP_SERVICE_ONLY_USED]
        : []),
      ...(to?.serviceOnly === true && from.kind === "ui" && rule === undefined
        ? [STATE_DEP_SERVICE_ONLY_SERVED]
        : []),
      ...(to?.serviceOnly === true && from.serviceOnly === true && rule === undefined
        ? [STATE_DEP_SERVICE_ONLY_PEER]
        : []),
      ...(to?.serviceOnly === true &&
      (isolated(from.kind) || from.kind === "platform") &&
      rule === "starship/kind-matrix"
        ? [STATE_DEP_SERVICE_ONLY_HIDDEN]
        : []),
      ...(to?.serviceOnly === false && from.kind === "domain" && rule === undefined
        ? [STATE_DEP_SERVICE_ONLY_OFF]
        : []),
      ...(rule === "starship/db-owner-required" ? [STATE_DEP_DB_OWNER] : []),
      ...(rule === "starship/wire-isolation" ? [STATE_DEP_WIRE_BLOCKED] : []),
      ...(to?.wire === true && rule === undefined ? [STATE_DEP_WIRE_ALLOWED] : []),
    );
    if (
      to !== undefined &&
      to.kind !== "tooling" &&
      from.kind !== "tooling" &&
      rule === undefined
    ) {
      hit.push(
        LAYER[to.kind] < LAYER[from.kind] ? STATE_DEP_DOWNWARD : "",
        from.allowServer?.includes(to.name) === true ? STATE_DEP_UI_ALLOWED : "",
      );
    }
    const custom = Option.getOrUndefined(
      Array.findFirst(history.rules, (_rule, index) => ruleId(index) === rule),
    );
    if (custom !== undefined) {
      hit.push(
        "list" in custom.deny
          ? STATE_DEP_CUSTOM_LIST
          : "pattern" in custom.deny
            ? STATE_DEP_CUSTOM_PATTERN
            : "name" in custom.deny
              ? STATE_DEP_CUSTOM_NAME
              : STATE_DEP_CUSTOM_KIND,
      );
    }
    if (
      dev &&
      rule === undefined &&
      Array.some(
        history.rules,
        (candidate) =>
          candidate.allowTests &&
          modelSelects(candidate.from, from.name, from.kind) &&
          modelDenies(candidate.deny, query.to, to?.kind),
      )
    ) {
      hit.push(STATE_DEP_ALLOW_TESTS);
    }
    if (outcome.base !== undefined) {
      const matching = Array.filter(
        records,
        (record) => record.from === query.from && record.target === query.to,
      );
      hit.push(
        outcome.waived === undefined ? STATE_DEP_WAIVED : "",
        Array.some(matching, (record) => record.status === "inactive") ? STATE_DEP_INACTIVE : "",
        Array.some(
          records,
          (record) =>
            record.status === "active" &&
            record.kind === "dag-edge" &&
            (record.from === query.from) !== (record.target === query.to),
        ) && outcome.waived !== undefined
          ? STATE_DEP_NEAR_MISS
          : "",
      );
    }
    return Array.filter(hit, (state) => state !== "");
  });
};

const toolingReachable = (
  history: DependencyHistory,
  accepted: ReadonlyArray<boolean>,
): ReadonlyArray<string> => {
  const workspaces = modelWorkspaces(history.members, history.database);
  const kindOf = (name: string): Kind | undefined =>
    Option.getOrUndefined(Array.findFirst(workspaces, (workspace) => workspace.name === name))
      ?.kind;
  const edges = Array.filter(
    history.queries,
    (query, index) =>
      query.field !== "devDependencies" &&
      accepted[index] === true &&
      kindOf(query.from) !== undefined &&
      kindOf(query.to) !== undefined,
  );
  const nonTooling = Array.filter(workspaces, (workspace) => workspace.kind !== "tooling");
  return Array.flatMap(nonTooling, (workspace) => {
    const seen = new Set([workspace.name]);
    const queue = [workspace.name];
    for (let node = queue.pop(); node !== undefined; node = queue.pop()) {
      for (const edge of edges) {
        if (edge.from === node && !seen.has(edge.to)) {
          seen.add(edge.to);
          queue.push(edge.to);
        }
      }
    }
    return Array.flatMap([...seen], (name) =>
      kindOf(name) === "tooling" ? [`${workspace.name} -> ${name}`] : [],
    );
  });
};

const dependencyQueryArbitrary: fc.Arbitrary<DependencyQuery> = fc.record({
  from: fc.constantFrom(...MEMBER_NAMES, GHOST),
  to: fc.constantFrom(...TARGET_NAMES),
  field: fc.constantFrom(
    "dependencies",
    "devDependencies",
    "peerDependencies",
    "optionalDependencies",
  ),
});

const p = (index: number): string => MEMBER_NAMES[index] ?? GHOST;

const SHOWCASE_MEMBERS: ReadonlyArray<MemberPlan> = [
  {
    kind: "ui",
    db: false,
    wire: false,
    allowServer: [p(1), DB_PACKAGE],
    library: false,
    serviceOnly: null,
  },
  { kind: "domain", db: true, wire: false, allowServer: null, library: false, serviceOnly: null },
  { kind: "vendor", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
  {
    kind: "platform",
    db: false,
    wire: false,
    allowServer: null,
    library: false,
    serviceOnly: null,
  },
  { kind: "shared", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
  { kind: "tooling", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
];

const SHELL_MEMBERS: ReadonlyArray<MemberPlan> = [
  { kind: "service", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
  { kind: "service", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
  { kind: "ui", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
  { kind: "tooling", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
  { kind: "domain", db: true, wire: false, allowServer: null, library: false, serviceOnly: null },
  { kind: "shared", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
];

const LIBRARY_MEMBERS: ReadonlyArray<MemberPlan> = [
  { kind: "ui", db: false, wire: false, allowServer: [p(5)], library: false, serviceOnly: null },
  { kind: "ui", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
  { kind: "ui", db: false, wire: false, allowServer: null, library: true, serviceOnly: null },
  { kind: "ui", db: false, wire: false, allowServer: null, library: true, serviceOnly: null },
  { kind: "shared", db: false, wire: true, allowServer: null, library: false, serviceOnly: null },
  { kind: "domain", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
];

const SERVICE_ONLY_MEMBERS: ReadonlyArray<MemberPlan> = [
  {
    kind: "platform",
    db: false,
    wire: false,
    allowServer: null,
    library: false,
    serviceOnly: true,
  },
  {
    kind: "platform",
    db: false,
    wire: false,
    allowServer: null,
    library: false,
    serviceOnly: true,
  },
  {
    kind: "platform",
    db: false,
    wire: false,
    allowServer: null,
    library: false,
    serviceOnly: false,
  },
  { kind: "domain", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
  { kind: "ui", db: false, wire: false, allowServer: [p(0)], library: false, serviceOnly: null },
  { kind: "service", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
];

const WIRE_MEMBERS: ReadonlyArray<MemberPlan> = [
  { kind: "service", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
  { kind: "ui", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
  { kind: "domain", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
  { kind: "shared", db: false, wire: false, allowServer: null, library: false, serviceOnly: null },
  { kind: "shared", db: false, wire: true, allowServer: null, library: false, serviceOnly: null },
  { kind: "shared", db: false, wire: true, allowServer: null, library: false, serviceOnly: null },
];

oracleProperty({
  id: "dependency-edges",
  owns: [
    "src/core/policy.ts#compilePolicy",
    "src/core/policy.ts#evaluateDependency",
    "src/core/policy.ts#workspaceOf",
  ],
  law: DEPENDENCY_LAW,
  histories: {
    arbitrary: fc.record({
      members: fc.array(memberArbitrary, { minLength: 1, maxLength: 6 }),
      database: fc.boolean(),
      rules: fc.array(ruleArbitrary, { maxLength: 2 }),
      queries: fc.array(dependencyQueryArbitrary, { minLength: 1, maxLength: 8 }),
      waivers: fc.array(waiverArbitrary, { maxLength: 4 }),
    }),
    runs: 150,
    fixedSeeds: [1],
    states: [
      STATE_DEP_TOOLING_PROD,
      STATE_DEP_TOOLING_DEV,
      STATE_DEP_ISOLATION,
      STATE_DEP_UPWARD,
      STATE_DEP_DOWNWARD,
      STATE_DEP_UI_GATED,
      STATE_DEP_UI_ALLOWED,
      STATE_DEP_UI_PURE,
      STATE_DEP_SHELL_TARGET,
      STATE_DEP_TOOLING_SHELL,
      STATE_DEP_LIBRARY_USED,
      STATE_DEP_LIBRARY_ABOVE,
      STATE_DEP_LIBRARY_HIDDEN,
      STATE_DEP_SERVICE_ONLY_USED,
      STATE_DEP_SERVICE_ONLY_SERVED,
      STATE_DEP_SERVICE_ONLY_PEER,
      STATE_DEP_SERVICE_ONLY_HIDDEN,
      STATE_DEP_SERVICE_ONLY_OFF,
      STATE_DEP_DB_OWNER,
      STATE_DEP_WIRE_BLOCKED,
      STATE_DEP_WIRE_ALLOWED,
      STATE_DEP_CUSTOM_KIND,
      STATE_DEP_CUSTOM_NAME,
      STATE_DEP_CUSTOM_PATTERN,
      STATE_DEP_CUSTOM_LIST,
      STATE_DEP_ALLOW_TESTS,
      STATE_DEP_WAIVED,
      STATE_DEP_INACTIVE,
      STATE_DEP_NEAR_MISS,
      STATE_DEP_GHOST,
    ],
    constructed: [
      {
        name: "every kind edge in one workspace",
        enters: [
          STATE_DEP_TOOLING_PROD,
          STATE_DEP_TOOLING_DEV,
          STATE_DEP_ISOLATION,
          STATE_DEP_UPWARD,
          STATE_DEP_DOWNWARD,
          STATE_DEP_UI_GATED,
          STATE_DEP_UI_ALLOWED,
          STATE_DEP_DB_OWNER,
        ],
        build: () => ({
          members: SHOWCASE_MEMBERS,
          database: true,
          rules: [],
          queries: [
            { from: p(1), to: p(5), field: "dependencies" },
            { from: p(1), to: p(5), field: "devDependencies" },
            { from: p(1), to: p(2), field: "dependencies" },
            { from: p(4), to: p(3), field: "peerDependencies" },
            { from: p(1), to: p(3), field: "dependencies" },
            { from: p(0), to: p(3), field: "dependencies" },
            { from: p(0), to: p(1), field: "optionalDependencies" },
            { from: p(2), to: DB_PACKAGE, field: "dependencies" },
          ],
          waivers: [],
        }),
      },
      {
        name: "services and ui packages use lower kinds and only tooling uses them",
        enters: [
          STATE_DEP_DOWNWARD,
          STATE_DEP_UPWARD,
          STATE_DEP_UI_PURE,
          STATE_DEP_SHELL_TARGET,
          STATE_DEP_TOOLING_SHELL,
        ],
        build: () => ({
          members: SHELL_MEMBERS,
          database: true,
          rules: [],
          queries: [
            { from: p(0), to: p(4), field: "dependencies" },
            { from: p(0), to: p(1), field: "dependencies" },
            { from: p(0), to: p(2), field: "devDependencies" },
            { from: p(2), to: p(0), field: "dependencies" },
            { from: p(2), to: p(4), field: "dependencies" },
            { from: p(2), to: p(5), field: "dependencies" },
            { from: p(3), to: p(0), field: "dependencies" },
            { from: p(3), to: p(2), field: "devDependencies" },
          ],
          waivers: [],
        }),
      },
      {
        name: "two apps share ui libraries that never reach an app or a kind above shared",
        enters: [
          STATE_DEP_LIBRARY_USED,
          STATE_DEP_LIBRARY_ABOVE,
          STATE_DEP_LIBRARY_HIDDEN,
          STATE_DEP_SHELL_TARGET,
        ],
        build: () => ({
          members: LIBRARY_MEMBERS,
          database: true,
          rules: [],
          queries: [
            { from: p(0), to: p(2), field: "dependencies" },
            { from: p(2), to: p(3), field: "dependencies" },
            { from: p(3), to: p(4), field: "dependencies" },
            { from: p(0), to: p(1), field: "dependencies" },
            { from: p(2), to: p(0), field: "devDependencies" },
            { from: p(2), to: p(5), field: "dependencies" },
            { from: p(2), to: DB_PACKAGE, field: "dependencies" },
            { from: p(5), to: p(2), field: "dependencies" },
          ],
          waivers: [],
        }),
      },
      {
        name: "service-only platforms serve services, listing ui packages, and each other",
        enters: [
          STATE_DEP_SERVICE_ONLY_USED,
          STATE_DEP_SERVICE_ONLY_SERVED,
          STATE_DEP_SERVICE_ONLY_PEER,
          STATE_DEP_SERVICE_ONLY_HIDDEN,
          STATE_DEP_SERVICE_ONLY_OFF,
          STATE_DEP_UI_GATED,
        ],
        build: () => ({
          members: SERVICE_ONLY_MEMBERS,
          database: false,
          rules: [],
          queries: [
            { from: p(5), to: p(0), field: "dependencies" },
            { from: p(4), to: p(0), field: "dependencies" },
            { from: p(4), to: p(1), field: "dependencies" },
            { from: p(1), to: p(0), field: "dependencies" },
            { from: p(0), to: p(2), field: "dependencies" },
            { from: p(2), to: p(0), field: "dependencies" },
            { from: p(3), to: p(0), field: "devDependencies" },
            { from: p(3), to: p(2), field: "dependencies" },
          ],
          waivers: [],
        }),
      },
      {
        name: "wire packages are reachable only from shells, tooling, and wire packages",
        enters: [STATE_DEP_WIRE_BLOCKED, STATE_DEP_WIRE_ALLOWED],
        build: () => ({
          members: WIRE_MEMBERS,
          database: false,
          rules: [],
          queries: [
            { from: p(0), to: p(4), field: "dependencies" },
            { from: p(1), to: p(4), field: "dependencies" },
            { from: p(5), to: p(4), field: "dependencies" },
            { from: p(2), to: p(4), field: "dependencies" },
            { from: p(3), to: p(4), field: "dependencies" },
            { from: p(3), to: p(4), field: "devDependencies" },
          ],
          waivers: [],
        }),
      },
      {
        name: "custom rules by kind and by name with a dev exemption",
        enters: [STATE_DEP_CUSTOM_KIND, STATE_DEP_CUSTOM_NAME, STATE_DEP_ALLOW_TESTS],
        build: () => ({
          members: SHOWCASE_MEMBERS,
          database: true,
          rules: [
            {
              from: { first: "platform", rest: ["vendor"] },
              deny: { first: "shared", rest: [] },
              allowTests: true,
              example: true,
            },
            { from: { name: p(1) }, deny: { name: "left-pad" }, allowTests: false, example: false },
          ],
          queries: [
            { from: p(3), to: p(4), field: "dependencies" },
            { from: p(1), to: "left-pad", field: "dependencies" },
            { from: p(3), to: p(4), field: "devDependencies" },
          ],
          waivers: [],
        }),
      },
      {
        name: "custom rules deny a scope glob inside a list and an unscoped glob",
        enters: [STATE_DEP_CUSTOM_LIST, STATE_DEP_CUSTOM_PATTERN],
        build: () => ({
          members: SHOWCASE_MEMBERS,
          database: true,
          rules: [
            {
              from: { name: p(0) },
              deny: {
                list: { first: { first: "shared", rest: [] }, rest: [{ pattern: "@acme/*" }] },
              },
              allowTests: false,
              example: true,
            },
            {
              from: { first: "domain", rest: [] },
              deny: { pattern: "orm-*" },
              allowTests: true,
              example: false,
            },
          ],
          queries: [
            { from: p(0), to: p(1), field: "dependencies" },
            { from: p(1), to: "orm-kit", field: "dependencies" },
            { from: p(1), to: "@orm/core", field: "dependencies" },
            { from: p(1), to: "orm-kit", field: "devDependencies" },
          ],
          waivers: [],
        }),
      },
      {
        name: "waivers suppress only their exact active edge",
        enters: [STATE_DEP_WAIVED, STATE_DEP_INACTIVE, STATE_DEP_NEAR_MISS, STATE_DEP_GHOST],
        build: () => ({
          members: SHOWCASE_MEMBERS,
          database: false,
          rules: [],
          queries: [
            { from: p(1), to: p(2), field: "dependencies" },
            { from: p(4), to: p(3), field: "dependencies" },
            { from: p(1), to: p(5), field: "dependencies" },
            { from: GHOST, to: p(3), field: "dependencies" },
          ],
          waivers: [
            { query: 0, active: true, kind: "dag-edge", variant: "exact" },
            { query: 1, active: false, kind: "dag-edge", variant: "exact" },
            { query: 2, active: true, kind: "dag-edge", variant: "other-target" },
            { query: 2, active: true, kind: "import", variant: "exact" },
          ],
        }),
      },
    ],
  },
  model: (history: DependencyHistory) => {
    const outcomes = Array.map(history.queries, (query) => expectedDependency(history, query));
    return {
      base: Array.map(outcomes, (outcome) => outcome.base),
      waived: Array.map(outcomes, (outcome) => outcome.waived),
    };
  },
  driver: (history, observe) => {
    const compiled = attempt(() =>
      compilePolicy(
        configOf(history.members, history.database ? BARE_DATABASE : null, [], history.rules),
        discoveredOf(history.members, history.database),
      ),
    );
    const clone = compiled === "threw" ? "threw" : attempt(() => roundTrip(compiled));
    const records = dependencyRecords(history);
    const evaluate = (
      target: CompiledPolicy | "threw",
      query: DependencyQuery,
      waivers: ReadonlyArray<WaiverRecord> | null,
    ) =>
      target === "threw"
        ? "threw"
        : attempt(() =>
            evaluateDependency(
              target,
              waivers === null
                ? { from: query.from, to: query.to, field: query.field }
                : { from: query.from, to: query.to, field: query.field, waivers },
            ),
          );
    observe(
      "base",
      Array.map(history.queries, (query) => evaluate(compiled, query, null)),
    );
    observe(
      "clone",
      Array.map(history.queries, (query) => evaluate(clone, query, null)),
    );
    observe(
      "waived",
      Array.map(history.queries, (query) => evaluate(compiled, query, records)),
    );
  },
  check: (history, observations, expected) => {
    const base = judged(observed(observations, "base")?.value, expected.base);
    const accepted =
      base === "malformed" ? [] : Array.map(base, (verdict) => verdict === undefined);
    return (
      differs("base", "edge verdicts", base, Array.map(expected.base, owed)) ??
      differs(
        "clone",
        "json round trip",
        judged(observed(observations, "clone")?.value, expected.base),
        Array.map(expected.base, owed),
      ) ??
      differs(
        "waived",
        "waiver strictness",
        judged(observed(observations, "waived")?.value, expected.waived),
        Array.map(expected.waived, owed),
      ) ??
      differs(
        "base",
        "tooling unreachable from production",
        toolingReachable(history, accepted),
        [],
      ) ??
      pass
    );
  },
  reached: (history) => dependencyStates(history),
  calibrations: [
    {
      name: "accepting a domain that depends on a vendor fails",
      law: "edge verdicts",
      history: { constructed: "every kind edge in one workspace" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "base" ? { ...observation, value: [undefined] } : observation,
        ),
    },
    {
      name: "a waiver that suppresses a neighbouring edge fails",
      law: "waiver strictness",
      history: { constructed: "waivers suppress only their exact active edge" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "waived"
            ? { ...observation, value: [undefined, undefined, undefined, undefined] }
            : observation,
        ),
    },
  ],
});

const IMPORT_LAW = {
  statement: Array.join(
    [
      "An import between two declared packages gets the first violation in this order:",
      "- shared-browser-safe: shared production code imports a Node or Bun module.",
      "- db-no-orm-in-shells: service or ui production code imports a banned ORM.",
      "- A dependency rule. Tests count as dev dependencies, and the server allowlist needs a server path.",
      "- db-runtime-subpath: production code outside service, ui, hosts, and tooling imports the runtime subpath.",
      "- db-slice-isolation: a slice owner imports beyond the root, its slice, and the allowed subpaths.",
      "- A custom rule denies it, unless the rule allows tests and a test imports it.",
      "Same-package and undeclared imports pass.",
      "Only an exact, active import waiver hides a finding.",
      "JSON round trips change no answer.",
    ],
    "\n",
  ),
  authority:
    "Starship v2 blueprint, sections 1.1 (browser boundary, shared browser safety) and 1.2 (database pack subpath lock, runtimeSubpath, allowedSubpaths, banOrmInShells; effect hosts; rules; active sunset waivers only), approved for SV1; starship#48, item 3 (service and ui kinds).",
  limits:
    "Up to six declared packages, one database package with default or custom prefix and runtime subpath, two custom rules whose deny is one selector or a list of exact names, scope globs, node:/bun: modules, and kinds, and a fixed vocabulary of files, subpaths, and external specifiers; relative specifiers stand for cross-package paths.",
} satisfies OracleLaw;

type ImportTarget =
  | { readonly workspace: string; readonly sub: string; readonly relative: boolean }
  | { readonly external: string };

type ImportQuery = {
  readonly from: string;
  readonly file: string;
  readonly isTest: boolean;
  readonly target: ImportTarget;
};

type ImportHistory = {
  readonly members: ReadonlyArray<MemberPlan>;
  readonly database: DatabasePlan | null;
  readonly hosts: ReadonlyArray<string>;
  readonly rules: ReadonlyArray<RulePlan>;
  readonly queries: ReadonlyArray<ImportQuery>;
  readonly waivers: ReadonlyArray<WaiverPlan>;
};

type ResolvedImport = {
  readonly specifier: string;
  readonly targetPackage: string | undefined;
};

const IMPORT_FILES = [
  "src/index.ts",
  "src/server/api.ts",
  "./src/server/",
  Array.join(["src", "server", "deep", "x.ts"], "\\"),
  "lib/server/x.ts",
];

const IMPORT_SUBPATHS = [
  "",
  "/x",
  "/schema/slice0",
  "/schema/slice1",
  "/tables/slice0",
  "/tables/slice1",
  "/runtime",
  "/runtime/pool",
  "/connect",
  "/migrate",
  "/migrate/v1",
];

const EXTERNAL_SPECIFIERS = [
  "orm-kit",
  "orm-kit/sub",
  "@orm/core",
  "@orm/core/pg",
  "left-pad",
  "@ext/kit/x",
  "node:fs",
  "bun:sqlite",
];

const ORM_PACKAGES: ReadonlySet<string> = new Set(["orm-kit", "@orm/core"]);

const resolvedImport = (target: ImportTarget): ResolvedImport =>
  "external" in target
    ? { specifier: target.external, targetPackage: undefined }
    : {
        specifier: target.relative ? "../other/src/x.ts" : `${target.workspace}${target.sub}`,
        targetPackage: target.workspace,
      };

const modelPackageName = (specifier: string): string =>
  Array.join(String.split(specifier, "/").slice(0, String.startsWith("@")(specifier) ? 2 : 1), "/");

const within = (base: string, path: string): boolean =>
  path === base || String.startsWith(`${base}/`)(path);

const modelDatabaseImport = (
  history: ImportHistory,
  database: DatabasePlan,
  from: ModelWorkspace,
  specifier: string,
  dev: boolean,
): CoreRuleId | undefined => {
  const runtime = database.runtime ? "connect" : "runtime";
  const prefix = database.prefix ? "tables/" : "schema/";
  const sub =
    specifier === DB_PACKAGE
      ? ""
      : String.startsWith(`${DB_PACKAGE}/`)(specifier)
        ? String.slice(DB_PACKAGE.length + 1)(specifier)
        : specifier;
  if (within(runtime, sub)) {
    return dev ||
      from.kind === "service" ||
      from.kind === "ui" ||
      from.kind === "tooling" ||
      history.hosts.includes(from.name)
      ? undefined
      : "starship/db-runtime-subpath";
  }
  return from.db === null ||
    sub === "" ||
    within(`${prefix}${from.db}`, sub) ||
    (database.allowed && within("migrate", sub))
    ? undefined
    : "starship/db-slice-isolation";
};

const importRecords = (history: ImportHistory): ReadonlyArray<WaiverRecord> =>
  waiverRecords(
    history.waivers,
    Array.map(history.queries, (query) => ({
      from: query.from,
      target: resolvedImport(query.target).specifier,
    })),
  );

const expectedImport = (history: ImportHistory, query: ImportQuery): DependencyOutcome => {
  const workspaces = modelWorkspaces(history.members, history.database !== null);
  const from = Option.getOrUndefined(
    Array.findFirst(workspaces, (workspace) => workspace.name === query.from),
  );
  const { specifier, targetPackage } = resolvedImport(query.target);
  if (from === undefined || targetPackage === query.from) {
    return { base: undefined, waived: undefined };
  }
  const dev = query.isTest;
  const to = Option.getOrUndefined(
    Array.findFirst(workspaces, (workspace) => workspace.name === targetPackage),
  );
  const server = from.allowServer !== null && referenceGlob("src/server/**", query.file);
  const database = history.database;
  const runtimeRule: CoreRuleId | undefined =
    !dev && from.kind === "shared" && /^(?:node|bun):/.test(specifier)
      ? "starship/shared-browser-safe"
      : !dev &&
          (from.kind === "service" || from.kind === "ui") &&
          database?.orm === true &&
          ORM_PACKAGES.has(modelPackageName(specifier))
        ? "starship/db-no-orm-in-shells"
        : undefined;
  const edgeRule =
    to === undefined ? undefined : modelEdge(from, to, dev, server, database !== null);
  const databaseRule =
    to?.name === DB_PACKAGE && database !== null
      ? modelDatabaseImport(history, database, from, specifier, dev)
      : undefined;
  const targetName = targetPackage ?? modelPackageName(specifier);
  const custom = firstRule(history.rules, from, targetName, to?.kind, dev);
  const customPlan = history.rules[custom];
  const base: ExpectedFinding | undefined =
    runtimeRule !== undefined
      ? coreFinding(runtimeRule, [query.from, specifier])
      : edgeRule !== undefined
        ? coreFinding(edgeRule, [query.from, to?.name ?? ""])
        : databaseRule !== undefined
          ? coreFinding(databaseRule, [query.from, specifier])
          : customPlan === undefined
            ? undefined
            : {
                finding: { rule: ruleId(custom), meta: ruleMetaOf(customPlan, custom) },
                mentions: [query.from, targetName],
              };
  return {
    base,
    waived: waivedBy(importRecords(history), "import", query.from, specifier) ? undefined : base,
  };
};

const importQueryArbitrary: fc.Arbitrary<ImportQuery> = fc.record({
  from: fc.constantFrom(...MEMBER_NAMES, GHOST),
  file: fc.constantFrom(...IMPORT_FILES),
  isTest: fc.boolean(),
  target: fc.oneof(
    fc.record({
      workspace: fc.constantFrom(...MEMBER_NAMES, DB_PACKAGE, GHOST),
      sub: fc.constantFrom(...IMPORT_SUBPATHS),
      relative: fc.boolean(),
    }),
    fc.record({ external: fc.constantFrom(...EXTERNAL_SPECIFIERS) }),
  ),
});

const databasePlanArbitrary: fc.Arbitrary<DatabasePlan> = fc.record({
  prefix: fc.boolean(),
  runtime: fc.boolean(),
  allowed: fc.boolean(),
  orm: fc.boolean(),
});

const STATE_IMPORT_SHARED_RUNTIME = "shared-runtime-module-rejected";
const STATE_IMPORT_SHARED_TEST = "shared-runtime-module-in-test-accepted";
const STATE_IMPORT_ORM = "ui-orm-import-rejected";
const STATE_IMPORT_SERVICE_ORM = "service-orm-import-rejected";
const STATE_IMPORT_SERVICE_RUNTIME = "service-runtime-import-accepted";
const STATE_IMPORT_UI_RUNTIME = "ui-server-runtime-import-accepted";
const STATE_IMPORT_BROWSER = "browser-file-import-rejected";
const STATE_IMPORT_SERVER = "server-file-import-accepted";
const STATE_IMPORT_LIBRARY = "browser-file-imports-library";
const STATE_IMPORT_LIBRARY_SERVER = "server-file-imports-unlisted-library";
const STATE_IMPORT_SERVICE_ONLY_SERVER = "server-file-imports-service-only-platform";
const STATE_IMPORT_SERVICE_ONLY_BROWSER = "browser-file-import-of-service-only-platform-rejected";
const STATE_IMPORT_SERVICE_ONLY_TEST = "domain-test-import-of-service-only-platform-rejected";
const STATE_IMPORT_OWN_SLICE = "owner-imports-own-slice";
const STATE_IMPORT_OTHER_SLICE = "owner-imports-other-slice";
const STATE_IMPORT_ALLOWED_SUBPATH = "owner-imports-allowed-subpath";
const STATE_IMPORT_RUNTIME_REJECTED = "runtime-import-rejected";
const STATE_IMPORT_RUNTIME_HOST = "runtime-import-from-host-accepted";
const STATE_IMPORT_RUNTIME_TEST = "runtime-import-from-test-accepted";
const STATE_IMPORT_SELF = "self-import-ignored";
const STATE_IMPORT_CUSTOM = "custom-rule-on-external-package";
const STATE_IMPORT_CUSTOM_RUNTIME = "custom-pattern-denies-runtime-module";
const STATE_IMPORT_WAIVED = "active-import-waiver-suppresses-finding";

const importStates = (history: ImportHistory): ReadonlyArray<string> => {
  const workspaces = modelWorkspaces(history.members, history.database !== null);
  return Array.flatMap(history.queries, (query) => {
    const from = Option.getOrUndefined(
      Array.findFirst(workspaces, (workspace) => workspace.name === query.from),
    );
    const { specifier, targetPackage } = resolvedImport(query.target);
    const outcome = expectedImport(history, query);
    const rule = outcome.base?.finding.rule;
    const runtimeModule = /^(?:node|bun):/.test(specifier);
    const database = history.database;
    const toDatabase = targetPackage === DB_PACKAGE && database !== null && from !== undefined;
    const sub = toDatabase ? String.slice(DB_PACKAGE.length + 1)(specifier) : "";
    const runtime = database?.runtime === true ? "connect" : "runtime";
    const library =
      from?.kind === "ui" &&
      rule === undefined &&
      targetPackage !== query.from &&
      Array.some(workspaces, (workspace) => workspace.name === targetPackage && workspace.library);
    const served =
      from?.allowServer !== null &&
      from?.allowServer !== undefined &&
      referenceGlob("src/server/**", query.file);
    const serviceOnly = Array.some(
      workspaces,
      (workspace) => workspace.name === targetPackage && workspace.serviceOnly === true,
    );
    const states = [
      serviceOnly && served && rule === undefined ? STATE_IMPORT_SERVICE_ONLY_SERVER : "",
      serviceOnly && !served && rule === "starship/ui-browser-boundary"
        ? STATE_IMPORT_SERVICE_ONLY_BROWSER
        : "",
      serviceOnly && query.isTest && from?.kind === "domain" && rule === "starship/kind-matrix"
        ? STATE_IMPORT_SERVICE_ONLY_TEST
        : "",
      library && !served ? STATE_IMPORT_LIBRARY : "",
      library && served && !from.allowServer.includes(targetPackage ?? "")
        ? STATE_IMPORT_LIBRARY_SERVER
        : "",
      rule === "starship/shared-browser-safe" ? STATE_IMPORT_SHARED_RUNTIME : "",
      from?.kind === "shared" && runtimeModule && query.isTest ? STATE_IMPORT_SHARED_TEST : "",
      rule === "starship/db-no-orm-in-shells" && from?.kind === "ui" ? STATE_IMPORT_ORM : "",
      rule === "starship/db-no-orm-in-shells" && from?.kind === "service"
        ? STATE_IMPORT_SERVICE_ORM
        : "",
      toDatabase && within(runtime, sub) && rule === undefined && !query.isTest
        ? from.kind === "service"
          ? STATE_IMPORT_SERVICE_RUNTIME
          : from.kind === "ui"
            ? STATE_IMPORT_UI_RUNTIME
            : ""
        : "",
      rule === "starship/ui-browser-boundary" ? STATE_IMPORT_BROWSER : "",
      from?.allowServer !== null &&
      from?.allowServer !== undefined &&
      targetPackage !== undefined &&
      from.allowServer.includes(targetPackage) &&
      rule === undefined &&
      referenceGlob("src/server/**", query.file)
        ? STATE_IMPORT_SERVER
        : "",
      toDatabase && from?.db !== null && rule === undefined && String.endsWith(from?.db ?? "-")(sub)
        ? STATE_IMPORT_OWN_SLICE
        : "",
      rule === "starship/db-slice-isolation" ? STATE_IMPORT_OTHER_SLICE : "",
      toDatabase && from?.db !== null && rule === undefined && within("migrate", sub)
        ? STATE_IMPORT_ALLOWED_SUBPATH
        : "",
      rule === "starship/db-runtime-subpath" ? STATE_IMPORT_RUNTIME_REJECTED : "",
      toDatabase &&
      within(runtime, sub) &&
      rule === undefined &&
      history.hosts.includes(query.from) &&
      !query.isTest &&
      from?.kind === "platform"
        ? STATE_IMPORT_RUNTIME_HOST
        : "",
      toDatabase && within(runtime, sub) && rule === undefined && query.isTest && from?.db !== null
        ? STATE_IMPORT_RUNTIME_TEST
        : "",
      from !== undefined && targetPackage === query.from ? STATE_IMPORT_SELF : "",
      rule !== undefined && String.startsWith("acme/")(rule) && targetPackage === undefined
        ? STATE_IMPORT_CUSTOM
        : "",
      rule !== undefined && String.startsWith("acme/")(rule) && runtimeModule
        ? STATE_IMPORT_CUSTOM_RUNTIME
        : "",
      outcome.base !== undefined && outcome.waived === undefined ? STATE_IMPORT_WAIVED : "",
    ];
    return Array.filter(states, (state) => state !== "");
  });
};

const workspaceTarget = (workspace: string, sub: string): ImportTarget => ({
  workspace,
  sub,
  relative: false,
});

const importQuery = (
  from: string,
  target: ImportTarget,
  file = "src/index.ts",
  isTest = false,
): ImportQuery => ({ from, file, isTest, target });

oracleProperty({
  id: "import-boundaries",
  owns: ["src/core/policy.ts#evaluateImport", "src/core/patterns.ts#packageNameOf"],
  law: IMPORT_LAW,
  histories: {
    arbitrary: fc.record({
      members: fc.array(memberArbitrary, { minLength: 1, maxLength: 6 }),
      database: fc.option(databasePlanArbitrary, { nil: null }),
      hosts: fc.uniqueArray(fc.constantFrom(...MEMBER_NAMES), { maxLength: 2 }),
      rules: fc.array(ruleArbitrary, { maxLength: 2 }),
      queries: fc.array(importQueryArbitrary, { minLength: 1, maxLength: 16 }),
      waivers: fc.array(waiverArbitrary, { maxLength: 4 }),
    }),
    runs: 150,
    fixedSeeds: [1],
    states: [
      STATE_IMPORT_SHARED_RUNTIME,
      STATE_IMPORT_SHARED_TEST,
      STATE_IMPORT_ORM,
      STATE_IMPORT_SERVICE_ORM,
      STATE_IMPORT_SERVICE_RUNTIME,
      STATE_IMPORT_UI_RUNTIME,
      STATE_IMPORT_BROWSER,
      STATE_IMPORT_SERVER,
      STATE_IMPORT_LIBRARY,
      STATE_IMPORT_LIBRARY_SERVER,
      STATE_IMPORT_SERVICE_ONLY_SERVER,
      STATE_IMPORT_SERVICE_ONLY_BROWSER,
      STATE_IMPORT_SERVICE_ONLY_TEST,
      STATE_IMPORT_OWN_SLICE,
      STATE_IMPORT_OTHER_SLICE,
      STATE_IMPORT_ALLOWED_SUBPATH,
      STATE_IMPORT_RUNTIME_REJECTED,
      STATE_IMPORT_RUNTIME_HOST,
      STATE_IMPORT_RUNTIME_TEST,
      STATE_IMPORT_SELF,
      STATE_IMPORT_CUSTOM,
      STATE_IMPORT_CUSTOM_RUNTIME,
      STATE_IMPORT_WAIVED,
    ],
    constructed: [
      {
        name: "every import boundary in one workspace",
        enters: [
          STATE_IMPORT_SHARED_RUNTIME,
          STATE_IMPORT_SHARED_TEST,
          STATE_IMPORT_ORM,
          STATE_IMPORT_BROWSER,
          STATE_IMPORT_SERVER,
          STATE_IMPORT_OWN_SLICE,
          STATE_IMPORT_OTHER_SLICE,
          STATE_IMPORT_ALLOWED_SUBPATH,
          STATE_IMPORT_RUNTIME_REJECTED,
          STATE_IMPORT_RUNTIME_HOST,
          STATE_IMPORT_RUNTIME_TEST,
          STATE_IMPORT_SELF,
          STATE_IMPORT_CUSTOM,
          STATE_IMPORT_CUSTOM_RUNTIME,
          STATE_IMPORT_WAIVED,
        ],
        build: () => ({
          members: SHOWCASE_MEMBERS,
          database: { prefix: false, runtime: false, allowed: true, orm: true },
          hosts: [p(3)],
          rules: [
            {
              from: { first: "domain", rest: [] },
              deny: { name: "left-pad" },
              allowTests: false,
              example: true,
            },
            {
              from: { first: "domain", rest: [] },
              deny: { list: { first: { pattern: "@ext/*" }, rest: [{ pattern: "node:*" }] } },
              allowTests: true,
              example: false,
            },
          ],
          queries: [
            importQuery(p(4), { external: "node:fs" }),
            importQuery(p(4), { external: "bun:sqlite" }, "src/index.ts", true),
            importQuery(p(0), { external: "@orm/core/pg" }, "src/server/api.ts"),
            importQuery(p(0), workspaceTarget(p(1), "")),
            importQuery(p(0), workspaceTarget(p(1), "/x"), "src/server/api.ts"),
            importQuery(p(1), workspaceTarget(DB_PACKAGE, "/schema/slice1")),
            importQuery(p(1), workspaceTarget(DB_PACKAGE, "/schema/slice0")),
            importQuery(p(1), workspaceTarget(DB_PACKAGE, "/migrate/v1")),
            importQuery(p(1), workspaceTarget(DB_PACKAGE, "/runtime")),
            importQuery(p(3), workspaceTarget(DB_PACKAGE, "/runtime/pool")),
            importQuery(p(1), workspaceTarget(DB_PACKAGE, "/runtime"), "src/index.ts", true),
            importQuery(p(2), workspaceTarget(p(2), "/x")),
            importQuery(p(1), { external: "left-pad" }),
            importQuery(p(1), { external: "node:fs" }),
            importQuery(p(1), { external: "@ext/kit/x" }, "src/index.ts", true),
          ],
          waivers: [{ query: 0, active: true, kind: "import", variant: "exact" }],
        }),
      },
      {
        name: "browser and server files of an app import a ui library that no list names",
        enters: [STATE_IMPORT_LIBRARY, STATE_IMPORT_LIBRARY_SERVER, STATE_IMPORT_BROWSER],
        build: () => ({
          members: LIBRARY_MEMBERS,
          database: null,
          hosts: [],
          rules: [],
          queries: [
            importQuery(p(0), workspaceTarget(p(2), "")),
            importQuery(p(0), workspaceTarget(p(2), "/x"), "src/server/api.ts"),
            importQuery(p(1), workspaceTarget(p(3), "")),
            importQuery(p(2), workspaceTarget(p(3), ""), "src/server/api.ts"),
            importQuery(p(2), workspaceTarget(p(5), ""), "src/server/api.ts"),
            importQuery(p(0), workspaceTarget(p(5), "")),
            importQuery(p(0), workspaceTarget(p(1), ""), "src/server/api.ts"),
          ],
          waivers: [],
        }),
      },
      {
        name: "server files import a listed service-only platform, and browser files and domains never do",
        enters: [
          STATE_IMPORT_SERVICE_ONLY_SERVER,
          STATE_IMPORT_SERVICE_ONLY_BROWSER,
          STATE_IMPORT_SERVICE_ONLY_TEST,
        ],
        build: () => ({
          members: SERVICE_ONLY_MEMBERS,
          database: null,
          hosts: [],
          rules: [],
          queries: [
            importQuery(p(4), workspaceTarget(p(0), ""), "src/server/api.ts"),
            importQuery(p(4), workspaceTarget(p(0), "")),
            importQuery(p(4), workspaceTarget(p(1), ""), "src/server/api.ts"),
            importQuery(p(3), workspaceTarget(p(0), "/x"), "src/index.ts", true),
            importQuery(p(5), workspaceTarget(p(0), "/x")),
          ],
          waivers: [],
        }),
      },
      {
        name: "service and ui packages open the runtime but never the banned ORM",
        enters: [
          STATE_IMPORT_SERVICE_ORM,
          STATE_IMPORT_SERVICE_RUNTIME,
          STATE_IMPORT_UI_RUNTIME,
          STATE_IMPORT_ORM,
        ],
        build: () => ({
          members: [
            {
              kind: "service",
              db: false,
              wire: false,
              allowServer: null,
              library: false,
              serviceOnly: null,
            },
            {
              kind: "ui",
              db: false,
              wire: false,
              allowServer: [DB_PACKAGE],
              library: false,
              serviceOnly: null,
            },
          ],
          database: { prefix: false, runtime: false, allowed: false, orm: true },
          hosts: [],
          rules: [],
          queries: [
            importQuery(p(0), { external: "orm-kit" }),
            importQuery(p(0), workspaceTarget(DB_PACKAGE, "/runtime")),
            importQuery(p(1), workspaceTarget(DB_PACKAGE, "/runtime"), "src/server/api.ts"),
            importQuery(p(1), workspaceTarget(DB_PACKAGE, "/runtime")),
            importQuery(p(1), { external: "orm-kit/sub" }, "src/server/api.ts"),
          ],
          waivers: [],
        }),
      },
    ],
  },
  model: (history: ImportHistory) => {
    const outcomes = Array.map(history.queries, (query) => expectedImport(history, query));
    return {
      base: Array.map(outcomes, (outcome) => outcome.base),
      waived: Array.map(outcomes, (outcome) => outcome.waived),
    };
  },
  driver: (history, observe) => {
    const compiled = attempt(() =>
      compilePolicy(
        configOf(history.members, history.database, history.hosts, history.rules),
        discoveredOf(history.members, history.database !== null),
      ),
    );
    const clone = compiled === "threw" ? "threw" : attempt(() => roundTrip(compiled));
    const records = importRecords(history);
    const evaluate = (
      target: CompiledPolicy | "threw",
      query: ImportQuery,
      waivers: ReadonlyArray<WaiverRecord> | null,
    ) => {
      const { specifier, targetPackage } = resolvedImport(query.target);
      const base = {
        fromPackage: query.from,
        fromFileRelative: query.file,
        specifier,
        isTest: query.isTest,
      };
      const input = targetPackage === undefined ? base : { ...base, targetPackage };
      return target === "threw"
        ? "threw"
        : attempt(() => evaluateImport(target, waivers === null ? input : { ...input, waivers }));
    };
    observe(
      "base",
      Array.map(history.queries, (query) => evaluate(compiled, query, null)),
    );
    observe(
      "clone",
      Array.map(history.queries, (query) => evaluate(clone, query, null)),
    );
    observe(
      "waived",
      Array.map(history.queries, (query) => evaluate(compiled, query, records)),
    );
  },
  check: (_history, observations, expected) =>
    differs(
      "base",
      "import verdicts",
      judged(observed(observations, "base")?.value, expected.base),
      Array.map(expected.base, owed),
    ) ??
    differs(
      "clone",
      "json round trip",
      judged(observed(observations, "clone")?.value, expected.base),
      Array.map(expected.base, owed),
    ) ??
    differs(
      "waived",
      "waiver strictness",
      judged(observed(observations, "waived")?.value, expected.waived),
      Array.map(expected.waived, owed),
    ) ??
    pass,
  reached: (history) => importStates(history),
  calibrations: [
    {
      name: "letting a db owner import another slice fails",
      law: "import verdicts",
      history: { constructed: "every import boundary in one workspace" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "base" ? { ...observation, value: [] } : observation,
        ),
    },
  ],
});

const COVERAGE_LAW = {
  statement: Array.join(
    [
      "Each workspace takes its exact package entry, else the single glob that matches it.",
      "- A lookup returns that declaration, with its zones, allowed paths, and feature source, or nothing.",
      "The coverage check reports each problem with its rule metadata and subjects:",
      "- undeclared-workspace: no entry or glob covers it.",
      "- ambiguous-glob: several globs match it.",
      "- stale-workspace: a package entry or the database package has no workspace.",
      "- unused-glob: a glob covers no workspace.",
      "- db-unique-owner: several workspaces own one database slice.",
      "- db-missing-export: the database package does not export a slice.",
      "- features-from: a feature source is the workspace itself, is undeclared, or has a source.",
      "A policy gives the same answers after a JSON round trip.",
    ],
    "\n",
  ),
  authority:
    "Starship v2 blueprint, section 1.1 (packages and globs, fail-closed coverage, unique db slices verified against exports), approved for SV1; Track E F0 brief (zones and allowedPaths on any workspace entry); starship#212 (one feature list per workspace, its own or that of the workspace featuresFrom names).",
  limits:
    "Up to six workspaces in a fixed set of directories, two stale entries, globs from a fixed pool, and one database package.",
} satisfies OracleLaw;

const COVERAGE_DIRS = [
  "apps/web",
  "apps/api",
  "packages/core",
  "packages/util",
  "tools/ci",
  "misc/x",
];

const COVERAGE_GLOBS = ["apps/*", "packages/**", "packages/core", "tools/*", "libs/*", "misc/**"];

const GLOB_DECLS: ReadonlyMap<string, WorkspaceDecl> = new Map([
  ["apps/*", { kind: "service" }],
  ["packages/**", { kind: "shared" }],
  ["packages/core", { kind: "platform" }],
  ["tools/*", { kind: "tooling" }],
  ["libs/*", { kind: "shared" }],
  ["misc/**", { kind: "tooling" }],
]);

const SLICES = ["orders", "billing"];

type ExportsMode = "absent" | "exact" | "wildcard" | "partial";

type CoverageMember = {
  readonly dir: string;
  readonly explicit: boolean;
  readonly kind: Kind;
  readonly db: string | null;
  readonly layout: boolean;
  readonly source: number | null;
};

type CoverageDatabase = {
  readonly state: "workspace" | "missing" | "undeclared";
  readonly exports: ExportsMode;
  readonly prefix: boolean;
};

type CoverageHistory = {
  readonly members: ReadonlyArray<CoverageMember>;
  readonly stale: number;
  readonly globs: ReadonlyArray<string>;
  readonly database: CoverageDatabase | null;
};

type CoverageWorkspace = {
  readonly name: string;
  readonly dir: string;
  readonly decl: WorkspaceDecl | null;
  readonly globs: ReadonlyArray<string>;
};

const coverageName = (index: number): string => `@acme/w${index}`;

const DB_DIRS: Readonly<Record<CoverageDatabase["state"], string>> = {
  workspace: "packages/db",
  missing: "",
  undeclared: "data/db",
};

const COVERAGE_LAYOUT = {
  zones: [
    { name: "handlers", paths: ["src/handlers"], denyZones: ["runtime"] },
    { name: "runtime", paths: ["src/runtime"] },
  ],
  allowedPaths: ["src/index.ts", "src/handlers/**", "src/runtime"],
} satisfies Pick<WorkspaceDecl, "zones" | "allowedPaths">;

const coverageDecl = (history: CoverageHistory, member: CoverageMember): WorkspaceDecl => {
  const decl: WorkspaceDecl =
    member.db !== null && history.database !== null && isolated(member.kind)
      ? { kind: member.kind, db: member.db }
      : { kind: member.kind };
  const placed = member.layout ? { ...decl, ...COVERAGE_LAYOUT } : decl;
  return member.source === null ? placed : { ...placed, featuresFrom: coverageName(member.source) };
};

const coverageExports = (database: CoverageDatabase): ReadonlyArray<string> | undefined => {
  const prefix = database.prefix ? "tables/" : "schema/";
  return database.exports === "absent"
    ? undefined
    : database.exports === "exact"
      ? [".", "./runtime", ...Array.map(SLICES, (slice) => `./${prefix}${slice}`)]
      : database.exports === "wildcard"
        ? [".", `./${prefix}*`]
        : [".", `./${prefix}orders`];
};

const coverageDiscovered = (
  history: CoverageHistory,
): ReadonlyArray<DiscoveredWorkspaceSummary> => {
  const members = Array.map(history.members, (member, index) => ({
    name: coverageName(index),
    dir: member.dir,
  }));
  const database = history.database;
  if (database === null || database.state === "missing") {
    return members;
  }
  const exports = coverageExports(database);
  const dir = DB_DIRS[database.state];
  return [
    ...members,
    exports === undefined ? { name: DB_PACKAGE, dir } : { name: DB_PACKAGE, dir, exports },
  ];
};

const coverageWorkspaces = (history: CoverageHistory): ReadonlyArray<CoverageWorkspace> =>
  Array.map(coverageDiscovered(history), (workspace, index) => {
    const member = history.members[index];
    const explicit: WorkspaceDecl | null =
      member === undefined
        ? history.database?.state === "workspace"
          ? { kind: "platform" }
          : null
        : member.explicit
          ? coverageDecl(history, member)
          : null;
    const globs = Array.filter(history.globs, (glob) => referenceGlob(glob, workspace.dir));
    const [only] = globs;
    return {
      name: workspace.name,
      dir: workspace.dir,
      decl:
        explicit ??
        (globs.length === 1 && only !== undefined ? (GLOB_DECLS.get(only) ?? null) : null),
      globs,
    };
  });

const coverageConfig = (history: CoverageHistory): StarshipConfig => {
  const explicit: Array<[string, WorkspaceDecl]> = Array.flatMap(
    history.members,
    (member, index): Array<[string, WorkspaceDecl]> =>
      member.explicit ? [[coverageName(index), coverageDecl(history, member)]] : [],
  );
  const stale: Array<[string, WorkspaceDecl]> = globalThis.Array.from(
    { length: history.stale },
    (_unused, index): [string, WorkspaceDecl] => [`@acme/gone${index}`, { kind: "shared" }],
  );
  const dbEntry: Array<[string, WorkspaceDecl]> =
    history.database?.state === "workspace" ? [[DB_PACKAGE, { kind: "platform" }]] : [];
  const globs = Record.fromEntries(
    Array.map(history.globs, (glob): [string, WorkspaceDecl] => [
      glob,
      GLOB_DECLS.get(glob) ?? { kind: "shared" },
    ]),
  );
  const packs: ReadonlyArray<Pack> =
    history.database === null
      ? [Starship.core()]
      : [
          Starship.core(),
          Starship.database(
            history.database.prefix
              ? { package: DB_PACKAGE, schemaPrefix: "tables/" }
              : { package: DB_PACKAGE },
          ),
        ];
  return Starship.define({
    workspaces: {
      packages: Record.fromEntries([...explicit, ...stale, ...dbEntry]),
      globs,
    },
    packs,
  });
};

const expectedCoverage = (history: CoverageHistory): ReadonlyArray<ExpectedFinding> => {
  const workspaces = coverageWorkspaces(history);
  const resolved = Array.filter(workspaces, (workspace) => workspace.decl !== null);
  const discoveredDirs = Array.map(workspaces, (workspace) => workspace.dir);
  const owners = new Map<string, string>();
  const duplicates: Array<ExpectedFinding> = [];
  for (const workspace of resolved) {
    const db = workspace.decl?.db;
    const owner = db === undefined ? undefined : owners.get(db);
    if (db !== undefined && owner === undefined) {
      owners.set(db, workspace.name);
    } else if (db !== undefined && owner !== undefined) {
      duplicates.push(
        coreFinding("starship/db-unique-owner", [workspace.name, `"${db}"`, owner], {
          file: `${workspace.dir}/package.json`,
        }),
      );
    }
  }
  const sources = Array.flatMap(resolved, (workspace): ReadonlyArray<ExpectedFinding> => {
    const source = workspace.decl?.featuresFrom;
    const target = Option.getOrUndefined(
      Array.findFirst(resolved, (candidate) => candidate.name === source),
    );
    const next = target?.decl?.featuresFrom;
    const mentions =
      source === undefined
        ? undefined
        : source === workspace.name
          ? [`${source} names itself`]
          : target === undefined
            ? [workspace.name, `${source}, which is not a declared workspace`]
            : next === undefined
              ? undefined
              : [workspace.name, `${source}, which has featuresFrom ${next}`];
    return mentions === undefined
      ? []
      : [
          coreFinding("starship/features-from", mentions, {
            file: `${workspace.dir}/package.json`,
          }),
        ];
  });
  const database = history.database;
  const dbWorkspace = Option.getOrUndefined(
    Array.findFirst(resolved, (workspace) => workspace.name === DB_PACKAGE),
  );
  const exports = database === null ? undefined : coverageExports(database);
  const prefix = database?.prefix === true ? "tables/" : "schema/";
  const databaseFindings: ReadonlyArray<ExpectedFinding> =
    database === null
      ? []
      : dbWorkspace === undefined
        ? [coreFinding("starship/stale-workspace", [DB_PACKAGE])]
        : exports === undefined
          ? []
          : Array.flatMap(resolved, (workspace) => {
              const db = workspace.decl?.db;
              const subpath = `./${prefix}${db ?? ""}`;
              return db === undefined || Array.some(exports, (key) => referenceGlob(key, subpath))
                ? []
                : [
                    coreFinding("starship/db-missing-export", [workspace.name, subpath], {
                      file: `${dbWorkspace.dir}/package.json`,
                    }),
                  ];
            });
  return [
    ...Array.flatMap(workspaces, (workspace) =>
      workspace.decl !== null
        ? []
        : workspace.globs.length === 0
          ? [
              coreFinding("starship/undeclared-workspace", [workspace.name, workspace.dir], {
                file: `${workspace.dir}/package.json`,
              }),
            ]
          : [
              coreFinding("starship/ambiguous-glob", [workspace.name, ...workspace.globs], {
                file: `${workspace.dir}/package.json`,
              }),
            ],
    ),
    ...globalThis.Array.from({ length: history.stale }, (_unused, index) =>
      coreFinding("starship/stale-workspace", [`@acme/gone${index}`]),
    ),
    ...Array.flatMap(history.globs, (glob) =>
      Array.some(discoveredDirs, (dir) => referenceGlob(glob, dir))
        ? []
        : [coreFinding("starship/unused-glob", [`"${glob}"`])],
    ),
    ...duplicates,
    ...sources,
    ...databaseFindings,
  ];
};

const ObservedFindings = Schema.Array(ObservedFinding);

type CoverageMatch = {
  readonly missing: ReadonlyArray<string>;
  readonly unexpected: ReadonlyArray<string>;
};

const matchCoverage = (
  value: unknown,
  expected: ReadonlyArray<ExpectedFinding>,
): CoverageMatch | "malformed" => {
  const decoded = Schema.decodeUnknownResult(ObservedFindings)(value);
  if (Result.isFailure(decoded)) {
    return "malformed";
  }
  const remaining = [...decoded.success];
  const missing: Array<string> = [];
  for (const want of expected) {
    const index = Option.getOrElse(
      Array.findFirstIndex(
        remaining,
        (seen) =>
          seen.rule === want.finding.rule &&
          seen.file === want.finding.file &&
          seen.edge === undefined &&
          differs("meta", "meta", seen.meta, want.finding.meta) === undefined &&
          !String.includes("undefined")(seen.detail) &&
          Array.every(want.mentions, (mention) => String.includes(mention)(seen.detail)),
      ),
      () => -1,
    );
    if (index === -1) {
      missing.push(`${want.finding.rule}: ${Array.join(want.mentions, " ")}`);
    } else {
      remaining.splice(index, 1);
    }
  }
  return { missing, unexpected: Array.map(remaining, (seen) => `${seen.rule}: ${seen.detail}`) };
};

const STATE_COVER_EXPLICIT = "packages-entry-wins-over-glob";
const STATE_COVER_GLOB = "single-glob-resolves-workspace";
const STATE_COVER_UNDECLARED = "undeclared-workspace";
const STATE_COVER_AMBIGUOUS = "ambiguous-globs";
const STATE_COVER_STALE = "stale-packages-entry";
const STATE_COVER_UNUSED = "unused-glob";
const STATE_COVER_DUPLICATE = "duplicate-db-owner";
const STATE_COVER_MISSING_EXPORT = "missing-db-export";
const STATE_COVER_WILDCARD = "wildcard-export-covers-slice";
const STATE_COVER_DB_MISSING = "database-package-not-a-workspace";
const STATE_COVER_LAYOUT = "packages-entry-keeps-zones-and-allowed-paths";
const STATE_COVER_SOURCE = "feature-source-is-declared";
const STATE_COVER_SOURCE_SELF = "feature-source-is-itself";
const STATE_COVER_SOURCE_UNDECLARED = "feature-source-is-undeclared";
const STATE_COVER_SOURCE_CHAIN = "feature-source-has-a-source";

const sourceState = (
  workspace: CoverageWorkspace,
  workspaces: ReadonlyArray<CoverageWorkspace>,
): string => {
  const source = workspace.decl?.featuresFrom;
  if (source === undefined) {
    return "";
  }
  const target = Option.getOrUndefined(
    Array.findFirst(workspaces, ({ name, decl }) => name === source && decl !== null),
  );
  return source === workspace.name
    ? STATE_COVER_SOURCE_SELF
    : target === undefined
      ? STATE_COVER_SOURCE_UNDECLARED
      : target.decl?.featuresFrom === undefined
        ? STATE_COVER_SOURCE
        : STATE_COVER_SOURCE_CHAIN;
};

const coverageStates = (history: CoverageHistory): ReadonlyArray<string> => {
  const workspaces = coverageWorkspaces(history);
  const rules: ReadonlySet<string> = new Set(
    Array.map(expectedCoverage(history), (finding) => finding.finding.rule),
  );
  const states = [
    Array.some(
      workspaces,
      (workspace, index) => history.members[index]?.explicit === true && workspace.globs.length > 0,
    )
      ? STATE_COVER_EXPLICIT
      : "",
    Array.some(
      workspaces,
      (workspace, index) =>
        history.members[index]?.explicit === false && workspace.globs.length === 1,
    )
      ? STATE_COVER_GLOB
      : "",
    rules.has("starship/undeclared-workspace") ? STATE_COVER_UNDECLARED : "",
    rules.has("starship/ambiguous-glob") ? STATE_COVER_AMBIGUOUS : "",
    history.stale > 0 ? STATE_COVER_STALE : "",
    rules.has("starship/unused-glob") ? STATE_COVER_UNUSED : "",
    rules.has("starship/db-unique-owner") ? STATE_COVER_DUPLICATE : "",
    rules.has("starship/db-missing-export") ? STATE_COVER_MISSING_EXPORT : "",
    history.database?.exports === "wildcard" &&
    history.database.state === "workspace" &&
    Array.some(workspaces, (workspace) => workspace.decl?.db !== undefined)
      ? STATE_COVER_WILDCARD
      : "",
    history.database !== null && history.database.state !== "workspace"
      ? STATE_COVER_DB_MISSING
      : "",
    Array.some(history.members, (member) => member.explicit && member.layout)
      ? STATE_COVER_LAYOUT
      : "",
    ...Array.map(workspaces, (workspace) => sourceState(workspace, workspaces)),
  ];
  return Array.filter(states, (state) => state !== "");
};

const coverageMember = (
  dir: string,
  explicit: boolean,
  kind: Kind,
  db: string | null,
  layout = false,
  source: number | null = null,
): CoverageMember => ({
  dir,
  explicit,
  kind,
  db,
  layout,
  source,
});

oracleProperty({
  id: "workspace-coverage",
  owns: [
    "src/core/policy.ts#evaluateWorkspaces",
    "src/core/policy.ts#compilePolicy",
    "src/core/policy.ts#workspaceOf",
  ],
  law: COVERAGE_LAW,
  histories: {
    arbitrary: fc.record({
      members: fc.uniqueArray(
        fc.record({
          dir: fc.constantFrom(...COVERAGE_DIRS),
          explicit: fc.boolean(),
          kind: fc.constantFrom(...KINDS),
          db: fc.option(fc.constantFrom(...SLICES), { nil: null }),
          layout: fc.boolean(),
          source: fc.option(fc.nat({ max: 6 }), { nil: null, freq: 2 }),
        }),
        { minLength: 1, maxLength: 6, selector: (member) => member.dir },
      ),
      stale: fc.nat({ max: 2 }),
      globs: fc.uniqueArray(fc.constantFrom(...COVERAGE_GLOBS), { maxLength: 4 }),
      database: fc.option(
        fc.record({
          state: fc.constantFrom("workspace", "missing", "undeclared"),
          exports: fc.constantFrom("absent", "exact", "wildcard", "partial"),
          prefix: fc.boolean(),
        }),
        { nil: null },
      ),
    }),
    runs: 150,
    fixedSeeds: [1],
    states: [
      STATE_COVER_EXPLICIT,
      STATE_COVER_GLOB,
      STATE_COVER_UNDECLARED,
      STATE_COVER_AMBIGUOUS,
      STATE_COVER_STALE,
      STATE_COVER_UNUSED,
      STATE_COVER_DUPLICATE,
      STATE_COVER_MISSING_EXPORT,
      STATE_COVER_WILDCARD,
      STATE_COVER_DB_MISSING,
      STATE_COVER_LAYOUT,
      STATE_COVER_SOURCE,
      STATE_COVER_SOURCE_SELF,
      STATE_COVER_SOURCE_UNDECLARED,
      STATE_COVER_SOURCE_CHAIN,
    ],
    constructed: [
      {
        name: "every coverage finding in one workspace",
        enters: [
          STATE_COVER_LAYOUT,
          STATE_COVER_EXPLICIT,
          STATE_COVER_GLOB,
          STATE_COVER_UNDECLARED,
          STATE_COVER_AMBIGUOUS,
          STATE_COVER_STALE,
          STATE_COVER_UNUSED,
          STATE_COVER_DUPLICATE,
          STATE_COVER_MISSING_EXPORT,
        ],
        build: () => ({
          members: [
            coverageMember("packages/core", false, "shared", null),
            coverageMember("packages/util", true, "domain", "orders"),
            coverageMember("apps/web", false, "service", null),
            coverageMember("misc/x", false, "shared", null),
            coverageMember("tools/ci", true, "vendor", "billing", true),
            coverageMember("apps/api", true, "domain", "orders"),
          ],
          stale: 2,
          globs: ["apps/*", "packages/**", "packages/core", "libs/*"],
          database: { state: "workspace", exports: "partial", prefix: true },
        }),
      },
      {
        name: "a wildcard export covers every slice",
        enters: [STATE_COVER_WILDCARD, STATE_COVER_GLOB],
        build: () => ({
          members: [
            coverageMember("packages/core", true, "domain", "orders"),
            coverageMember("tools/ci", false, "tooling", null),
          ],
          stale: 0,
          globs: ["tools/*"],
          database: { state: "workspace", exports: "wildcard", prefix: false },
        }),
      },
      {
        name: "feature sources that are declared, circular, chained, undeclared, and uncovered",
        enters: [
          STATE_COVER_SOURCE,
          STATE_COVER_SOURCE_SELF,
          STATE_COVER_SOURCE_UNDECLARED,
          STATE_COVER_SOURCE_CHAIN,
          STATE_COVER_UNDECLARED,
        ],
        build: () => ({
          members: [
            coverageMember("packages/core", true, "domain", null),
            coverageMember("packages/util", true, "shared", null, true, 0),
            coverageMember("apps/web", true, "tooling", null, false, 1),
            coverageMember("tools/ci", true, "tooling", null, false, 3),
            coverageMember("misc/x", true, "vendor", null, false, 5),
            coverageMember("apps/api", false, "shared", null),
          ],
          stale: 0,
          globs: [],
          database: null,
        }),
      },
      {
        name: "a database pack names a package that is not a workspace",
        enters: [STATE_COVER_DB_MISSING, STATE_COVER_UNDECLARED],
        build: () => ({
          members: [coverageMember("packages/core", true, "domain", "orders")],
          stale: 0,
          globs: [],
          database: { state: "undeclared", exports: "exact", prefix: false },
        }),
      },
    ],
  },
  model: (history: CoverageHistory) => ({
    findings: expectedCoverage(history),
    resolved: Array.map(coverageWorkspaces(history), (workspace) =>
      workspace.decl === null
        ? undefined
        : { ...workspace.decl, name: workspace.name, dir: workspace.dir },
    ),
  }),
  driver: (history, observe) => {
    const compiled = attempt(() =>
      compilePolicy(coverageConfig(history), coverageDiscovered(history)),
    );
    const clone = compiled === "threw" ? "threw" : attempt(() => roundTrip(compiled));
    observe(
      "findings",
      compiled === "threw" ? "threw" : attempt(() => evaluateWorkspaces(compiled)),
    );
    observe("clone", clone === "threw" ? "threw" : attempt(() => evaluateWorkspaces(clone)));
    observe(
      "resolved",
      Array.map(coverageDiscovered(history), (workspace) =>
        compiled === "threw" ? "threw" : attempt(() => workspaceOf(compiled, workspace.name)),
      ),
    );
    observe(
      "clone-resolved",
      Array.map(coverageDiscovered(history), (workspace) =>
        clone === "threw" ? "threw" : attempt(() => workspaceOf(clone, workspace.name)),
      ),
    );
  },
  check: (_history, observations, expected) => {
    const clean: CoverageMatch = { missing: [], unexpected: [] };
    return (
      differs(
        "findings",
        "coverage findings",
        matchCoverage(observed(observations, "findings")?.value, expected.findings),
        clean,
      ) ??
      differs(
        "clone",
        "json round trip",
        matchCoverage(observed(observations, "clone")?.value, expected.findings),
        clean,
      ) ??
      differs(
        "resolved",
        "resolution",
        observed(observations, "resolved")?.value,
        expected.resolved,
      ) ??
      differs(
        "clone-resolved",
        "json round trip",
        observed(observations, "clone-resolved")?.value,
        expected.resolved,
      ) ??
      pass
    );
  },
  reached: (history) => coverageStates(history),
  calibrations: [
    {
      name: "dropping the undeclared workspace finding fails",
      law: "coverage findings",
      history: { constructed: "every coverage finding in one workspace" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "findings" ? { ...observation, value: [] } : observation,
        ),
    },
  ],
});

const STRICT_LAW = {
  statement: Array.join(
    [
      "Without the oracle pack, no workspace has strict ownership.",
      "With the oracle pack:",
      "- Shared, domain, and vendor workspaces are always strict, whatever the strict rules say.",
      "- A domain with reads turned on excludes src/reads/**.",
      "- A shared package with schemas turned on excludes src/schemas/**.",
      "- A vendor with parsers turned on excludes src/parsers/**.",
      "- A vendor with drivers turned on excludes src/drivers/**.",
      "- Always-strict workspaces exclude nothing else.",
      "- Any other workspace is strict only when a strict rule selects it.",
      "- A rule selects a workspace by its name or by its kind.",
      "- A selected workspace takes the exclude globs of every selecting rule, in rule order, each once.",
      "- It excludes nothing when no selecting rule declares a glob.",
    ],
    "\n",
  ),
  authority:
    "Wave 1 PR 1 brief: declarative strict ownership on Starship.oracle, with kind and package selectors and package-relative exclude globs, resolved per workspace for starship oracle; Starship M3 blueprint, section 5 (kind-derived strict ownership: shared, domain, and vendor packages are always strict, and other kinds opt in through strict rules); starship#225 (src/parsers/** of a vendor with parsers turned on is checked by contract tests); starship#228 (src/drivers/** of a vendor with drivers turned on is checked by lint and contract tests); starship#231 (src/reads/** of a domain with reads turned on is checked by lint and contract tests); starship#232 (src/schemas/** of a shared package with schemas turned on is checked by lint and contract tests).",
  limits:
    "Up to four rules over three package names and every kind, exclude globs from a pool of four, and queries whose name comes from those three or one no rule names. A query of any kind may turn reads, schemas, parsers, and drivers on or off, or leave them out.",
} satisfies OracleLaw;

const STRICT_NAMES = ["@acme/p0", "@acme/p1", "@acme/p2"];

const STRICT_UNNAMED = "@acme/unnamed";

const STRICT_GLOBS = ["src/repo/**", "src/http", "src/legacy.ts", "lib/*.ts"];

type ListPlan<A> = {
  readonly first: A;
  readonly rest: ReadonlyArray<A>;
};

type StrictRulePlan = {
  readonly kind: ListPlan<Kind> | null;
  readonly packages: ListPlan<string> | null;
  readonly exclude: ListPlan<string> | null;
};

type StrictQuery = {
  readonly name: string;
  readonly kind: Kind;
  readonly domain?: { readonly reads?: boolean };
  readonly shared?: { readonly schemas?: boolean };
  readonly vendor?: { readonly parsers?: boolean; readonly drivers?: boolean };
};

type StrictHistory = {
  readonly pack: "absent" | "bare" | "rules";
  readonly rules: ReadonlyArray<StrictRulePlan>;
  readonly queries: ReadonlyArray<StrictQuery>;
};

const listPlan = <A>(item: fc.Arbitrary<A>): fc.Arbitrary<ListPlan<A> | null> =>
  fc.option(fc.record({ first: item, rest: fc.array(item, { maxLength: 2 }) }), { nil: null });

const strictRuleArbitrary: fc.Arbitrary<StrictRulePlan> = fc
  .record({
    kind: listPlan(fc.constantFrom(...KINDS)),
    packages: listPlan(fc.constantFrom(...STRICT_NAMES)),
    exclude: listPlan(fc.constantFrom(...STRICT_GLOBS)),
  })
  .filter((rule) => rule.kind !== null || rule.packages !== null);

const listOf = <A>(plan: ListPlan<A> | null): ReadonlyArray<A> =>
  plan === null ? [] : [plan.first, ...plan.rest];

const strictRuleOf = ({ kind, packages, exclude }: StrictRulePlan): OracleStrictRule => {
  const selector: OracleStrictRule =
    kind === null
      ? packages === null
        ? {}
        : { packages: [packages.first, ...packages.rest] }
      : packages === null
        ? { kind: [kind.first, ...kind.rest] }
        : { kind: [kind.first, ...kind.rest], packages: [packages.first, ...packages.rest] };
  return exclude === null ? selector : { ...selector, exclude: [exclude.first, ...exclude.rest] };
};

const strictConfig = (history: StrictHistory): StarshipConfig => ({
  workspaces: { packages: {} },
  packs: [
    Starship.core(),
    Starship.effect(),
    ...(history.pack === "absent"
      ? []
      : [
          history.pack === "bare"
            ? Starship.oracle({ testHarnesses: ["@acme/testing"] })
            : Starship.oracle({ strict: Array.map(history.rules, strictRuleOf) }),
        ]),
  ],
});

type Selection = "kind" | "package" | "both";

type SelectingRule = {
  readonly rule: StrictRulePlan;
  readonly by: Selection;
};

const selectionOf = (rule: StrictRulePlan, query: StrictQuery): Selection | undefined => {
  const byPackage = Array.some(listOf(rule.packages), (name) => name === query.name);
  const byKind = Array.some(listOf(rule.kind), (kind) => kind === query.kind);
  return byPackage && byKind ? "both" : byPackage ? "package" : byKind ? "kind" : undefined;
};

const selectingRules = (
  history: StrictHistory,
  query: StrictQuery,
): ReadonlyArray<SelectingRule> =>
  history.pack !== "rules"
    ? []
    : Array.flatMap(history.rules, (rule): ReadonlyArray<SelectingRule> => {
        const by = selectionOf(rule, query);
        return by === undefined ? [] : [{ rule, by }];
      });

const ALWAYS_STRICT: ReadonlySet<Kind> = new Set(["shared", "domain", "vendor"]);

const OPT_IN_DIRS = {
  reads: { kind: "domain", glob: "src/reads/**" },
  schemas: { kind: "shared", glob: "src/schemas/**" },
  parsers: { kind: "vendor", glob: "src/parsers/**" },
  drivers: { kind: "vendor", glob: "src/drivers/**" },
} as const;

type OptInDir = keyof typeof OPT_IN_DIRS;

const OPT_IN_ORDER: ReadonlyArray<OptInDir> = ["reads", "schemas", "parsers", "drivers"];

type OptInFlags = { readonly [dir in OptInDir]?: boolean };

const flagsOf = (query: StrictQuery, dir: OptInDir): OptInFlags | undefined =>
  query[OPT_IN_DIRS[dir].kind];

const turnsOn = (query: StrictQuery, dir: OptInDir): boolean =>
  query.kind === OPT_IN_DIRS[dir].kind && flagsOf(query, dir)?.[dir] === true;

const optInExcludes = (query: StrictQuery): ReadonlyArray<string> =>
  Array.flatMap(OPT_IN_ORDER, (dir) => (turnsOn(query, dir) ? [OPT_IN_DIRS[dir].glob] : []));

const expectedStrictness = (
  history: StrictHistory,
  query: StrictQuery,
): { readonly exclude: ReadonlyArray<string> } | undefined => {
  if (history.pack !== "absent" && ALWAYS_STRICT.has(query.kind)) {
    return { exclude: optInExcludes(query) };
  }
  const selecting = selectingRules(history, query);
  if (selecting.length === 0) {
    return undefined;
  }
  const exclude: Array<string> = [];
  for (const { rule } of selecting) {
    for (const glob of listOf(rule.exclude)) {
      if (!exclude.includes(glob)) {
        exclude.push(glob);
      }
    }
  }
  return { exclude };
};

const STATE_STRICT_NO_PACK = "no-oracle-pack";
const STATE_STRICT_NO_RULES = "oracle-pack-without-strict-rules";
const STATE_STRICT_UNSELECTED = "no-rule-selects-the-workspace";
const STATE_STRICT_BY_KIND = "selected-by-kind-only";
const STATE_STRICT_BY_PACKAGE = "selected-by-package-only";
const STATE_STRICT_MERGED = "several-rules-share-an-exclude-glob";
const STATE_STRICT_NO_EXCLUDE = "selected-without-exclude";
const STATE_STRICT_BY_KIND_ALWAYS = "shared-domain-or-vendor-always-strict";
const STATE_STRICT_RULES_IGNORED = "rule-exclude-ignored-for-an-always-strict-kind";

const STATE_STRICT_READS = "domain-with-reads-excludes-them";
const STATE_STRICT_NO_READS = "domain-with-reads-off-or-unset";
const STATE_STRICT_READS_ELSEWHERE = "reads-ignored-outside-domain";
const STATE_STRICT_SCHEMAS = "shared-with-schemas-excludes-them";
const STATE_STRICT_NO_SCHEMAS = "shared-with-schemas-off-or-unset";
const STATE_STRICT_SCHEMAS_ELSEWHERE = "schemas-ignored-outside-shared";
const STATE_STRICT_PARSERS = "vendor-with-parsers-excludes-them";
const STATE_STRICT_NO_PARSERS = "vendor-with-parsers-off-or-unset";
const STATE_STRICT_PARSERS_ELSEWHERE = "parsers-ignored-outside-vendor";
const STATE_STRICT_DRIVERS = "vendor-with-drivers-excludes-them";
const STATE_STRICT_NO_DRIVERS = "vendor-with-drivers-off-or-unset";
const STATE_STRICT_DRIVERS_ELSEWHERE = "drivers-ignored-outside-vendor";
const STATE_STRICT_PARSERS_AND_DRIVERS = "vendor-with-parsers-and-drivers-excludes-both";

const OPT_IN_STATES = {
  reads: {
    on: STATE_STRICT_READS,
    off: STATE_STRICT_NO_READS,
    elsewhere: STATE_STRICT_READS_ELSEWHERE,
  },
  schemas: {
    on: STATE_STRICT_SCHEMAS,
    off: STATE_STRICT_NO_SCHEMAS,
    elsewhere: STATE_STRICT_SCHEMAS_ELSEWHERE,
  },
  parsers: {
    on: STATE_STRICT_PARSERS,
    off: STATE_STRICT_NO_PARSERS,
    elsewhere: STATE_STRICT_PARSERS_ELSEWHERE,
  },
  drivers: {
    on: STATE_STRICT_DRIVERS,
    off: STATE_STRICT_NO_DRIVERS,
    elsewhere: STATE_STRICT_DRIVERS_ELSEWHERE,
  },
} as const;

const optInState = (query: StrictQuery, dir: OptInDir): ReadonlyArray<string> => {
  const { on, off, elsewhere } = OPT_IN_STATES[dir];
  const flags = flagsOf(query, dir);
  if (turnsOn(query, dir)) {
    return [on];
  }
  if (flags === undefined) {
    return [];
  }
  if (query.kind === OPT_IN_DIRS[dir].kind) {
    return [off];
  }
  return flags[dir] === true ? [elsewhere] : [];
};

const strictStates = (history: StrictHistory): ReadonlyArray<string> =>
  Array.flatMap(history.queries, (query) => {
    if (history.pack === "absent") {
      return [STATE_STRICT_NO_PACK];
    }
    if (ALWAYS_STRICT.has(query.kind)) {
      return [
        STATE_STRICT_BY_KIND_ALWAYS,
        ...Array.flatMap(OPT_IN_ORDER, (dir) => optInState(query, dir)),
        ...(turnsOn(query, "parsers") && turnsOn(query, "drivers")
          ? [STATE_STRICT_PARSERS_AND_DRIVERS]
          : []),
        ...(Array.some(selectingRules(history, query), ({ rule }) => rule.exclude !== null)
          ? [STATE_STRICT_RULES_IGNORED]
          : []),
      ];
    }
    if (history.pack === "bare") {
      return [STATE_STRICT_NO_RULES];
    }
    const selecting = selectingRules(history, query);
    if (selecting.length === 0) {
      return [STATE_STRICT_UNSELECTED];
    }
    const globs = Array.flatMap(selecting, ({ rule }) => listOf(rule.exclude));
    return [
      ...(Array.every(selecting, ({ by }) => by === "kind") ? [STATE_STRICT_BY_KIND] : []),
      ...(Array.every(selecting, ({ by }) => by === "package") ? [STATE_STRICT_BY_PACKAGE] : []),
      ...(new Set(globs).size < globs.length ? [STATE_STRICT_MERGED] : []),
      ...(globs.length === 0 ? [STATE_STRICT_NO_EXCLUDE] : []),
    ];
  });

const STRICT_EVERY_SELECTION: StrictHistory = {
  pack: "rules",
  rules: [
    {
      kind: { first: "platform", rest: [] },
      packages: null,
      exclude: { first: "src/repo/**", rest: ["src/http"] },
    },
    {
      kind: null,
      packages: { first: "@acme/p0", rest: [] },
      exclude: { first: "src/http", rest: ["src/legacy.ts"] },
    },
    { kind: null, packages: { first: "@acme/p1", rest: [] }, exclude: null },
    {
      kind: { first: "domain", rest: [] },
      packages: null,
      exclude: { first: "lib/*.ts", rest: [] },
    },
  ],
  queries: [
    { name: "@acme/p2", kind: "platform" },
    { name: "@acme/p0", kind: "platform" },
    { name: "@acme/p0", kind: "tooling" },
    { name: "@acme/p1", kind: "tooling" },
    { name: STRICT_UNNAMED, kind: "service" },
    { name: "@acme/p0", kind: "domain" },
    { name: "@acme/p2", kind: "shared" },
    { name: STRICT_UNNAMED, kind: "vendor" },
    { name: "@acme/p2", kind: "vendor", vendor: { parsers: true } },
    { name: "@acme/p2", kind: "vendor", vendor: { parsers: false } },
    { name: "@acme/p2", kind: "vendor", vendor: {} },
    { name: "@acme/p2", kind: "domain", vendor: { parsers: true } },
    { name: "@acme/p2", kind: "platform", vendor: { parsers: true } },
    { name: "@acme/p2", kind: "vendor", vendor: { drivers: true } },
    { name: "@acme/p2", kind: "vendor", vendor: { parsers: true, drivers: true } },
    { name: "@acme/p2", kind: "vendor", vendor: { parsers: true, drivers: false } },
    { name: "@acme/p2", kind: "domain", vendor: { drivers: true } },
    { name: "@acme/p2", kind: "platform", vendor: { drivers: true } },
    { name: "@acme/p2", kind: "domain", domain: { reads: true } },
    { name: "@acme/p2", kind: "domain", domain: { reads: false } },
    { name: "@acme/p2", kind: "domain", domain: {} },
    { name: "@acme/p2", kind: "shared", domain: { reads: true } },
    { name: "@acme/p2", kind: "shared", shared: { schemas: true } },
    { name: "@acme/p2", kind: "shared", shared: { schemas: false } },
    { name: "@acme/p2", kind: "shared", shared: {} },
    { name: "@acme/p2", kind: "domain", shared: { schemas: true } },
  ],
};

oracleProperty({
  id: "strict-ownership",
  owns: [
    "src/core/strict-ownership.ts#strictOwnershipOf",
    "src/core/strict-ownership.ts#hasDomainReads",
    "src/core/strict-ownership.ts#hasSharedSchemas",
    "src/core/strict-ownership.ts#hasVendorParsers",
    "src/core/strict-ownership.ts#hasVendorDrivers",
  ],
  law: STRICT_LAW,
  histories: {
    arbitrary: fc.record({
      pack: fc.constantFrom("absent", "bare", "rules"),
      rules: fc.array(strictRuleArbitrary, { maxLength: 4 }),
      queries: fc.array(
        fc.record(
          {
            name: fc.constantFrom(...STRICT_NAMES, STRICT_UNNAMED),
            kind: fc.constantFrom(...KINDS),
            domain: fc.record({ reads: fc.boolean() }, { requiredKeys: [] }),
            shared: fc.record({ schemas: fc.boolean() }, { requiredKeys: [] }),
            vendor: fc.record(
              { parsers: fc.boolean(), drivers: fc.boolean() },
              { requiredKeys: [] },
            ),
          },
          { requiredKeys: ["name", "kind"] },
        ),
        { minLength: 1, maxLength: 26 },
      ),
    }),
    runs: 150,
    fixedSeeds: [1],
    states: [
      STATE_STRICT_NO_PACK,
      STATE_STRICT_NO_RULES,
      STATE_STRICT_UNSELECTED,
      STATE_STRICT_BY_KIND,
      STATE_STRICT_BY_PACKAGE,
      STATE_STRICT_MERGED,
      STATE_STRICT_NO_EXCLUDE,
      STATE_STRICT_BY_KIND_ALWAYS,
      STATE_STRICT_RULES_IGNORED,
      STATE_STRICT_READS,
      STATE_STRICT_NO_READS,
      STATE_STRICT_READS_ELSEWHERE,
      STATE_STRICT_SCHEMAS,
      STATE_STRICT_NO_SCHEMAS,
      STATE_STRICT_SCHEMAS_ELSEWHERE,
      STATE_STRICT_PARSERS,
      STATE_STRICT_NO_PARSERS,
      STATE_STRICT_PARSERS_ELSEWHERE,
      STATE_STRICT_DRIVERS,
      STATE_STRICT_NO_DRIVERS,
      STATE_STRICT_DRIVERS_ELSEWHERE,
      STATE_STRICT_PARSERS_AND_DRIVERS,
    ],
    constructed: [
      {
        name: "every strict selection in one config",
        enters: [
          STATE_STRICT_UNSELECTED,
          STATE_STRICT_BY_KIND,
          STATE_STRICT_BY_PACKAGE,
          STATE_STRICT_MERGED,
          STATE_STRICT_NO_EXCLUDE,
          STATE_STRICT_BY_KIND_ALWAYS,
          STATE_STRICT_RULES_IGNORED,
          STATE_STRICT_READS,
          STATE_STRICT_NO_READS,
          STATE_STRICT_READS_ELSEWHERE,
          STATE_STRICT_SCHEMAS,
          STATE_STRICT_NO_SCHEMAS,
          STATE_STRICT_SCHEMAS_ELSEWHERE,
          STATE_STRICT_PARSERS,
          STATE_STRICT_NO_PARSERS,
          STATE_STRICT_PARSERS_ELSEWHERE,
          STATE_STRICT_DRIVERS,
          STATE_STRICT_NO_DRIVERS,
          STATE_STRICT_DRIVERS_ELSEWHERE,
          STATE_STRICT_PARSERS_AND_DRIVERS,
        ],
        build: (): StrictHistory => STRICT_EVERY_SELECTION,
      },
      {
        name: "a config without the oracle pack makes no workspace strict",
        enters: [STATE_STRICT_NO_PACK],
        build: (): StrictHistory => ({ ...STRICT_EVERY_SELECTION, pack: "absent" }),
      },
      {
        name: "an oracle pack without strict rules makes only shared, domain, and vendor strict",
        enters: [STATE_STRICT_NO_RULES, STATE_STRICT_BY_KIND_ALWAYS],
        build: (): StrictHistory => ({ ...STRICT_EVERY_SELECTION, pack: "bare" }),
      },
    ],
  },
  model: (history: StrictHistory) =>
    Array.map(history.queries, (query) => expectedStrictness(history, query)),
  driver: (history, observe) => {
    const config = strictConfig(history);
    observe(
      "strict",
      Array.map(history.queries, (query) => attempt(() => strictOwnershipOf(config, query))),
    );
  },
  check: (_history, observations, expected) =>
    differs("strict", "strict ownership", observed(observations, "strict")?.value, expected) ??
    pass,
  reached: (history) => strictStates(history),
  calibrations: [
    {
      name: "leaving shared, domain, and vendor workspaces unowned without a rule fails",
      law: "strict ownership",
      history: {
        constructed:
          "an oracle pack without strict rules makes only shared, domain, and vendor strict",
      },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "strict" && Array.isArray(observation.value)
            ? { ...observation, value: Array.map(observation.value, () => undefined) }
            : observation,
        ),
    },
    {
      name: "dropping every exclude glob fails",
      law: "strict ownership",
      history: { constructed: "every strict selection in one config" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "strict" && Array.isArray(observation.value)
            ? {
                ...observation,
                value: Array.map(observation.value, (value: unknown) =>
                  value === undefined ? value : { exclude: [] },
                ),
              }
            : observation,
        ),
    },
  ],
});
