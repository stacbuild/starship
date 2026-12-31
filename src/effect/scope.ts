import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { Array, Function, Option, Predicate, Record, Schema, String } from "effect";
import type { AstNode, RuleListener } from "./rule.ts";
import { propertyName, TEST_FILE_PATTERN, unwrapTypes } from "./rule.ts";

const EffectWorkspace = Schema.Struct({
  name: Schema.String,
  dir: Schema.String,
  kind: Schema.String,
  db: Schema.optionalKey(Schema.String),
  wire: Schema.optionalKey(Schema.Boolean),
  uiServerPaths: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  vendorParsers: Schema.optionalKey(Schema.Boolean),
});

export type EffectWorkspace = typeof EffectWorkspace.Type;

const ScopeOptions = Schema.Struct({
  root: Schema.String,
  workspaces: Schema.Array(EffectWorkspace),
  hosts: Schema.String.pipe(Schema.Array, Schema.optionalKey),
  deterministicKinds: Schema.String.pipe(Schema.Array, Schema.optionalKey),
});

export type ScopeOptions = typeof ScopeOptions.Type;

export const SCOPE_OPTION_SCHEMA = {
  type: "object",
  properties: {
    root: { type: "string" },
    workspaces: { type: "array", items: { type: "object" } },
    hosts: { type: "array", items: { type: "string" } },
    deterministicKinds: { type: "array", items: { type: "string" } },
  },
  additionalProperties: false,
};

const TESTKIT_FILE_PATTERN = /\.testkit\.(?:[cm]?[jt]s|[jt]sx)$/i;

export function isTestOrTestkit(filename: string): boolean {
  return TEST_FILE_PATTERN.test(filename) || TESTKIT_FILE_PATTERN.test(filename);
}

const PAGE_SCRIPT_FILE_PATTERN = /\.page-script\.(?:ts|mts|cts)$/i;

export function isPageScriptFile(filename: string): boolean {
  return PAGE_SCRIPT_FILE_PATTERN.test(filename);
}

export const DEFAULT_DETERMINISTIC_KINDS: ReadonlyArray<string> = ["domain", "shared"];

const decodeScope = Schema.decodeUnknownOption(ScopeOptions);

const decoded = new WeakMap<object, ScopeOptions | undefined>();

const canonicalDirs = new Map<string, string>();

function canonicalDir(dir: string): string {
  const cached = canonicalDirs.get(dir);
  if (cached !== undefined) {
    return cached;
  }
  let canonical: string;
  try {
    canonical = realpathSync(dir);
  } catch {
    const parent = dirname(dir);
    canonical = parent === dir ? dir : join(canonicalDir(parent), basename(dir));
  }
  canonicalDirs.set(dir, canonical);
  return canonical;
}

function scopeOptions(options: ReadonlyArray<unknown> | undefined): ScopeOptions | undefined {
  const first = options?.[0];
  if (!Predicate.isObject(first)) {
    return undefined;
  }
  if (!decoded.has(first)) {
    decoded.set(first, Option.getOrUndefined(decodeScope(first)));
  }
  return decoded.get(first);
}

function rootRelative(scope: ScopeOptions, filename: string): string | undefined {
  if (filename.length === 0 || filename === "<input>") {
    return undefined;
  }
  const absolute = resolve(filename);
  const rel = String.replaceAll(
    "\\",
    "/",
  )(
    relative(
      canonicalDir(resolve(scope.root)),
      join(canonicalDir(dirname(absolute)), basename(absolute)),
    ),
  );
  return rel === ".." || String.startsWith("../")(rel) || isAbsolute(rel) ? undefined : rel;
}

const workspaceOf: {
  (filename: string): (scope: ScopeOptions) => EffectWorkspace | undefined;
  (scope: ScopeOptions, filename: string): EffectWorkspace | undefined;
} = Function.dual(2, (scope: ScopeOptions, filename: string): EffectWorkspace | undefined => {
  const rel = rootRelative(scope, filename);
  if (rel === undefined) {
    return undefined;
  }
  let best: EffectWorkspace | undefined;
  for (const workspace of scope.workspaces) {
    const inside =
      workspace.dir === "." || rel === workspace.dir || String.startsWith(`${workspace.dir}/`)(rel);
    if (inside && (best === undefined || depth(workspace.dir) > depth(best.dir))) {
      best = workspace;
    }
  }
  return best;
});

function depth(dir: string): number {
  return dir === "." ? 0 : dir.length;
}

export type ScopedFile = {
  readonly scope: ScopeOptions;
  readonly workspace: EffectWorkspace;
};

export const scopedWorkspace: {
  (filename: string): (options: ReadonlyArray<unknown> | undefined) => ScopedFile | undefined;
  (options: ReadonlyArray<unknown> | undefined, filename: string): ScopedFile | undefined;
} = Function.dual(
  2,
  (options: ReadonlyArray<unknown> | undefined, filename: string): ScopedFile | undefined => {
    const scope = scopeOptions(options);
    const workspace = scope === undefined ? undefined : workspaceOf(scope, filename);
    return scope === undefined || workspace === undefined ? undefined : { scope, workspace };
  },
);

function isHost({ scope, workspace }: ScopedFile): boolean {
  return (scope.hosts ?? []).includes(workspace.name);
}

export function describeWorkspace({ workspace }: ScopedFile): string {
  return `${workspace.name} (${workspace.kind})`;
}

export function describePureCore(file: ScopedFile): string {
  const workspace = describeWorkspace(file);
  switch (file.workspace.kind) {
    case "domain":
      return `The domain core of ${workspace}`;
    case "vendor":
      return `src/parsers/** of ${workspace}`;
    default:
      return workspace;
  }
}

export function mayDeclareHttpApi({ scope, workspace }: ScopedFile): boolean {
  return (
    workspace.kind === "shared" &&
    (workspace.wire === true || !Array.some(scope.workspaces, ({ wire }) => wire === true))
  );
}

export const scopedProductionFile: {
  (filename: string): (options: ReadonlyArray<unknown> | undefined) => ScopedFile | undefined;
  (options: ReadonlyArray<unknown> | undefined, filename: string): ScopedFile | undefined;
} = Function.dual(
  2,
  (options: ReadonlyArray<unknown> | undefined, filename: string): ScopedFile | undefined => {
    const file = isTestOrTestkit(filename) ? undefined : scopedWorkspace(options, filename);
    return file === undefined || file.workspace.kind === "tooling" || isHost(file)
      ? undefined
      : file;
  },
);

function pathSegments(path: string): ReadonlyArray<string> {
  return Array.filter(
    String.split(String.replaceAll("\\", "/")(path), "/"),
    (segment) => segment !== "" && segment !== ".",
  );
}

const GLOB_SPECIAL = /[.+^${}()|[\]\\*?]/;

function matchesSegment(pattern: string, segment: string): boolean {
  let source = "";
  for (const char of pattern) {
    source +=
      char === "*" ? "[^/]*" : char === "?" ? "[^/]" : GLOB_SPECIAL.test(char) ? `\\${char}` : char;
  }
  return new RegExp(`^${source}$`).test(segment);
}

function startsWithSegments(pattern: ReadonlyArray<string>, path: ReadonlyArray<string>): boolean {
  const [head, ...rest] = pattern;
  if (head === undefined) {
    return true;
  }
  const [first, ...tail] = path;
  if (head === "**") {
    return (
      startsWithSegments(rest, path) || (first !== undefined && startsWithSegments(pattern, tail))
    );
  }
  return first !== undefined && matchesSegment(head, first) && startsWithSegments(rest, tail);
}

const workspaceSegments: {
  (filename: string): (file: ScopedFile) => ReadonlyArray<string> | undefined;
  (file: ScopedFile, filename: string): ReadonlyArray<string> | undefined;
} = Function.dual(
  2,
  ({ scope, workspace }: ScopedFile, filename: string): ReadonlyArray<string> | undefined => {
    const rel = rootRelative(scope, filename);
    return rel === undefined
      ? undefined
      : pathSegments(rel).slice(pathSegments(workspace.dir).length);
  },
);

export const isUiServerFile: {
  (filename: string): (file: ScopedFile) => boolean;
  (file: ScopedFile, filename: string): boolean;
} = Function.dual(2, (file: ScopedFile, filename: string): boolean => {
  const segments = workspaceSegments(file, filename);
  return (
    segments !== undefined &&
    file.workspace.kind === "ui" &&
    Array.some(file.workspace.uiServerPaths ?? [], (path) =>
      startsWithSegments(pathSegments(path), segments),
    )
  );
});

const ADAPTER_PATH = /^src\/(?:repo|http)\//;

const WIRING_PATH = /^src\/(?:index|live)\.[^/]+$/;

const LIVE_PATH = /^src\/live\.[^/]+$/;

const PACKAGE_CONFIG_PATH = /^[^/]+\.config\.[^/]+$/;

const PURE_CORE_EXEMPTIONS: ReadonlyMap<string, ReadonlyArray<RegExp>> = new Map([
  ["domain", [ADAPTER_PATH, PACKAGE_CONFIG_PATH]],
  ["shared", [PACKAGE_CONFIG_PATH]],
]);

const PARSER_PATH = /^src\/parsers\//;

function isPurePath({ kind, vendorParsers }: EffectWorkspace, path: string): boolean {
  const exempt = PURE_CORE_EXEMPTIONS.get(kind);
  return exempt === undefined
    ? kind === "vendor" && vendorParsers === true && PARSER_PATH.test(path)
    : !Array.some(exempt, (pattern) => pattern.test(path));
}

export const productionPath: {
  (filename: string): (file: ScopedFile) => string | undefined;
  (file: ScopedFile, filename: string): string | undefined;
} = Function.dual(2, (file: ScopedFile, filename: string): string | undefined => {
  const segments = isTestOrTestkit(filename) ? undefined : workspaceSegments(file, filename);
  return segments === undefined ? undefined : Array.join(segments, "/");
});

export const isWiringFile: {
  (filename: string): (file: ScopedFile) => boolean;
  (file: ScopedFile, filename: string): boolean;
} = Function.dual(2, (file: ScopedFile, filename: string): boolean =>
  WIRING_PATH.test(productionPath(file, filename) ?? ""),
);

export const pureCoreFile: {
  (filename: string): (options: ReadonlyArray<unknown> | undefined) => ScopedFile | undefined;
  (options: ReadonlyArray<unknown> | undefined, filename: string): ScopedFile | undefined;
} = Function.dual(
  2,
  (options: ReadonlyArray<unknown> | undefined, filename: string): ScopedFile | undefined => {
    const file = scopedWorkspace(options, filename);
    const path = file === undefined ? undefined : productionPath(file, filename);
    return file !== undefined && path !== undefined && isPurePath(file.workspace, path)
      ? file
      : undefined;
  },
);

export const pureImportsFile: {
  (filename: string): (options: ReadonlyArray<unknown> | undefined) => ScopedFile | undefined;
  (options: ReadonlyArray<unknown> | undefined, filename: string): ScopedFile | undefined;
} = Function.dual(
  2,
  (options: ReadonlyArray<unknown> | undefined, filename: string): ScopedFile | undefined => {
    const file = pureCoreFile(options, filename);
    return file?.workspace.kind === "domain" && LIVE_PATH.test(productionPath(file, filename) ?? "")
      ? undefined
      : file;
  },
);

export const forbidsAmbient: {
  (workspace: EffectWorkspace): (scope: ScopeOptions) => boolean;
  (scope: ScopeOptions, workspace: EffectWorkspace): boolean;
} = Function.dual(
  2,
  (scope: ScopeOptions, workspace: EffectWorkspace): boolean =>
    (scope.deterministicKinds ?? DEFAULT_DETERMINISTIC_KINDS).includes(workspace.kind) ||
    workspace.kind === "vendor" ||
    (workspace.kind === "platform" && !(scope.hosts ?? []).includes(workspace.name)),
);

export function clearScopeCache(): void {
  canonicalDirs.clear();
}

type LoadedName = {
  readonly node: AstNode;
  readonly name: string | undefined;
  readonly local: string | undefined;
};

type ModuleLoad = {
  readonly node: AstNode;
  readonly source: string;
  readonly names: ReadonlyArray<LoadedName> | undefined;
};

export function isAstNode(value: unknown): value is AstNode {
  return Predicate.isObject(value) && "type" in value && typeof value.type === "string";
}

export const FUNCTION_NODES: ReadonlySet<string> = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

export const childNodes: {
  (skip: (key: string) => boolean): (node: AstNode) => ReadonlyArray<AstNode>;
  (node: AstNode, skip: (key: string) => boolean): ReadonlyArray<AstNode>;
} = Function.dual(2, (node: AstNode, skip: (key: string) => boolean): ReadonlyArray<AstNode> => {
  const fields: Readonly<Record<string, unknown>> = node;
  return Array.flatMap(Record.toEntries(fields), ([key, value]) => {
    if (key === "parent" || skip(key)) {
      return [];
    }
    const items: ReadonlyArray<unknown> = Array.isArray(value) ? value : [value];
    return Array.filter(items, isAstNode);
  });
});

export type SyntaxNode = AstNode & {
  readonly argument?: AstNode | null;
  readonly param?: AstNode | null;
  readonly declaration?: AstNode | null;
  readonly moduleReference?: AstNode | null;
  readonly declare?: boolean;
};

export function unwrapExpression(node: AstNode | null | undefined): AstNode | undefined {
  let current = unwrapTypes(node);
  while (
    current?.type === "ChainExpression" ||
    current?.type === "TSTypeAssertion" ||
    current?.type === "TSInstantiationExpression"
  ) {
    current = unwrapTypes(current.expression);
  }
  return current;
}

function requiredModule(node: AstNode): string | undefined {
  const [source] = node.arguments ?? [];
  return node.callee?.type === "Identifier" &&
    node.callee.name === "require" &&
    source?.type === "Literal"
    ? propertyName(source)
    : undefined;
}

function dynamicSource(node: AstNode | undefined): string | undefined {
  if (node?.type === "ImportExpression") {
    return node.source?.type === "Literal" ? propertyName(node.source) : undefined;
  }
  return node?.type === "CallExpression" ? requiredModule(node) : undefined;
}

function awaited(node: AstNode | null | undefined): AstNode | undefined {
  const inner: SyntaxNode | undefined = unwrapExpression(node);
  return inner?.type === "AwaitExpression" ? unwrapExpression(inner.argument) : inner;
}

function loadedNames(node: AstNode, exported: boolean): ReadonlyArray<LoadedName> {
  return Array.flatMap(node.specifiers ?? [], (specifier) => {
    if (specifier === null || specifier.importKind === "type" || specifier.exportKind === "type") {
      return [];
    }
    const local = specifier.local?.name;
    if (specifier.type === "ImportNamespaceSpecifier") {
      return [{ node: specifier, name: undefined, local }];
    }
    if (specifier.type === "ImportDefaultSpecifier") {
      return [{ node: specifier, name: "default", local }];
    }
    return [
      {
        node: specifier,
        name: propertyName(exported ? specifier.local : specifier.imported),
        local: exported ? undefined : local,
      },
    ];
  });
}

function destructuredNames(pattern: AstNode): ReadonlyArray<LoadedName> | undefined {
  const properties = Array.flatMap(pattern.properties ?? [], (property) =>
    property === null
      ? []
      : [
          {
            node: property,
            name:
              property.type === "Property" && property.computed !== true
                ? propertyName(property.key)
                : undefined,
            local: undefined,
          },
        ],
  );
  return pattern.type === "ObjectPattern" &&
    Array.every(properties, ({ name }) => name !== undefined)
    ? properties
    : undefined;
}

type ModuleLoadListeners = {
  readonly ImportDeclaration: RuleListener;
  readonly ExportNamedDeclaration: RuleListener;
  readonly ExportAllDeclaration: RuleListener;
  readonly TSImportEqualsDeclaration: RuleListener;
  readonly VariableDeclarator: RuleListener;
  readonly ImportExpression: RuleListener;
  readonly CallExpression: RuleListener;
};

export function moduleLoadListeners(check: (load: ModuleLoad) => void): ModuleLoadListeners {
  const destructured = new Set<AstNode>();
  const checkStatic = (node: AstNode, exported: boolean): void => {
    const source = propertyName(node.source);
    const names = loadedNames(node, exported);
    const typeOnly =
      node.importKind === "type" ||
      node.exportKind === "type" ||
      (names.length === 0 && (node.specifiers ?? []).length > 0);
    if (source !== undefined && !typeOnly) {
      check({ node, source, names });
    }
  };
  const checkDynamic = (node: AstNode): void => {
    const source = destructured.has(node) ? undefined : dynamicSource(node);
    if (source !== undefined) {
      check({ node, source, names: undefined });
    }
  };
  return {
    ImportDeclaration(node) {
      checkStatic(node, false);
    },
    ExportNamedDeclaration(node) {
      checkStatic(node, true);
    },
    ExportAllDeclaration(node) {
      const source = propertyName(node.source);
      if (source !== undefined && node.exportKind !== "type") {
        check({ node, source, names: undefined });
      }
    },
    TSImportEqualsDeclaration(node: SyntaxNode) {
      const reference = node.moduleReference;
      const source =
        reference?.type === "TSExternalModuleReference"
          ? propertyName(reference.expression)
          : undefined;
      if (source !== undefined && node.importKind !== "type") {
        check({ node, source, names: undefined });
      }
    },
    VariableDeclarator(node) {
      const load = awaited(node.init);
      const source = dynamicSource(load);
      const names =
        node.id === undefined || node.id === null ? undefined : destructuredNames(node.id);
      if (load !== undefined && source !== undefined && names !== undefined) {
        destructured.add(load);
        check({ node: load, source, names });
      }
    },
    ImportExpression: checkDynamic,
    CallExpression: checkDynamic,
  };
}
