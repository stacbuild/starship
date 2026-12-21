export const ALL_NAMES = "*";

export type GraphReexport = {
  readonly files: ReadonlyArray<string>;
  readonly name: string;
};

export type GraphExport = {
  readonly name: string;
  readonly type: boolean;
  readonly from?: GraphReexport;
};

export type GraphEdge = {
  readonly files: ReadonlyArray<string>;
  readonly names: ReadonlyArray<string>;
};

export type GraphModule = {
  readonly file: string;
  readonly reportable: boolean;
  readonly exports: ReadonlyArray<GraphExport>;
  readonly stars: ReadonlyArray<ReadonlyArray<string>>;
  readonly edges: ReadonlyArray<GraphEdge>;
};

export type GraphEntry = {
  readonly file: string;
  readonly public: boolean;
};

export type DeadCodeGraphOptions = {
  readonly types: boolean;
};

export type UnusedExport = {
  readonly file: string;
  readonly name: string;
  readonly type: boolean;
};

export type DeadCodeGraph = {
  readonly dead: ReadonlyArray<string>;
  readonly unused: ReadonlyArray<UnusedExport>;
};

function targetsOf(module: GraphModule | undefined): ReadonlyArray<string> {
  return module === undefined
    ? []
    : [
        ...module.edges.flatMap((edge) => edge.files),
        ...module.exports.flatMap((entry) => entry.from?.files ?? []),
        ...module.stars.flat(),
      ];
}

function reach(
  modules: ReadonlyMap<string, GraphModule>,
  entries: ReadonlyArray<GraphEntry>,
): ReadonlySet<string> {
  const reached = new Set(entries.map((entry) => entry.file));
  for (const file of reached) {
    for (const target of targetsOf(modules.get(file))) {
      reached.add(target);
    }
  }
  return reached;
}

function usage(
  modules: ReadonlyMap<string, GraphModule>,
  entries: ReadonlyArray<GraphEntry>,
  reached: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const used = new Map<string, Set<string>>();
  const forwarded = new Set<string>();
  const useNamed = (file: string): void => {
    if (forwarded.has(file)) {
      return;
    }
    forwarded.add(file);
    const module = modules.get(file);
    for (const entry of module?.exports ?? []) {
      if (entry.name !== "default") {
        use(file, entry.name);
      }
    }
    for (const target of module?.stars.flat() ?? []) {
      useNamed(target);
    }
  };
  const use = (file: string, name: string): void => {
    const names = used.get(file) ?? new Set<string>();
    used.set(file, names);
    if (names.has(name)) {
      return;
    }
    names.add(name);
    const module = modules.get(file);
    if (module === undefined) {
      return;
    }
    if (name === ALL_NAMES) {
      for (const entry of module.exports) {
        use(file, entry.name);
      }
      for (const target of module.stars.flat()) {
        useNamed(target);
      }
      return;
    }
    const declared = module.exports.find((entry) => entry.name === name);
    if (declared?.from !== undefined) {
      for (const target of declared.from.files) {
        use(target, declared.from.name);
      }
    } else if (declared === undefined && name !== "default") {
      for (const target of module.stars.flat()) {
        use(target, name);
      }
    }
  };
  for (const entry of entries) {
    if (entry.public) {
      use(entry.file, ALL_NAMES);
    }
  }
  for (const module of modules.values()) {
    if (reached.has(module.file)) {
      for (const edge of module.edges) {
        for (const target of edge.files) {
          for (const name of edge.names) {
            use(target, name);
          }
        }
      }
    }
  }
  return used;
}

export function findDeadCode(
  modules: ReadonlyArray<GraphModule>,
  entries: ReadonlyArray<GraphEntry>,
  options: DeadCodeGraphOptions,
): DeadCodeGraph {
  const byFile = new Map(modules.map((module) => [module.file, module]));
  const reached = reach(byFile, entries);
  const used = usage(byFile, entries, reached);
  const reportable = modules.filter((module) => module.reportable);
  return {
    dead: reportable.flatMap((module) => (reached.has(module.file) ? [] : [module.file])),
    unused: reportable.flatMap((module) =>
      !reached.has(module.file)
        ? []
        : module.exports.flatMap((entry) =>
            (options.types || !entry.type) && used.get(module.file)?.has(entry.name) !== true
              ? [{ file: module.file, name: entry.name, type: entry.type }]
              : [],
          ),
    ),
  };
}
