import { differs, fc, oracleProperty, pass, violation } from "@stacbuild/starship/oracle";
import type { Observation, OracleLaw, Verdict } from "@stacbuild/starship/oracle";
import { Array, Option, Result, Schema, String } from "effect";
import type { Order } from "effect";
import { findCycles, MAX_REPORTED_CYCLES } from "./cycles.ts";
import { resolveDependency } from "./resolve.ts";
import type { DependencyTarget } from "./resolve.ts";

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

const byName = (a: string, b: string): number => String.localeCompare(b)(a);

const localeOrder: Order.Order<string> = (a, b) => String.localeCompare(b)(a);

const CYCLES_LAW = {
  statement: Array.join(
    [
      "The search lists the elementary cycles over all keys and edge targets of a graph.",
      "- Repeated edges count once.",
      "- Each cycle starts at its alphabetically first vertex and repeats no vertex inside.",
      "- No two cycles are rotations of each other.",
      "- Cycles come in alphabetical depth-first order, up to the limit, which defaults to 100.",
      "- The result reports truncation exactly when more cycles exist than the limit.",
      "- An acyclic graph gives no cycles and no truncation.",
      "- Blocking, single-vertex skips, and early stops never cost more work than the baseline search.",
    ],
    "\n",
  ),
  authority:
    "Starship v2 blueprint, section 1.4 (SV3 self-oracles): @stacbuild/starship/dag's findCycles is Johnson's elementary-cycle search, sound, complete up to the limit, and acyclic graphs yield no cycles; `starship dag` prints its order, so the order is part of the contract.",
  limits:
    "Vertices are the six lowercase names a to f, whose localeCompare order is alphabetical, and explicit limits are whole numbers from 0 to 6 or 1000; the model enumerates cycles by naive backtracking, which is exact only on graphs this small. The work bound compares site evaluations against the unmodified search on these small graphs only, so it does not establish an asymptotic bound.",
} satisfies OracleLaw;

const VERTICES = ["a", "b", "c", "d", "e", "f"];

const MAX_TARGETS = 10;

type GraphEntry = {
  readonly from: string;
  readonly to: ReadonlyArray<string>;
};

type CycleHistory = {
  readonly entries: ReadonlyArray<GraphEntry>;
  readonly limit: number | null;
};

type CycleExpectation = {
  readonly all: ReadonlyArray<ReadonlyArray<string>>;
  readonly cycles: ReadonlyArray<ReadonlyArray<string>>;
  readonly truncated: boolean;
};

const DEFAULT_LIMIT = 100;

const successorTable = (history: CycleHistory): ReadonlyMap<string, ReadonlyArray<string>> => {
  const table = new Map<string, Set<string>>();
  for (const entry of history.entries) {
    table.set(entry.from, new Set([...(table.get(entry.from) ?? []), ...entry.to]));
  }
  return new Map(Array.map([...table], ([from, to]) => [from, Array.sort([...to], localeOrder)]));
};

const elementaryCycles = (history: CycleHistory): ReadonlyArray<ReadonlyArray<string>> => {
  const successors = successorTable(history);
  const vertices = Array.sort(
    [...new Set(Array.flatMap(history.entries, (entry) => [entry.from, ...entry.to]))],
    localeOrder,
  );
  const found: Array<ReadonlyArray<string>> = [];
  for (const start of vertices) {
    const extend = (path: ReadonlyArray<string>): void => {
      const last = path.at(-1) ?? start;
      for (const next of successors.get(last) ?? []) {
        if (next === start) {
          found.push([...path, start]);
        } else if (byName(next, start) > 0 && !path.includes(next)) {
          extend([...path, next]);
        }
      }
    };
    extend([start]);
  }
  return found;
};

const graphOf = (history: CycleHistory): ReadonlyMap<string, ReadonlyArray<string>> =>
  new Map(Array.map(history.entries, (entry) => [entry.from, entry.to]));

const merged = (
  base: ReadonlyArray<GraphEntry>,
  extra: ReadonlyArray<GraphEntry>,
): ReadonlyArray<GraphEntry> => {
  const table = new Map(Array.map(base, (entry) => [entry.from, [...entry.to]]));
  for (const entry of extra) {
    table.set(entry.from, [...entry.to, ...(table.get(entry.from) ?? [])].slice(0, MAX_TARGETS));
  }
  return Array.map([...table], ([from, to]) => ({ from, to }));
};

const complete = (vertices: ReadonlyArray<string>): ReadonlyArray<GraphEntry> =>
  Array.map(vertices, (from) => ({
    from,
    to: Array.reverse(Array.filter(vertices, (to) => to !== from)),
  }));

const ObservedSearch = Schema.Struct({
  cycles: Schema.String.pipe(Schema.Array, Schema.Array),
  truncated: Schema.Boolean,
});

const cycleProblem = (
  history: CycleHistory,
  cycle: ReadonlyArray<string>,
  seen: ReadonlySet<string>,
): string | undefined => {
  const successors = successorTable(history);
  const ring = cycle.slice(0, -1);
  const least = Array.sort(ring, localeOrder)[0];
  if (cycle.length < 2 || cycle[0] !== cycle.at(-1)) {
    return `${Array.join(cycle, " -> ")} does not return to its first vertex`;
  }
  if (new Set(ring).size !== ring.length) {
    return `${Array.join(cycle, " -> ")} repeats an interior vertex`;
  }
  if (cycle[0] !== least) {
    return `${Array.join(cycle, " -> ")} does not start at its least vertex`;
  }
  if (
    Array.some(
      ring,
      (from, index) => !(successors.get(from) ?? []).includes(cycle[index + 1] ?? ""),
    )
  ) {
    return `${Array.join(cycle, " -> ")} follows an edge the graph does not have`;
  }
  return seen.has(Array.join(cycle, "\0"))
    ? `${Array.join(cycle, " -> ")} is listed twice`
    : undefined;
};

const soundness = (history: CycleHistory, value: unknown): Verdict | undefined => {
  const decoded = Schema.decodeUnknownResult(ObservedSearch)(value);
  if (Result.isFailure(decoded)) {
    return undefined;
  }
  const seen = new Set<string>();
  for (const cycle of decoded.success.cycles) {
    const problem = cycleProblem(history, cycle, seen);
    if (problem !== undefined) {
      return violation("search", problem, "soundness");
    }
    seen.add(Array.join(cycle, "\0"));
  }
  return undefined;
};

const STATE_ACYCLIC = "acyclic-graph";
const STATE_SELF_LOOP = "self-loop-cycle";
const STATE_SEVERAL_STARTS = "cycles-from-several-starts";
const STATE_UNSORTED = "unsorted-successors-on-cycles";
const STATE_DUPLICATE_EDGE = "duplicate-edge-on-cycle";
const STATE_EXACT_LIMIT = "cycle-count-equals-limit";
const STATE_TRUNCATED = "more-cycles-than-limit";
const STATE_ZERO_LIMIT = "zero-limit-with-cycles";
const STATE_DEFAULT_LIMIT = "default-limit-exceeded";

const cycleHistory = (entries: ReadonlyArray<GraphEntry>, limit: number | null): CycleHistory => ({
  entries,
  limit,
});

const isSorted = (names: ReadonlyArray<string>): boolean =>
  Array.every(names, (name, index) => index === 0 || byName(names[index - 1] ?? "", name) < 0);

const onCycle = (cycles: ReadonlyArray<ReadonlyArray<string>>, from: string, to: string): boolean =>
  Array.some(cycles, (cycle) =>
    Array.some(cycle, (vertex, index) => vertex === from && cycle[index + 1] === to),
  );

type SearchShape = typeof ObservedSearch.Type;

const searchField = (value: unknown): SearchShape | undefined =>
  Result.getOrUndefined(Schema.decodeUnknownResult(ObservedSearch)(value));

const rotateFirst = (search: SearchShape): SearchShape => {
  const [first, ...rest] = search.cycles;
  const ring = first?.slice(1) ?? [];
  return { ...search, cycles: [[...ring, ring[0] ?? ""], ...rest] };
};

const withSearch =
  (change: (search: SearchShape) => SearchShape) =>
  (observations: ReadonlyArray<Observation>): ReadonlyArray<Observation> =>
    Array.map(observations, (observation) => {
      const search =
        observation.checkpoint === "search" ? searchField(observation.value) : undefined;
      return search === undefined ? observation : { ...observation, value: change(search) };
    });

oracleProperty({
  id: "elementary-cycles",
  owns: ["src/dag/cycles.ts"],
  law: CYCLES_LAW,
  histories: {
    arbitrary: fc.record({
      entries: fc.uniqueArray(
        fc.record({
          from: fc.constantFrom(...VERTICES),
          to: fc.array(fc.constantFrom(...VERTICES), { maxLength: MAX_TARGETS }),
        }),
        { selector: (entry) => entry.from, maxLength: 6 },
      ),
      limit: fc.oneof(fc.constant(null), fc.nat({ max: 6 }), fc.constant(1000)),
    }),
    runs: 200,
    fixedSeeds: [1],
    states: [
      STATE_ACYCLIC,
      STATE_SELF_LOOP,
      STATE_SEVERAL_STARTS,
      STATE_UNSORTED,
      STATE_DUPLICATE_EDGE,
      STATE_EXACT_LIMIT,
      STATE_TRUNCATED,
      STATE_ZERO_LIMIT,
      STATE_DEFAULT_LIMIT,
    ],
    constructed: [
      {
        name: "forward edges only make an acyclic graph",
        enters: [STATE_ACYCLIC],
        build: (generated) =>
          cycleHistory(
            merged(
              Array.map(generated.entries, (entry) => ({
                from: entry.from,
                to: Array.filter(entry.to, (to) => byName(entry.from, to) < 0),
              })),
              [{ from: "a", to: ["b"] }],
            ),
            generated.limit,
          ),
      },
      {
        name: "a self loop beside a two-vertex cycle",
        enters: [STATE_SELF_LOOP, STATE_SEVERAL_STARTS],
        build: () =>
          cycleHistory(
            [
              { from: "b", to: ["b", "a"] },
              { from: "a", to: ["b"] },
            ],
            null,
          ),
      },
      {
        name: "successors listed out of order on overlapping cycles",
        enters: [STATE_UNSORTED, STATE_SEVERAL_STARTS],
        build: () =>
          cycleHistory(
            [
              { from: "c", to: ["b", "a"] },
              { from: "a", to: ["c"] },
              { from: "b", to: ["c"] },
            ],
            1000,
          ),
      },
      {
        name: "a repeated edge on a cycle",
        enters: [STATE_DUPLICATE_EDGE],
        build: () =>
          cycleHistory(
            [
              { from: "a", to: ["b", "b"] },
              { from: "b", to: ["a"] },
            ],
            null,
          ),
      },
      {
        name: "exactly as many cycles as the limit",
        enters: [STATE_EXACT_LIMIT, STATE_SEVERAL_STARTS],
        build: () =>
          cycleHistory(
            [
              { from: "d", to: ["c"] },
              { from: "c", to: ["d"] },
              { from: "a", to: ["b"] },
              { from: "b", to: ["a"] },
            ],
            2,
          ),
      },
      {
        name: "a complete graph on four vertices over a small limit",
        enters: [STATE_TRUNCATED],
        build: (generated) =>
          cycleHistory(
            merged(generated.entries, complete(["a", "b", "c", "d"])),
            1 + ((generated.limit ?? 0) % 5),
          ),
      },
      {
        name: "a cycle with a zero limit",
        enters: [STATE_ZERO_LIMIT],
        build: (generated) =>
          cycleHistory(
            merged(generated.entries, [
              { from: "e", to: ["f"] },
              { from: "f", to: ["e"] },
            ]),
            0,
          ),
      },
      {
        name: "a complete graph on six vertices with the default limit",
        enters: [STATE_DEFAULT_LIMIT],
        build: (generated) => cycleHistory(merged(generated.entries, complete(VERTICES)), null),
      },
    ],
    fixed: [
      {
        name: "two entries into a region that leads back only through the path",
        history: cycleHistory(
          [
            { from: "a", to: ["b"] },
            { from: "b", to: ["a", "c", "d"] },
            { from: "c", to: ["e", "f"] },
            { from: "d", to: ["e", "f"] },
            { from: "e", to: ["b", "f"] },
            { from: "f", to: ["b", "e"] },
          ],
          null,
        ),
      },
    ],
  },
  work: { ratio: 1 },
  model: (history: CycleHistory): CycleExpectation => {
    const all = elementaryCycles(history);
    const limit = history.limit ?? DEFAULT_LIMIT;
    return { all, cycles: all.slice(0, limit), truncated: all.length > limit };
  },
  driver: (history, observe) => {
    const graph = graphOf(history);
    observe(
      "search",
      attempt(() => {
        const result =
          history.limit === null ? findCycles(graph) : findCycles(graph, history.limit);
        return typeof result === "function" ? "function" : result;
      }),
    );
    observe("default-limit", MAX_REPORTED_CYCLES);
  },
  check: (history, observations, expected) => {
    const search = observed(observations, "search")?.value;
    const decoded = searchField(search);
    return (
      soundness(history, search) ??
      differs(
        "search",
        "enumeration",
        decoded?.cycles ?? search,
        expected.cycles,
        "the listed cycles differ from the depth-first order's first `limit` elementary cycles",
      ) ??
      differs("search", "truncation", decoded?.truncated, expected.truncated) ??
      differs(
        "default-limit",
        "default limit",
        observed(observations, "default-limit")?.value,
        DEFAULT_LIMIT,
      ) ??
      pass
    );
  },
  reached: (history, _observations, expected) => {
    const hit: Array<string> = [];
    const starts = new Set(Array.map(expected.cycles, (cycle) => cycle[0]));
    const edges = Array.some(history.entries, (entry) => entry.to.length > 0);
    if (expected.all.length === 0 && edges) {
      hit.push(STATE_ACYCLIC);
    }
    if (Array.some(expected.cycles, (cycle) => cycle.length === 2)) {
      hit.push(STATE_SELF_LOOP);
    }
    if (starts.size > 1) {
      hit.push(STATE_SEVERAL_STARTS);
    }
    if (
      expected.cycles.length > 1 &&
      Array.some(
        history.entries,
        (entry) =>
          !isSorted([...new Set(entry.to)]) &&
          Array.filter(entry.to, (to) => onCycle(expected.cycles, entry.from, to)).length > 1,
      )
    ) {
      hit.push(STATE_UNSORTED);
    }
    if (
      Array.some(history.entries, (entry) =>
        Array.some(
          entry.to,
          (to, index) => entry.to.indexOf(to) !== index && onCycle(expected.cycles, entry.from, to),
        ),
      )
    ) {
      hit.push(STATE_DUPLICATE_EDGE);
    }
    if (history.limit !== null && history.limit > 0) {
      if (expected.all.length === history.limit) {
        hit.push(STATE_EXACT_LIMIT);
      }
      if (expected.truncated) {
        hit.push(STATE_TRUNCATED);
      }
    }
    if (history.limit === 0 && expected.all.length > 0) {
      hit.push(STATE_ZERO_LIMIT);
    }
    if (history.limit === null && expected.truncated) {
      hit.push(STATE_DEFAULT_LIMIT);
    }
    return hit;
  },
  calibrations: [
    {
      name: "dropping the last of every listed cycle fails",
      law: "enumeration",
      history: { constructed: "exactly as many cycles as the limit" },
      corrupt: withSearch((search) => ({ ...search, cycles: search.cycles.slice(0, -1) })),
    },
    {
      name: "starting a cycle at a vertex other than its least fails",
      law: "soundness",
      history: { constructed: "a self loop beside a two-vertex cycle" },
      corrupt: withSearch(rotateFirst),
    },
    {
      name: "listing a cycle twice fails",
      law: "soundness",
      history: { constructed: "a repeated edge on a cycle" },
      corrupt: withSearch((search) => ({
        ...search,
        cycles: [...search.cycles, ...search.cycles],
      })),
    },
    {
      name: "reporting truncation at exactly the limit fails",
      law: "truncation",
      history: { constructed: "exactly as many cycles as the limit" },
      corrupt: withSearch((search) => ({ ...search, truncated: true })),
    },
  ],
});

const RESOLVE_LAW = {
  statement: Array.join(
    [
      "A dependency resolves by the form of its spec:",
      "- A valid workspace alias resolves by the alias, and is missing when no workspace has that name.",
      "- A file, link, relative, or absolute path resolves by its canonical directory, without its protocol.",
      "- A path outside every workspace is external.",
      "- An npm spec is external.",
      "- Any other spec resolves by the dependency name.",
      "- An unknown name is missing under the workspace protocol and external otherwise.",
      "The resolver canonicalizes each path once, and never canonicalizes another spec.",
    ],
    "\n",
  ),
  authority:
    "Starship v2 blueprint, section 1.4 (SV3 self-oracles): @stacbuild/starship/dag's workspace spec resolution for workspace:, file:, link:, npm:, relative paths, and bare names, which Bun's workspace protocol and package aliases define.",
  limits:
    "Names come from a four-name pool (a, @s/b, c, x), paths from a five-path pool whose canonical directories a fixed table gives, and ranges from short fixed lists. Malformed aliases are a slash inside an unscoped name, a third path part, or a bare scope; whitespace inside an alias is not generated. The law does not establish how the shell canonicalizes a path on disk.",
} satisfies OracleLaw;

const NAMES = ["a", "@s/b", "c", "x"];

const dirOf = (name: string): string => `/repo/${String.replace("@s/", "s-")(name)}`;

const CANONICAL: ReadonlyMap<string, string> = new Map([
  ["../a", "/repo/a"],
  ["./b-link", "/repo/s-b"],
  ["/repo/c", "/repo/c"],
  ["../x", "/repo/x"],
]);

const PATHS = ["../a", "./b-link", "/repo/c", "../x", "../gone"];

const PROTOCOLS = ["", "file:", "file://", "link:", "link://"];

const MALFORMED_ALIASES = ["a/b", "@s/b/c", "@s"];

const PLAIN_SPECS = [
  "^1.0.0",
  "1.2.3",
  "latest",
  "*",
  "github:o/r",
  "https://x.test/y.tgz",
  "lib/a",
];

type SpecPlan =
  | { readonly form: "alias"; readonly target: string; readonly range: string }
  | { readonly form: "malformed-alias"; readonly alias: string; readonly range: string }
  | { readonly form: "workspace-range"; readonly range: string }
  | { readonly form: "path"; readonly protocol: string; readonly path: string }
  | { readonly form: "npm"; readonly target: string; readonly range: string }
  | { readonly form: "plain"; readonly spec: string };

type ResolveHistory = {
  readonly workspaces: ReadonlyArray<string>;
  readonly dependency: string;
  readonly plan: SpecPlan;
};

type ResolveExpectation = {
  readonly target: DependencyTarget;
  readonly canonicalized: ReadonlyArray<string>;
};

const rendered = (plan: SpecPlan): string => {
  switch (plan.form) {
    case "alias":
      return `workspace:${plan.target}@${plan.range}`;
    case "malformed-alias":
      return `workspace:${plan.alias}@${plan.range}`;
    case "workspace-range":
      return `workspace:${plan.range}`;
    case "path":
      return `${plan.protocol}${plan.path}`;
    case "npm":
      return `npm:${plan.target}@${plan.range}`;
    case "plain":
      return plan.spec;
  }
};

const named = (
  workspaces: ReadonlySet<string>,
  name: string,
  absent: DependencyTarget,
): DependencyTarget => (workspaces.has(name) ? { kind: "workspace", name } : absent);

const expectedTarget = (history: ResolveHistory): ResolveExpectation => {
  const workspaces = new Set(history.workspaces);
  const plan = history.plan;
  const missing: DependencyTarget = { kind: "missing", name: history.dependency };
  switch (plan.form) {
    case "alias":
      return {
        target: named(workspaces, plan.target, { kind: "missing", name: plan.target }),
        canonicalized: [],
      };
    case "malformed-alias":
    case "workspace-range":
      return { target: named(workspaces, history.dependency, missing), canonicalized: [] };
    case "path": {
      const owner = Option.getOrUndefined(
        Array.findFirst(
          NAMES,
          (name) => workspaces.has(name) && dirOf(name) === CANONICAL.get(plan.path),
        ),
      );
      return {
        target: owner === undefined ? { kind: "external" } : { kind: "workspace", name: owner },
        canonicalized: [plan.path],
      };
    }
    case "npm":
      return { target: { kind: "external" }, canonicalized: [] };
    case "plain":
      return {
        target: named(workspaces, history.dependency, { kind: "external" }),
        canonicalized: [],
      };
  }
};

const nameArbitrary = fc.constantFrom(...NAMES);

const rangeArbitrary = fc.constantFrom("*", "^1.0.0", "", "1.2.3");

const planArbitrary: fc.Arbitrary<SpecPlan> = fc.oneof(
  fc.record({ form: fc.constant("alias"), target: nameArbitrary, range: rangeArbitrary }),
  fc.record({
    form: fc.constant("malformed-alias"),
    alias: fc.constantFrom(...MALFORMED_ALIASES),
    range: rangeArbitrary,
  }),
  fc.record({
    form: fc.constant("workspace-range"),
    range: fc.constantFrom("*", "^", "~", "^1.2.3"),
  }),
  fc.record({
    form: fc.constant("path"),
    protocol: fc.constantFrom(...PROTOCOLS),
    path: fc.constantFrom(...PATHS),
  }),
  fc.record({ form: fc.constant("npm"), target: nameArbitrary, range: rangeArbitrary }),
  fc.record({ form: fc.constant("plain"), spec: fc.constantFrom(...PLAIN_SPECS) }),
);

const STATE_ALIAS_WORKSPACE = "alias-names-a-workspace";
const STATE_ALIAS_MISSING = "alias-names-no-workspace";
const STATE_ALIAS_OTHER_NAME = "alias-differs-from-dependency-name";
const STATE_MALFORMED_ALIAS = "malformed-alias-falls-back-to-name";
const STATE_RANGE_MISSING = "workspace-range-without-workspace";
const STATE_RANGE_WORKSPACE = "workspace-range-of-workspace";
const STATE_PATH_WORKSPACE = "protocol-path-to-workspace";
const STATE_DOUBLE_SLASH = "double-slash-protocol-to-workspace";
const STATE_BARE_PATH = "bare-relative-path-to-workspace";
const STATE_PATH_EXTERNAL = "path-to-no-workspace";
const STATE_NPM_WORKSPACE = "npm-alias-of-workspace-name";
const STATE_PLAIN_WORKSPACE = "plain-spec-of-workspace-name";
const STATE_PLAIN_EXTERNAL = "plain-spec-of-other-name";

const resolveStates = (history: ResolveHistory, expected: ResolveExpectation): Array<string> => {
  const plan = history.plan;
  const workspace = expected.target.kind === "workspace";
  switch (plan.form) {
    case "alias":
      return [
        workspace ? STATE_ALIAS_WORKSPACE : STATE_ALIAS_MISSING,
        ...(plan.target === history.dependency ? [] : [STATE_ALIAS_OTHER_NAME]),
      ];
    case "malformed-alias":
      return [STATE_MALFORMED_ALIAS];
    case "workspace-range":
      return [workspace ? STATE_RANGE_WORKSPACE : STATE_RANGE_MISSING];
    case "path":
      return workspace
        ? [
            plan.protocol === "" ? STATE_BARE_PATH : STATE_PATH_WORKSPACE,
            ...(String.endsWith("//")(plan.protocol) ? [STATE_DOUBLE_SLASH] : []),
          ]
        : [STATE_PATH_EXTERNAL];
    case "npm":
      return history.workspaces.includes(history.dependency) &&
        history.workspaces.includes(plan.target)
        ? [STATE_NPM_WORKSPACE]
        : [];
    case "plain":
      return [workspace ? STATE_PLAIN_WORKSPACE : STATE_PLAIN_EXTERNAL];
  }
};

const withWorkspaces = (
  generated: ResolveHistory,
  dependency: string,
  present: ReadonlyArray<string>,
  absent: ReadonlyArray<string>,
  plan: SpecPlan,
): ResolveHistory => ({
  workspaces: Array.filter(
    [...new Set([...generated.workspaces, ...present])],
    (name) => !absent.includes(name),
  ),
  dependency,
  plan,
});

oracleProperty({
  id: "dependency-resolution",
  owns: ["src/dag/resolve.ts"],
  law: RESOLVE_LAW,
  histories: {
    arbitrary: fc.record({
      workspaces: fc.uniqueArray(nameArbitrary, { maxLength: 4 }),
      dependency: nameArbitrary,
      plan: planArbitrary,
    }),
    runs: 200,
    fixedSeeds: [1],
    states: [
      STATE_ALIAS_WORKSPACE,
      STATE_ALIAS_MISSING,
      STATE_ALIAS_OTHER_NAME,
      STATE_MALFORMED_ALIAS,
      STATE_RANGE_MISSING,
      STATE_RANGE_WORKSPACE,
      STATE_PATH_WORKSPACE,
      STATE_DOUBLE_SLASH,
      STATE_BARE_PATH,
      STATE_PATH_EXTERNAL,
      STATE_NPM_WORKSPACE,
      STATE_PLAIN_WORKSPACE,
      STATE_PLAIN_EXTERNAL,
    ],
    constructed: [
      {
        name: "a scoped alias of another workspace",
        enters: [STATE_ALIAS_WORKSPACE, STATE_ALIAS_OTHER_NAME],
        build: (generated) =>
          withWorkspaces(generated, "a", ["@s/b"], [], {
            form: "alias",
            target: "@s/b",
            range: "^1.0.0",
          }),
      },
      {
        name: "an alias of no workspace",
        enters: [STATE_ALIAS_MISSING, STATE_ALIAS_OTHER_NAME],
        build: (generated) =>
          withWorkspaces(generated, "a", ["a"], ["x"], { form: "alias", target: "x", range: "" }),
      },
      {
        name: "a malformed alias of a workspace dependency",
        enters: [STATE_MALFORMED_ALIAS],
        build: (generated) =>
          withWorkspaces(generated, "c", ["c", "a"], [], {
            form: "malformed-alias",
            alias: "a/b",
            range: "*",
          }),
      },
      {
        name: "workspace:* with no workspace of that name",
        enters: [STATE_RANGE_MISSING],
        build: (generated) =>
          withWorkspaces(generated, "x", [], ["x"], { form: "workspace-range", range: "*" }),
      },
      {
        name: "workspace:^ of a workspace",
        enters: [STATE_RANGE_WORKSPACE],
        build: (generated) =>
          withWorkspaces(generated, "@s/b", ["@s/b"], [], {
            form: "workspace-range",
            range: "^",
          }),
      },
      {
        name: "a link: path to a workspace under another name",
        enters: [STATE_PATH_WORKSPACE],
        build: (generated) =>
          withWorkspaces(generated, "x", ["@s/b"], [], {
            form: "path",
            protocol: "link:",
            path: "./b-link",
          }),
      },
      {
        name: "a file:// path to a workspace",
        enters: [STATE_PATH_WORKSPACE, STATE_DOUBLE_SLASH],
        build: (generated) =>
          withWorkspaces(generated, "c", ["c"], [], {
            form: "path",
            protocol: "file://",
            path: "/repo/c",
          }),
      },
      {
        name: "a bare relative path to a workspace",
        enters: [STATE_BARE_PATH],
        build: (generated) =>
          withWorkspaces(generated, "x", ["a"], [], { form: "path", protocol: "", path: "../a" }),
      },
      {
        name: "a path whose directory no workspace owns",
        enters: [STATE_PATH_EXTERNAL],
        build: (generated) =>
          withWorkspaces(generated, "a", ["a"], ["x"], {
            form: "path",
            protocol: "file:",
            path: "../x",
          }),
      },
      {
        name: "an npm alias between workspace names",
        enters: [STATE_NPM_WORKSPACE],
        build: (generated) =>
          withWorkspaces(generated, "a", ["a", "c"], [], {
            form: "npm",
            target: "c",
            range: "*",
          }),
      },
      {
        name: "a plain range of a workspace name",
        enters: [STATE_PLAIN_WORKSPACE],
        build: (generated) =>
          withWorkspaces(generated, "c", ["c"], [], { form: "plain", spec: "^1.0.0" }),
      },
      {
        name: "a plain range of an outside name",
        enters: [STATE_PLAIN_EXTERNAL],
        build: (generated) =>
          withWorkspaces(generated, "x", [], ["x"], { form: "plain", spec: "lib/a" }),
      },
    ],
  },
  model: (history: ResolveHistory): ResolveExpectation => expectedTarget(history),
  driver: (history, observe) => {
    const canonicalized: Array<string> = [];
    observe(
      "target",
      attempt(() =>
        resolveDependency(
          { name: history.dependency, spec: rendered(history.plan) },
          {
            names: new Set(history.workspaces),
            byCanonicalDir: new Map(Array.map(history.workspaces, (name) => [dirOf(name), name])),
            canonicalize: (path) => {
              canonicalized.push(path);
              return CANONICAL.get(path);
            },
          },
        ),
      ),
    );
    observe("canonicalized", canonicalized);
  },
  check: (_history, observations, expected) =>
    differs("target", "resolution", observed(observations, "target")?.value, expected.target) ??
    differs(
      "canonicalized",
      "canonicalization",
      observed(observations, "canonicalized")?.value,
      expected.canonicalized,
    ) ??
    pass,
  reached: (history, _observations, expected) => resolveStates(history, expected),
  calibrations: [
    {
      name: "resolving an npm alias of a workspace name to that workspace fails",
      law: "resolution",
      history: { constructed: "an npm alias between workspace names" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "target"
            ? { ...observation, value: { kind: "workspace", name: "a" } }
            : observation,
        ),
    },
    {
      name: "keeping the double slash of a file:// path fails",
      law: "canonicalization",
      history: { constructed: "a file:// path to a workspace" },
      corrupt: (observations) =>
        Array.map(observations, (observation) =>
          observation.checkpoint === "canonicalized"
            ? { ...observation, value: ["///repo/c"] }
            : observation,
        ),
    },
  ],
});
