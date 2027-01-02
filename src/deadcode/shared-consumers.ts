import { Array, Option } from "effect";
import type { CompiledWorkspace } from "../core/index.ts";
import { isTestkitFile, isTestSupportFile, matchGlobWithin, STRICT_KINDS } from "../core/index.ts";
import type { GraphModule, UnusedExport } from "./graph.ts";
import { ALL_NAMES } from "./graph.ts";

type Declared = {
  readonly file: string;
  readonly name: string;
};

type SharedConsumersInput = {
  readonly modules: ReadonlyArray<GraphModule>;
  readonly unused: ReadonlyArray<UnusedExport>;
  readonly workspaces: ReadonlyArray<CompiledWorkspace>;
  readonly workspaceOf: (file: string) => string | undefined;
  readonly movable: (file: string) => ReadonlySet<string>;
  readonly forwarded: (file: string) => ReadonlySet<string>;
  readonly checkUi?: boolean | undefined;
  readonly allowSingleUiConsumer?: ReadonlyArray<string> | undefined;
};

type SharedSingleConsumer = Declared & {
  readonly shared: CompiledWorkspace;
  readonly consumer: CompiledWorkspace;
};

const ALL_BUT_DEFAULT = "* but default";

const NO_WORKSPACE = "";

function keyOf({ file, name }: Declared): string {
  return `${file}\0${name}`;
}

function declarationTracer(
  modules: ReadonlyArray<GraphModule>,
): (target: Declared) => ReadonlyArray<Declared> {
  const byFile = new Map(Array.map(modules, (module) => [module.file, module]));
  const known = new Map<string, ReadonlyArray<Declared>>();

  const follow = (target: Declared, seen: Set<string>): ReadonlyArray<Declared> => {
    const { file, name } = target;
    const module = byFile.get(file);
    if (module === undefined || seen.has(keyOf(target))) {
      return [];
    }
    seen.add(keyOf(target));
    const throughStars = (starred: string): ReadonlyArray<Declared> =>
      Array.flatMap(module.stars.flat(), (star) => follow({ file: star, name: starred }, seen));
    if (name === ALL_NAMES || name === ALL_BUT_DEFAULT) {
      return [
        ...Array.flatMap(module.exports, (entry) =>
          name === ALL_BUT_DEFAULT && entry.name === "default"
            ? []
            : follow({ file, name: entry.name }, seen),
        ),
        ...throughStars(ALL_BUT_DEFAULT),
      ];
    }
    const entry = Option.getOrUndefined(
      Array.findFirst(module.exports, (candidate) => candidate.name === name),
    );
    if (entry === undefined) {
      return name === "default" ? [] : throughStars(name);
    }
    const { from } = entry;
    return from === undefined
      ? [target]
      : Array.flatMap(from.files, (source) => follow({ file: source, name: from.name }, seen));
  };

  return (target) => {
    const key = keyOf(target);
    const declared = known.get(key) ?? follow(target, new Set());
    known.set(key, declared);
    return declared;
  };
}

function importsOf(module: GraphModule): ReadonlyArray<Declared> {
  return Array.flatMap(module.edges, (edge) =>
    Array.flatMap(edge.files, (file) => Array.map(edge.names, (name) => ({ file, name }))),
  );
}

function reexportsOf(module: GraphModule): ReadonlyArray<Declared> {
  return [
    ...Array.flatMap(module.exports, ({ from }) =>
      from === undefined ? [] : Array.map(from.files, (file) => ({ file, name: from.name })),
    ),
    ...Array.map(module.stars.flat(), (file) => ({ file, name: ALL_BUT_DEFAULT })),
  ];
}

function usersByExport(input: SharedConsumersInput): ReadonlyMap<string, ReadonlySet<string>> {
  const trace = declarationTracer(input.modules);
  const users = new Map<string, Set<string>>();
  const record = (user: string, declared: Declared): void => {
    const known = users.get(keyOf(declared)) ?? new Set<string>();
    users.set(keyOf(declared), known.add(user));
  };
  for (const module of input.modules) {
    const user = input.workspaceOf(module.file) ?? NO_WORKSPACE;
    const external = (declared: Declared): boolean => input.workspaceOf(declared.file) !== user;
    const isSupport = isTestSupportFile(module.file);
    const imports = importsOf(module);
    const reexports = reexportsOf(module);
    const passed = new Set(Array.map(reexports, keyOf));
    const forwarded = Array.some(imports, (target) => passed.has(keyOf(target)))
      ? input.forwarded(module.file)
      : new Set<string>();
    for (const target of imports) {
      const runsHere = !isSupport && !(passed.has(keyOf(target)) && forwarded.has(target.name));
      for (const declared of trace(target)) {
        if (runsHere || external(declared)) {
          record(user, declared);
        }
      }
    }
    for (const declared of Array.flatMap(reexports, trace)) {
      if (external(declared)) {
        record(user, declared);
      }
    }
  }
  return users;
}

export function findSharedSingleConsumers(
  input: SharedConsumersInput,
): ReadonlyArray<SharedSingleConsumer> {
  const byDir = new Map(Array.map(input.workspaces, (workspace) => [workspace.dir, workspace]));
  const users = usersByExport(input);
  const unused = new Set(Array.map(input.unused, keyOf));

  const { checkUi = true, allowSingleUiConsumer = [] } = input;

  const takesOver = ({ kind }: CompiledWorkspace, file: string): boolean =>
    STRICT_KINDS.includes(kind) ||
    (kind === "ui" &&
      checkUi &&
      !Array.some(allowSingleUiConsumer, (pattern) => matchGlobWithin(pattern, file)));

  const soleConsumer = (declared: Declared): CompiledWorkspace | undefined => {
    const [only, ...others] = users.get(keyOf(declared)) ?? [];
    const consumer = only === undefined || others.length > 0 ? undefined : byDir.get(only);
    return consumer !== undefined && takesOver(consumer, declared.file) ? consumer : undefined;
  };

  return Array.flatMap(input.modules, ({ file, reportable, exports }) => {
    const shared = byDir.get(input.workspaceOf(file) ?? NO_WORKSPACE);
    if (!reportable || isTestkitFile(file) || shared?.kind !== "shared" || shared.wire === true) {
      return [];
    }
    return Array.flatMap(exports, ({ name, type, from }) => {
      const declared = { file, name };
      const consumer =
        type || from !== undefined || unused.has(keyOf(declared))
          ? undefined
          : soleConsumer(declared);
      return consumer !== undefined && consumer.dir !== shared.dir && input.movable(file).has(name)
        ? [{ file, name, shared, consumer }]
        : [];
    });
  });
}

export function sharedSingleConsumerDetail(found: SharedSingleConsumer): string {
  const { file, name, shared, consumer } = found;
  return `${file} exports ${name}, which ${consumer.name} (${consumer.kind}) alone uses; move it from shared package ${shared.name} into ${consumer.name}`;
}
