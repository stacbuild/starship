import { Array, Function, Option } from "effect";
import type { Declaration } from "./lexical.ts";
import { runtimeChildren, SCOPE_NODES, scopeDeclarations, valueNode } from "./lexical.ts";
import type { AstNode } from "./rule.ts";
import { propertyName } from "./rule.ts";
import type { SyntaxNode } from "./scope.ts";
import { FUNCTION_NODES, unwrapExpression } from "./scope.ts";

export type Frame = {
  readonly node: AstNode;
  readonly outer: Frame | undefined;
};

export type Binding = Declaration & {
  readonly scope: BindingScope;
  readonly module: boolean;
};

export type BindingScope = {
  readonly names: ReadonlyMap<string, Binding>;
  readonly outer: BindingScope | undefined;
  readonly frame: Frame;
};

const MODULE_SCOPES: ReadonlySet<string> = new Set(["Program", "TSModuleBlock"]);

const FIELD_NODES: ReadonlySet<string> = new Set(["PropertyDefinition", "AccessorProperty"]);

export function isModuleFrame(frame: Frame): boolean {
  return frame.outer === undefined;
}

function opensFrame(node: AstNode): boolean {
  return FUNCTION_NODES.has(node.type) || (FIELD_NODES.has(node.type) && node.static !== true);
}

function bindingScope(
  node: AstNode,
  outer: BindingScope | undefined,
  frame: Frame,
  declares: boolean,
): BindingScope {
  const names = new Map<string, Binding>();
  const scope: BindingScope = { names, outer, frame };
  for (const declaration of declares ? scopeDeclarations(node) : []) {
    names.set(declaration.name, {
      ...declaration,
      scope,
      module: isModuleFrame(frame) && MODULE_SCOPES.has(node.type),
    });
  }
  return scope;
}

export const walkScopes: {
  (visit: (node: AstNode, scope: BindingScope) => void): (program: AstNode) => void;
  (program: AstNode, visit: (node: AstNode, scope: BindingScope) => void): void;
} = Function.dual(
  2,
  (program: AstNode, visit: (node: AstNode, scope: BindingScope) => void): void => {
    const walk = (node: AstNode, outer: BindingScope): void => {
      const frame = opensFrame(node) ? { node, outer: outer.frame } : outer.frame;
      const declares = SCOPE_NODES.has(node.type);
      const scope =
        declares || frame !== outer.frame ? bindingScope(node, outer, frame, declares) : outer;
      visit(node, scope);
      for (const child of runtimeChildren(node)) {
        walk(child, scope);
      }
    };
    const root = bindingScope(program, undefined, { node: program, outer: undefined }, true);
    visit(program, root);
    for (const child of runtimeChildren(program)) {
      walk(child, root);
    }
  },
);

export const lookup: {
  (name: string): (scope: BindingScope) => Binding | undefined;
  (scope: BindingScope, name: string): Binding | undefined;
} = Function.dual(2, (scope: BindingScope, name: string): Binding | undefined => {
  let current: BindingScope | undefined = scope;
  while (current !== undefined) {
    const found = current.names.get(name);
    if (found !== undefined) {
      return found;
    }
    current = current.outer;
  }
  return undefined;
});

export type Reference = {
  readonly root: string;
  readonly binding: Binding | undefined;
  readonly path: ReadonlyArray<string | undefined>;
};

export const memberName = (node: AstNode): string | undefined =>
  node.computed === true
    ? propertyName(node.property?.type === "Literal" ? node.property : undefined)
    : node.property?.type === "PrivateIdentifier"
      ? `#${node.property.name ?? ""}`
      : propertyName(node.property);

const writtenReference: {
  (scope: BindingScope): (node: AstNode | null | undefined) => Reference | undefined;
  (node: AstNode | null | undefined, scope: BindingScope): Reference | undefined;
} = Function.dual(
  2,
  (node: AstNode | null | undefined, scope: BindingScope): Reference | undefined => {
    const inner = unwrapExpression(node);
    if (inner?.type === "ThisExpression") {
      return { root: "this", binding: undefined, path: [] };
    }
    if (inner?.type === "Identifier") {
      const root = inner.name ?? "";
      return { root, binding: lookup(scope, root), path: [] };
    }
    if (inner?.type !== "MemberExpression") {
      return undefined;
    }
    const object = writtenReference(inner.object, scope);
    return object === undefined
      ? undefined
      : { ...object, path: [...object.path, memberName(inner)] };
  },
);

export const constInitializer = (binding: Binding): AstNode | undefined =>
  binding.kind === "const" && binding.node.id === binding.pattern
    ? unwrapExpression(binding.node.init)
    : undefined;

export const reference: {
  (scope: BindingScope): (node: AstNode | null | undefined) => Reference | undefined;
  (node: AstNode | null | undefined, scope: BindingScope): Reference | undefined;
} = Function.dual(
  2,
  (node: AstNode | null | undefined, scope: BindingScope): Reference | undefined => {
    let current = writtenReference(node, scope);
    const seen = new Set<Binding>();
    while (current?.binding !== undefined && !seen.has(current.binding)) {
      const { binding, path } = current;
      seen.add(binding);
      const source = writtenReference(constInitializer(binding), binding.scope);
      if (source === undefined || source.root === "this") {
        return current;
      }
      current = { ...source, path: [...source.path, ...path] };
    }
    return current;
  },
);

export type Mutation = {
  readonly node: AstNode;
  readonly target: AstNode;
  readonly method: string | undefined;
};

const MUTATING_METHODS: ReadonlySet<string> = new Set([
  "set",
  "add",
  "delete",
  "clear",
  "push",
  "pop",
  "splice",
  "shift",
  "unshift",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
]);

function patternTargets(pattern: SyntaxNode | null | undefined): ReadonlyArray<AstNode> {
  if (pattern === undefined || pattern === null) {
    return [];
  }
  switch (pattern.type) {
    case "ObjectPattern":
    case "ArrayPattern":
      return Array.flatMap(runtimeChildren(pattern), patternTargets);
    case "Property":
      return patternTargets(valueNode(pattern));
    case "RestElement":
      return patternTargets(pattern.argument);
    case "AssignmentPattern":
      return patternTargets(pattern.left);
    default:
      return [pattern];
  }
}

function calledMutation(node: AstNode): ReadonlyArray<Mutation> {
  const callee = unwrapExpression(node.callee);
  const method = callee?.type === "MemberExpression" ? memberName(callee) : undefined;
  const target = callee?.object;
  if (method === undefined || target === undefined || target === null) {
    return [];
  }
  const [assigned] = node.arguments ?? [];
  if (method === "assign" && propertyName(target) === "Object") {
    return assigned === undefined || assigned === null
      ? []
      : [{ node, target: assigned, method: "Object.assign" }];
  }
  return MUTATING_METHODS.has(method) ? [{ node, target, method }] : [];
}

export function mutationsOf(node: SyntaxNode): ReadonlyArray<Mutation> {
  const written = (targets: ReadonlyArray<AstNode>): ReadonlyArray<Mutation> =>
    Array.map(targets, (target) => ({ node, target, method: undefined }));
  switch (node.type) {
    case "AssignmentExpression":
      return written(patternTargets(node.left));
    case "UpdateExpression":
      return written(patternTargets(node.argument));
    case "UnaryExpression":
      return node.operator === "delete" ? written(patternTargets(node.argument)) : [];
    case "ForInStatement":
    case "ForOfStatement":
      return node.left?.type === "VariableDeclaration" ? [] : written(patternTargets(node.left));
    case "CallExpression":
      return calledMutation(node);
    default:
      return [];
  }
}

export const isPropertyWrite: {
  (written: Reference): (mutation: Mutation) => boolean;
  (mutation: Mutation, written: Reference): boolean;
} = Function.dual(
  2,
  ({ method }: Mutation, { path }: Reference): boolean =>
    method === "Object.assign" || (method === undefined && path.length > 0),
);

export const objectMember: {
  (name: string | undefined): (object: AstNode) => AstNode | undefined;
  (object: AstNode, name: string | undefined): AstNode | undefined;
} = Function.dual(2, (object: AstNode, name: string | undefined): AstNode | undefined => {
  const property = Option.getOrUndefined(
    Array.findFirst(
      object.properties ?? [],
      (entry) =>
        entry?.type === "Property" &&
        entry.computed !== true &&
        name !== undefined &&
        propertyName(entry.key) === name,
    ),
  );
  return property === null || property === undefined
    ? undefined
    : (valueNode(property) ?? undefined);
});
