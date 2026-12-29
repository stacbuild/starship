import { readFileSync, statSync } from "node:fs";
import { Array, Function, Option } from "effect";
import { parseSync } from "oxc-parser";
import type { ModuleOptions } from "./module-files.ts";
import { importedFile } from "./module-files.ts";
import type { AstNode } from "./rule.ts";
import { propertyName } from "./rule.ts";
import { childNodes, FUNCTION_NODES, isAstNode, unwrapExpression } from "./scope.ts";

type ImportedName = {
  readonly source: string;
  readonly name: string | undefined;
};

export type Binding = {
  readonly scope: ModuleScope;
  readonly node: AstNode | undefined;
  readonly from: ImportedName | undefined;
};

export type ModuleScope = {
  readonly file: string;
  readonly outer: ModuleScope | undefined;
  readonly values: Map<string, Binding>;
  readonly types: Map<string, Binding>;
};

type Exported = ImportedName | { readonly local: string };

type ModuleSource = {
  readonly scope: ModuleScope;
  readonly exports: ReadonlyMap<string, Exported>;
  readonly stars: ReadonlyArray<string>;
};

type Meaning = "values" | "types";

type Reference = {
  readonly path: ReadonlyArray<string>;
  readonly scope: ModuleScope;
  readonly meaning: Meaning;
};

export type Resolved =
  | { readonly kind: "effect"; readonly name: string }
  | { readonly kind: "global"; readonly name: string }
  | {
      readonly kind: "declared";
      readonly binding: Binding;
      readonly members: ReadonlyArray<string>;
    };

const EFFECT_ENTRY = "effect";

const EFFECT_SUBPATH = /^effect\/(\w+)$/;

export const nodesAt: {
  (key: string): (node: AstNode | undefined) => ReadonlyArray<AstNode>;
  (node: AstNode | undefined, key: string): ReadonlyArray<AstNode>;
} = Function.dual(2, (node: AstNode | undefined, key: string): ReadonlyArray<AstNode> =>
  node === undefined ? [] : childNodes(node, (candidate) => candidate !== key),
);

export const nodeAt: {
  (key: string): (node: AstNode | undefined) => AstNode | undefined;
  (node: AstNode | undefined, key: string): AstNode | undefined;
} = Function.dual(
  2,
  (node: AstNode | undefined, key: string): AstNode | undefined => nodesAt(node, key)[0],
);

function childScope(outer: ModuleScope): ModuleScope {
  return { file: outer.file, outer, values: new Map(), types: new Map() };
}

export function moduleRoot(file: string): ModuleScope {
  return { file, outer: undefined, values: new Map(), types: new Map() };
}

function boundNames(pattern: AstNode | undefined): ReadonlyArray<string> {
  switch (pattern?.type) {
    case "Identifier":
      return pattern.name === undefined ? [] : [pattern.name];
    case "Property":
      return boundNames(nodeAt(pattern, "value"));
    case "RestElement":
      return boundNames(nodeAt(pattern, "argument"));
    case "AssignmentPattern":
      return boundNames(nodeAt(pattern, "left"));
    case "TSParameterProperty":
      return boundNames(nodeAt(pattern, "parameter"));
    case "ObjectPattern":
      return Array.flatMap(nodesAt(pattern, "properties"), boundNames);
    case "ArrayPattern":
      return Array.flatMap(nodesAt(pattern, "elements"), boundNames);
    default:
      return [];
  }
}

function declarePatterns(scope: ModuleScope): (patterns: ReadonlyArray<AstNode>) => void {
  return (patterns) => {
    for (const name of Array.flatMap(patterns, boundNames)) {
      scope.values.set(name, { scope, node: undefined, from: undefined });
    }
  };
}

function declareImports(node: AstNode, scope: ModuleScope): void {
  const source = propertyName(node.source);
  for (const specifier of nodesAt(node, "specifiers")) {
    const local = specifier.local?.name;
    if (local !== undefined && source !== undefined) {
      const name =
        specifier.type === "ImportNamespaceSpecifier"
          ? undefined
          : specifier.type === "ImportDefaultSpecifier"
            ? "default"
            : propertyName(specifier.imported);
      const binding = { scope, node: undefined, from: { source, name } };
      scope.values.set(local, binding);
      scope.types.set(local, binding);
    }
  }
}

function declareStatement(statement: AstNode, scope: ModuleScope): void {
  const name = statement.id?.type === "Identifier" ? statement.id.name : undefined;
  const binding = { scope, node: statement, from: undefined };
  switch (statement.type) {
    case "ExportNamedDeclaration":
    case "ExportDefaultDeclaration": {
      const declaration = nodeAt(statement, "declaration");
      if (declaration !== undefined) {
        declareStatement(declaration, scope);
      }
      return;
    }
    case "ImportDeclaration":
      declareImports(statement, scope);
      return;
    case "VariableDeclaration":
      for (const declarator of statement.declarations ?? []) {
        if (declarator.id?.type === "Identifier" && declarator.id.name !== undefined) {
          const node = statement.kind === "const" ? unwrapExpression(declarator.init) : undefined;
          scope.values.set(declarator.id.name, { scope, node, from: undefined });
        } else {
          declarePatterns(scope)(
            declarator.id === null || declarator.id === undefined ? [] : [declarator.id],
          );
        }
      }
      return;
    case "ClassDeclaration":
      if (name !== undefined) {
        scope.values.set(name, binding);
        scope.types.set(name, binding);
      }
      return;
    case "FunctionDeclaration":
    case "TSEnumDeclaration":
    case "TSModuleDeclaration":
      if (name !== undefined) {
        scope.values.set(name, binding);
      }
      return;
    case "TSTypeAliasDeclaration":
    case "TSInterfaceDeclaration":
      if (name !== undefined) {
        scope.types.set(name, binding);
      }
      return;
    default:
      return;
  }
}

function declareStatements(scope: ModuleScope): (statements: ReadonlyArray<AstNode>) => void {
  return (statements) => {
    for (const statement of statements) {
      declareStatement(statement, scope);
    }
  };
}

function exportedNames(statement: AstNode): ReadonlyArray<readonly [string, Exported]> {
  const source = propertyName(statement.source);
  if (statement.type === "ExportDefaultDeclaration") {
    const declaration = nodeAt(statement, "declaration");
    const local = propertyName(declaration?.id) ?? propertyName(declaration);
    return local === undefined ? [] : [["default", { local }]];
  }
  if (statement.type === "ExportAllDeclaration") {
    const name = propertyName(nodeAt(statement, "exported"));
    return name === undefined || source === undefined ? [] : [[name, { source, name: undefined }]];
  }
  if (statement.type !== "ExportNamedDeclaration") {
    return [];
  }
  const declaration = nodeAt(statement, "declaration");
  const declared = [
    ...boundNames(nodeAt(declaration, "id")),
    ...Array.flatMap(declaration?.declarations ?? [], (declarator) =>
      boundNames(nodeAt(declarator, "id")),
    ),
  ];
  return [
    ...Array.map(declared, (local): readonly [string, Exported] => [local, { local }]),
    ...Array.flatMap(
      nodesAt(statement, "specifiers"),
      (specifier): ReadonlyArray<readonly [string, Exported]> => {
        const local = propertyName(specifier.local);
        const exported = propertyName(nodeAt(specifier, "exported"));
        return local === undefined || exported === undefined
          ? []
          : [[exported, source === undefined ? { local } : { source, name: local }]];
      },
    ),
  ];
}

function moduleSource(file: string, program: AstNode): ModuleSource {
  const scope = moduleRoot(file);
  const statements = nodesAt(program, "body");
  declareStatements(scope)(statements);
  return {
    scope,
    exports: new Map(Array.flatMap(statements, exportedNames)),
    stars: Array.flatMap(statements, (statement) => {
      const source = propertyName(statement.source);
      return statement.type === "ExportAllDeclaration" &&
        nodeAt(statement, "exported") === undefined &&
        source !== undefined
        ? [source]
        : [];
    }),
  };
}

type KnownModule = { readonly stamp: string; readonly source: ModuleSource | undefined };

const knownModules = new Map<string, KnownModule>();

function readModule(file: string): ModuleSource | undefined {
  try {
    const program: unknown = parseSync(file, readFileSync(file, "utf8"), {
      preserveParens: false,
    }).program;
    return isAstNode(program) ? moduleSource(file, program) : undefined;
  } catch {
    return undefined;
  }
}

function moduleAt(file: string): ModuleSource | undefined {
  const stats = statSync(file, { throwIfNoEntry: false });
  if (stats === undefined) {
    return undefined;
  }
  const stamp = `${stats.mtimeMs}:${stats.size}`;
  const known = knownModules.get(file);
  if (known?.stamp === stamp) {
    return known.source;
  }
  const source = readModule(file);
  knownModules.set(file, { stamp, source });
  return source;
}

export function namePath(node: AstNode | undefined): ReadonlyArray<string> | undefined {
  const inner = unwrapExpression(node);
  switch (inner?.type) {
    case "Identifier":
      return inner.name === undefined ? undefined : [inner.name];
    case "MemberExpression":
    case "TSQualifiedName": {
      const qualified = inner.type === "TSQualifiedName";
      const object = namePath(nodeAt(inner, qualified ? "left" : "object"));
      const member = nodeAt(inner, qualified ? "right" : "property");
      const name =
        inner.computed === true && member?.type === "Identifier" ? undefined : propertyName(member);
      return object === undefined || name === undefined ? undefined : [...object, name];
    }
    default:
      return undefined;
  }
}

export function lookup({ path, scope, meaning }: Reference): Binding | undefined {
  const [name = ""] = path;
  let current: ModuleScope | undefined = scope;
  while (current !== undefined) {
    const found = current[meaning].get(name);
    if (found !== undefined) {
      return found;
    }
    current = current.outer;
  }
  return undefined;
}

function effectName(
  { source, name }: ImportedName,
  members: ReadonlyArray<string>,
): string | undefined {
  const module = source === EFFECT_ENTRY ? "" : EFFECT_SUBPATH.exec(source)?.[1];
  return module === undefined
    ? undefined
    : Array.join(
        Array.filter([module, name ?? "", ...members], (part) => part !== ""),
        ".",
      );
}

export type Resolve = (reference: Reference) => Resolved | undefined;

export function moduleResolver(options: ModuleOptions | undefined): Resolve {
  const exportOf = (
    file: string,
    name: string,
    rest: Omit<Reference, "scope">,
    seen: ReadonlySet<string>,
  ): Resolved | undefined => {
    const key = `${file}\0${name}`;
    const module = seen.has(key) ? undefined : moduleAt(file);
    if (module === undefined) {
      return undefined;
    }
    const visited = new Set([...seen, key]);
    const exported = module.exports.get(name);
    if (exported === undefined) {
      for (const source of module.stars) {
        const found = follow({ source, name }, { ...rest, scope: module.scope }, visited);
        if (found !== undefined) {
          return found;
        }
      }
      return undefined;
    }
    return "local" in exported
      ? resolveIn({ ...rest, path: [exported.local, ...rest.path], scope: module.scope }, visited)
      : follow(exported, { ...rest, scope: module.scope }, visited);
  };

  const follow = (
    from: ImportedName,
    { path, scope, meaning }: Reference,
    seen: ReadonlySet<string>,
  ): Resolved | undefined => {
    const effect = effectName(from, path);
    if (effect !== undefined) {
      return { kind: "effect", name: effect };
    }
    const [name, ...members] = from.name === undefined ? path : [from.name, ...path];
    const file = importedFile({ options, fromFile: scope.file, specifier: from.source });
    return file === undefined || name === undefined
      ? undefined
      : exportOf(file, name, { path: members, meaning }, seen);
  };

  const resolveIn = (reference: Reference, seen: ReadonlySet<string>): Resolved | undefined => {
    const members = reference.path.slice(1);
    const binding = lookup(reference);
    if (binding === undefined) {
      return { kind: "global", name: Array.join(reference.path, ".") };
    }
    return binding.from === undefined
      ? { kind: "declared", binding, members }
      : follow(binding.from, { ...reference, path: members, scope: binding.scope }, seen);
  };

  return (reference) => resolveIn(reference, new Set());
}

const SCOPED_BODIES: ReadonlySet<string> = new Set([
  ...FUNCTION_NODES,
  "BlockStatement",
  "StaticBlock",
  "TSModuleBlock",
  "SwitchStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "CatchClause",
  "ClassExpression",
]);

function declareOwn(node: AstNode, scope: ModuleScope): void {
  const declare = declareStatements(scope);
  declarePatterns(scope)([
    ...nodesAt(node, "params"),
    ...Option.toArray(Option.fromNullishOr(nodeAt(node, "param"))),
  ]);
  declare(nodesAt(node, "body"));
  declare(Array.flatMap(nodesAt(node, "cases"), (branch) => nodesAt(branch, "consequent")));
  declare(
    Array.filter(
      [nodeAt(node, "init"), nodeAt(node, "left")],
      (declaration) => declaration !== undefined,
    ),
  );
}

export type Sited = {
  readonly node: AstNode;
  readonly scope: ModuleScope;
};

type Visit = (sited: Sited, owner: AstNode | undefined) => void;

export const walkScopes: {
  (scope: ModuleScope, visit: Visit): (program: AstNode) => void;
  (program: AstNode, scope: ModuleScope, visit: Visit): void;
} = Function.dual(3, (program: AstNode, scope: ModuleScope, visit: Visit): void => {
  const walk = (node: AstNode, outer: ModuleScope, owner: AstNode | undefined): void => {
    const own = SCOPED_BODIES.has(node.type) ? childScope(outer) : outer;
    if (own !== outer) {
      declareOwn(node, own);
    }
    visit({ node, scope: own }, owner);
    const inner = FUNCTION_NODES.has(node.type) ? node : owner;
    for (const child of childNodes(node, () => false)) {
      walk(child, own, inner);
    }
  };
  declareStatements(scope)(nodesAt(program, "body"));
  walk(program, scope, undefined);
});
