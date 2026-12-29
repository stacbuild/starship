import { differs, fc, oracleProperty, pass } from "@stacbuild/starship/oracle";
import type { Observation, OracleLaw } from "@stacbuild/starship/oracle";
import { Array, Option, Result, Schema } from "effect";
import { findDeadCode } from "./graph.ts";
import type { GraphEntry, GraphModule } from "./graph.ts";

const LAW = {
  statement: Array.join(
    [
      "The dead list holds exactly the reportable files that no chain of edges reaches from an entry.",
      "- Imports, re-exports, dynamic imports, and path references are edges.",
      "The unused list holds each export without a use, in a reportable, non-public module that an entry reaches.",
      "- A reached module uses the exports it imports by name or default.",
      "- A namespace or dynamic import uses every export of its target.",
      "- A named or star re-export passes on a use only when its own export has one or is public.",
      "- Re-export cycles follow the same rules.",
      "- Every export of a public entry has a use.",
      "- Type exports appear only when the options ask for types.",
    ],
    "\n",
  ),
  authority:
    "Starship M2 blueprint, sections 1.7 (the dead-code graph step, its entries, and the dead-file and unused-export findings) and 1.9 (the dead-code-graph law).",
  limits:
    "Histories hold up to five modules over six files (the sixth is never a module, as a JSON or CSS target is not), export names a, b, and default, edges and re-exports naming any of them or * for a namespace or dynamic load (no name marks a load-only path reference), and up to three entries. The check holds both lists to module order and, within a module, export order, the order checkDeadCode passes them in. The law does not establish how checkDeadCode scans source text, resolves specifiers, or chooses entries.",
} satisfies OracleLaw;

const FILES = ["m0.ts", "m1.ts", "m2.ts", "m3.ts", "m4.ts", "asset.json"] as const;

const FILE_NAMES: ReadonlyArray<string> = FILES;

const NAMES = ["a", "b", "default"] as const;

const LOADS = [...NAMES, "*"] as const;

type Name = (typeof NAMES)[number];

type Load = (typeof LOADS)[number];

type ReexportPlan = {
  readonly files: ReadonlyArray<number>;
  readonly name: Load;
};

type ExportPlan = {
  readonly name: Name;
  readonly type: boolean;
  readonly from: ReexportPlan | null;
};

type EdgePlan = {
  readonly files: ReadonlyArray<number>;
  readonly names: ReadonlyArray<Load>;
};

type ModulePlan = {
  readonly reportable: boolean;
  readonly exports: ReadonlyArray<ExportPlan>;
  readonly stars: ReadonlyArray<ReadonlyArray<number>>;
  readonly edges: ReadonlyArray<EdgePlan>;
};

type EntryPlan = {
  readonly file: number;
  readonly public: boolean;
};

type GraphHistory = {
  readonly modules: ReadonlyArray<ModulePlan>;
  readonly entries: ReadonlyArray<EntryPlan>;
  readonly types: boolean;
};

type Unused = {
  readonly file: string;
  readonly name: Name;
  readonly type: boolean;
};

type Expected = {
  readonly dead: ReadonlyArray<string>;
  readonly unused: ReadonlyArray<Unused>;
};

type Use =
  | { readonly kind: "all"; readonly file: number }
  | { readonly kind: "named"; readonly file: number }
  | { readonly kind: "name"; readonly file: number; readonly name: Load };

const fileName = (index: number): string => FILES[index] ?? "";

const moduleAt = (history: GraphHistory, index: number): ModulePlan | undefined =>
  history.modules[index];

const closure = <T>(
  seeds: ReadonlyArray<T>,
  step: (item: T) => ReadonlyArray<T>,
  key: (item: T) => string,
): ReadonlyMap<string, T> => {
  const found = new Map<string, T>();
  const pending = [...seeds];
  for (let item = pending.shift(); item !== undefined; item = pending.shift()) {
    if (!found.has(key(item))) {
      found.set(key(item), item);
      pending.push(...step(item));
    }
  }
  return found;
};

const linkedFiles = (plan: ModulePlan | undefined): ReadonlyArray<number> =>
  plan === undefined
    ? []
    : [
        ...Array.flatMap(plan.edges, (edge) => edge.files),
        ...Array.flatMap(plan.exports, (entry) => entry.from?.files ?? []),
        ...plan.stars.flat(),
      ];

const reachedFrom = (history: GraphHistory, seeds: ReadonlyArray<number>): ReadonlySet<number> =>
  new Set(
    closure(
      seeds,
      (index) => linkedFiles(moduleAt(history, index)),
      (index) => `${index}`,
    ).values(),
  );

const reachedFiles = (history: GraphHistory): ReadonlySet<number> =>
  reachedFrom(
    history,
    Array.map(history.entries, (entry) => entry.file),
  );

const useKey = (use: Use): string =>
  use.kind === "name" ? `name:${use.file}:${use.name}` : `${use.kind}:${use.file}`;

const name = (file: number, load: Load): Use => ({ kind: "name", file, name: load });

const usesAfter = (history: GraphHistory, use: Use): ReadonlyArray<Use> => {
  const plan = moduleAt(history, use.file);
  const stars = plan?.stars.flat() ?? [];
  if (use.kind === "name" && use.name === "*") {
    return [{ kind: "all", file: use.file }];
  }
  if (use.kind !== "name") {
    return [
      ...Array.map(
        Array.filter(
          plan?.exports ?? [],
          (entry) => use.kind === "all" || entry.name !== "default",
        ),
        (entry) => name(use.file, entry.name),
      ),
      ...Array.map(stars, (file): Use => ({ kind: "named", file })),
    ];
  }
  const declared = Array.findFirst(plan?.exports ?? [], (entry) => entry.name === use.name).pipe(
    Option.getOrUndefined,
  );
  const from = declared?.from;
  return from !== undefined && from !== null
    ? Array.map(from.files, (file) => name(file, from.name))
    : declared === undefined && use.name !== "default"
      ? Array.map(stars, (file) => name(file, use.name))
      : [];
};

const usesOf = (history: GraphHistory, reached: ReadonlySet<number>): ReadonlySet<string> =>
  new Set(
    closure(
      [
        ...Array.flatMap(history.entries, (entry): ReadonlyArray<Use> =>
          entry.public ? [{ kind: "all", file: entry.file }] : [],
        ),
        ...Array.flatMap(history.modules, (plan, index) =>
          reached.has(index)
            ? Array.flatMap(plan.edges, (edge) =>
                Array.flatMap(edge.files, (file) =>
                  Array.map(edge.names, (load) => name(file, load)),
                ),
              )
            : [],
        ),
      ],
      (use) => usesAfter(history, use),
      useKey,
    ).keys(),
  );

const isPublic = (history: GraphHistory, index: number): boolean =>
  Array.some(history.entries, (entry) => entry.public && entry.file === index);

const expectedOf = (history: GraphHistory): Expected => {
  const reached = reachedFiles(history);
  const uses = usesOf(history, reached);
  return {
    dead: Array.flatMap(history.modules, (plan, index) =>
      plan.reportable && !reached.has(index) ? [fileName(index)] : [],
    ),
    unused: Array.flatMap(history.modules, (plan, index) =>
      plan.reportable && reached.has(index) && !isPublic(history, index)
        ? Array.map(
            Array.filter(
              plan.exports,
              (entry) =>
                (history.types || !entry.type) && !uses.has(useKey(name(index, entry.name))),
            ),
            (entry) => ({ file: fileName(index), name: entry.name, type: entry.type }),
          )
        : [],
    ),
  };
};

const fileIndex = fc.integer({ min: 0, max: FILES.length - 1 });

const fileSet = fc.uniqueArray(fileIndex, { minLength: 1, maxLength: 2 });

const exportArbitrary: fc.Arbitrary<ExportPlan> = fc.record({
  name: fc.constantFrom(...NAMES),
  type: fc.boolean(),
  from: fc.option(fc.record({ files: fileSet, name: fc.constantFrom(...LOADS) }), {
    nil: null,
    freq: 3,
  }),
});

const moduleArbitrary: fc.Arbitrary<ModulePlan> = fc.record({
  reportable: fc.boolean(),
  exports: fc.uniqueArray(exportArbitrary, { selector: (entry) => entry.name, maxLength: 3 }),
  stars: fc.array(fileSet, { maxLength: 2 }),
  edges: fc.array(
    fc.record({
      files: fileSet,
      names: fc.uniqueArray(fc.constantFrom(...LOADS), { maxLength: 2 }),
    }),
    { maxLength: 4 },
  ),
});

const historyArbitrary: fc.Arbitrary<GraphHistory> = fc.record({
  modules: fc.array(moduleArbitrary, { minLength: 1, maxLength: 5 }),
  entries: fc.array(fc.record({ file: fileIndex, public: fc.boolean() }), { maxLength: 3 }),
  types: fc.boolean(),
});

const local = (exportName: Name, type = false): ExportPlan => ({
  name: exportName,
  type,
  from: null,
});

const plain = (partial: Partial<ModulePlan>): ModulePlan => ({
  reportable: true,
  exports: [],
  stars: [],
  edges: [],
  ...partial,
});

const HIDDEN_DEFAULT = "a namespace load of a barrel leaves the default behind export *";

const CYCLES = "cycles, a public re-export, and an unreached importer";

const STAR_NAME = "a name reaches its declaration only through export *";

const NESTED_STARS = "a namespace load follows nested export * barrels";

const S_DEAD = "reportable-file-unreached";
const S_UNUSED = "unused-value-export";
const S_TYPE_LISTED = "unused-type-export-listed";
const S_TYPE_HIDDEN = "unused-type-export-hidden";
const S_RENAMED = "renamed-reexport-carries-use";
const S_STAR = "name-forwarded-through-export-star";
const S_NAMESPACE = "namespace-load-uses-all";
const S_STAR_DEFAULT = "export-star-skips-default";
const S_PUBLIC = "public-entry-uses-all";
const S_EDGE_CYCLE = "edge-cycle";
const S_STAR_CYCLE = "export-star-cycle";
const S_UNREACHED_IMPORTER = "unreached-importer-ignored";
const S_NON_MODULE = "non-module-target";
const S_LOAD_ONLY = "load-only-edge";
const S_LOCAL_STOPS_STAR = "local-export-stops-export-star";
const S_NESTED_STAR = "namespace-follows-nested-export-star";

const statesOf = (history: GraphHistory): ReadonlyArray<string> => {
  const reached = reachedFiles(history);
  const uses = usesOf(history, reached);
  const expected = expectedOf(history);
  const live = (index: number): boolean => reached.has(index);
  const modules = Array.map(history.modules, (plan, index) => ({ plan, index }));
  const unreachedUses = usesOf(
    history,
    new Set(Array.map(history.modules, (_plan, index) => index)),
  );
  return Array.filter(
    [
      expected.dead.length > 0 ? S_DEAD : "",
      Array.some(expected.unused, (entry) => !entry.type) ? S_UNUSED : "",
      Array.some(expected.unused, (entry) => entry.type) ? S_TYPE_LISTED : "",
      !history.types &&
      Array.some(
        modules,
        ({ plan, index }) =>
          plan.reportable &&
          live(index) &&
          !isPublic(history, index) &&
          Array.some(
            plan.exports,
            (entry) => entry.type && !uses.has(useKey(name(index, entry.name))),
          ),
      )
        ? S_TYPE_HIDDEN
        : "",
      Array.some(modules, ({ plan, index }) =>
        Array.some(
          plan.exports,
          (entry) =>
            entry.from !== null &&
            entry.from.name !== entry.name &&
            uses.has(useKey(name(index, entry.name))),
        ),
      )
        ? S_RENAMED
        : "",
      Array.some(modules, ({ plan, index }) =>
        Array.some(
          NAMES,
          (load) =>
            load !== "default" &&
            plan.stars.length > 0 &&
            !Array.some(plan.exports, (entry) => entry.name === load) &&
            uses.has(useKey(name(index, load))),
        ),
      )
        ? S_STAR
        : "",
      Array.some(
        modules,
        ({ plan, index }) =>
          live(index) &&
          Array.some(
            plan.edges,
            (edge) =>
              edge.names.includes("*") &&
              Array.some(edge.files, (file) => {
                const target = moduleAt(history, file);
                return target !== undefined && target.exports.length + target.stars.length > 0;
              }),
          ),
      )
        ? S_NAMESPACE
        : "",
      Array.some(
        modules,
        ({ plan, index }) =>
          uses.has(`named:${index}`) &&
          Array.some(plan.exports, (entry) => entry.name === "default") &&
          !uses.has(useKey(name(index, "default"))),
      )
        ? S_STAR_DEFAULT
        : "",
      Array.some(
        history.entries,
        (entry) => entry.public && (moduleAt(history, entry.file)?.exports.length ?? 0) > 0,
      )
        ? S_PUBLIC
        : "",
      Array.some(modules, ({ plan, index }) =>
        Array.some(plan.edges, (edge) =>
          Array.some(edge.files, (file) => reachedFrom(history, [file]).has(index)),
        ),
      )
        ? S_EDGE_CYCLE
        : "",
      Array.some(modules, ({ plan, index }) =>
        Array.some(plan.stars, (files) =>
          Array.some(files, (file) =>
            Array.some(moduleAt(history, file)?.stars ?? [], (back) => back.includes(index)),
          ),
        ),
      )
        ? S_STAR_CYCLE
        : "",
      Array.some(expected.unused, (entry) => {
        const index = FILE_NAMES.indexOf(entry.file);
        return unreachedUses.has(useKey(name(index, entry.name)));
      })
        ? S_UNREACHED_IMPORTER
        : "",
      Array.some(
        modules,
        ({ plan, index }) =>
          live(index) &&
          Array.some(
            linkedFiles(plan),
            (file) => file >= history.modules.length && file < FILES.length,
          ),
      )
        ? S_NON_MODULE
        : "",
      Array.some(
        modules,
        ({ plan, index }) =>
          live(index) &&
          Array.some(
            plan.edges,
            (edge) =>
              edge.names.length === 0 &&
              Array.some(edge.files, (file) =>
                Array.some(expected.unused, (entry) => entry.file === fileName(file)),
              ),
          ),
      )
        ? S_LOAD_ONLY
        : "",
      Array.some(
        modules,
        ({ plan, index }) =>
          uses.has(`named:${index}`) &&
          Array.some(plan.stars.flat(), (file) =>
            Array.some(moduleAt(history, file)?.exports ?? [], (entry) => entry.name !== "default"),
          ),
      )
        ? S_NESTED_STAR
        : "",
      Array.some(modules, ({ plan, index }) =>
        Array.some(
          plan.exports,
          (entry) =>
            entry.from === null &&
            uses.has(useKey(name(index, entry.name))) &&
            Array.some(
              plan.stars.flat(),
              (file) =>
                Array.some(
                  moduleAt(history, file)?.exports ?? [],
                  (other) => other.name === entry.name,
                ) && !uses.has(useKey(name(file, entry.name))),
            ),
        ),
      )
        ? S_LOCAL_STOPS_STAR
        : "",
    ],
    (state) => state !== "",
  );
};

const ObservedGraph = Schema.Struct({
  dead: Schema.Array(Schema.String),
  unused: Schema.Array(
    Schema.Struct({ file: Schema.String, name: Schema.String, type: Schema.Boolean }),
  ),
});

const observedGraph = (
  observations: ReadonlyArray<Observation>,
): typeof ObservedGraph.Type | "malformed" => {
  const value = Option.getOrUndefined(
    Array.findFirst(observations, (observation) => observation.checkpoint === "graph"),
  )?.value;
  const decoded = Schema.decodeUnknownResult(ObservedGraph)(value);
  return Result.isSuccess(decoded) ? decoded.success : "malformed";
};

const modulesOf = (history: GraphHistory): ReadonlyArray<GraphModule> =>
  Array.map(history.modules, (plan, index) => ({
    file: fileName(index),
    reportable: plan.reportable,
    exports: Array.map(plan.exports, (entry) =>
      entry.from === null
        ? { name: entry.name, type: entry.type }
        : {
            name: entry.name,
            type: entry.type,
            from: { files: Array.map(entry.from.files, fileName), name: entry.from.name },
          },
    ),
    stars: Array.map(plan.stars, (files) => Array.map(files, fileName)),
    edges: Array.map(plan.edges, (edge) => ({
      files: Array.map(edge.files, fileName),
      names: edge.names,
    })),
  }));

const entriesOf = (history: GraphHistory): ReadonlyArray<GraphEntry> =>
  Array.map(history.entries, (entry) => ({ file: fileName(entry.file), public: entry.public }));

const attempt = <A>(run: () => A): A | "threw" => {
  try {
    return run();
  } catch {
    return "threw";
  }
};

const withGraph =
  (change: (graph: typeof ObservedGraph.Type) => typeof ObservedGraph.Type) =>
  (observations: ReadonlyArray<Observation>): ReadonlyArray<Observation> =>
    Array.map(observations, (observation) => {
      const decoded = Schema.decodeUnknownResult(ObservedGraph)(observation.value);
      return observation.checkpoint === "graph" && Result.isSuccess(decoded)
        ? { ...observation, value: change(decoded.success) }
        : observation;
    });

oracleProperty({
  id: "dead-code-graph",
  owns: ["src/deadcode/graph.ts#findDeadCode"],
  law: LAW,
  histories: {
    arbitrary: historyArbitrary,
    runs: 150,
    fixedSeeds: [1],
    states: [
      S_DEAD,
      S_UNUSED,
      S_TYPE_LISTED,
      S_TYPE_HIDDEN,
      S_RENAMED,
      S_STAR,
      S_NAMESPACE,
      S_STAR_DEFAULT,
      S_PUBLIC,
      S_EDGE_CYCLE,
      S_STAR_CYCLE,
      S_UNREACHED_IMPORTER,
      S_NON_MODULE,
      S_LOAD_ONLY,
      S_LOCAL_STOPS_STAR,
      S_NESTED_STAR,
    ],
    constructed: [
      {
        name: HIDDEN_DEFAULT,
        enters: [
          S_UNUSED,
          S_TYPE_LISTED,
          S_RENAMED,
          S_STAR,
          S_NAMESPACE,
          S_STAR_DEFAULT,
          S_NON_MODULE,
          S_LOAD_ONLY,
        ],
        build: (): GraphHistory => ({
          modules: [
            plain({
              edges: [
                { files: [1], names: ["*", "b"] },
                { files: [2], names: ["a"] },
                { files: [5], names: ["a"] },
                { files: [3], names: [] },
              ],
            }),
            plain({ stars: [[4]] }),
            plain({
              exports: [{ name: "a", type: false, from: { files: [4], name: "b" } }, local("b")],
              stars: [[1]],
            }),
            plain({ exports: [local("a", true)] }),
            plain({ exports: [local("default"), local("a"), local("b")] }),
          ],
          entries: [{ file: 0, public: false }],
          types: true,
        }),
      },
      {
        name: CYCLES,
        enters: [
          S_DEAD,
          S_TYPE_HIDDEN,
          S_PUBLIC,
          S_EDGE_CYCLE,
          S_STAR_CYCLE,
          S_UNREACHED_IMPORTER,
          S_UNUSED,
        ],
        build: (): GraphHistory => ({
          modules: [
            plain({
              exports: [{ name: "a", type: false, from: { files: [1], name: "a" } }],
              edges: [{ files: [3], names: ["b"] }],
            }),
            plain({
              exports: [local("a"), local("b", true)],
              edges: [{ files: [2], names: ["a"] }],
            }),
            plain({
              exports: [local("a"), local("default")],
              edges: [{ files: [1], names: [] }],
              stars: [[3]],
            }),
            plain({ stars: [[2]], edges: [{ files: [2], names: [] }] }),
            plain({ exports: [local("a")], edges: [{ files: [2], names: ["default"] }] }),
          ],
          entries: [{ file: 0, public: true }],
          types: false,
        }),
      },
      {
        name: STAR_NAME,
        enters: [S_STAR, S_LOCAL_STOPS_STAR, S_UNUSED],
        build: (): GraphHistory => ({
          modules: [
            plain({ edges: [{ files: [1], names: ["a", "b"] }] }),
            plain({ exports: [local("b")], stars: [[2]] }),
            plain({ exports: [local("a"), local("b")] }),
          ],
          entries: [{ file: 0, public: false }],
          types: true,
        }),
      },
      {
        name: NESTED_STARS,
        enters: [S_NAMESPACE, S_NESTED_STAR, S_STAR_DEFAULT],
        build: (): GraphHistory => ({
          modules: [
            plain({ edges: [{ files: [1], names: ["*"] }] }),
            plain({ stars: [[2]] }),
            plain({ stars: [[3]] }),
            plain({ exports: [local("a"), local("default")] }),
          ],
          entries: [{ file: 0, public: false }],
          types: true,
        }),
      },
    ],
  },
  model: expectedOf,
  driver: (history, observe) => {
    observe(
      "graph",
      attempt(() => findDeadCode(modulesOf(history), entriesOf(history), { types: history.types })),
    );
  },
  check: (_history, observations, expected) => {
    const graph = observedGraph(observations);
    return (
      differs("graph", "dead files", graph === "malformed" ? graph : graph.dead, expected.dead) ??
      differs(
        "graph",
        "unused exports",
        graph === "malformed" ? graph : graph.unused,
        expected.unused,
      ) ??
      pass
    );
  },
  reached: (history) => statesOf(history),
  calibrations: [
    {
      name: "forwarding a default export through export * fails",
      law: "unused exports",
      history: { constructed: HIDDEN_DEFAULT },
      corrupt: withGraph((graph) => ({
        ...graph,
        unused: Array.filter(graph.unused, (entry) => entry.name !== "default"),
      })),
    },
    {
      name: "counting an unreached importer's import fails",
      law: "unused exports",
      history: { constructed: CYCLES },
      corrupt: withGraph((graph) => ({
        ...graph,
        unused: Array.filter(graph.unused, (entry) => entry.file !== "m2.ts"),
      })),
    },
    {
      name: "stopping a name at an export * barrel fails",
      law: "unused exports",
      history: { constructed: STAR_NAME },
      corrupt: withGraph((graph) => ({
        ...graph,
        unused: [...graph.unused, { file: "m2.ts", name: "a", type: false }],
      })),
    },
    {
      name: "treating a file no entry reaches as reached fails",
      law: "dead files",
      history: { constructed: CYCLES },
      corrupt: withGraph((graph) => ({ ...graph, dead: [] })),
    },
  ],
});
