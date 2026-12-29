import { Array, Function, Option } from "effect";
import type { AstNode } from "./ast.ts";
import { memberName, propertyName, stringLiteralValue, unwrapTypeWrappers } from "./ast.ts";
import { walkAst } from "./branches.ts";
import { inTypeContext, isBinding, isReference, scopeNames } from "./bindings.ts";
import { GLOBAL_OBJECTS } from "./io-modules.ts";

type GlobalReference = {
  readonly node: AstNode;
  readonly name: string;
};

type Found = {
  readonly node: AstNode;
  readonly path: ReadonlyArray<string>;
};

type Candidate = GlobalReference & {
  readonly root: string;
  readonly chain: ReadonlyArray<AstNode>;
};

const BUNDLED_MEMBER = "process.env";

function pathOf(expression: AstNode | null | undefined): ReadonlyArray<string> | undefined {
  const node = unwrapTypeWrappers(expression);
  if (node?.type === "Identifier") {
    return node.name === undefined ? undefined : [node.name];
  }
  const owner = node?.type === "MemberExpression" ? pathOf(node.object) : undefined;
  const member = node === undefined ? undefined : memberName(node);
  return owner === undefined || member === undefined ? undefined : [...owner, member];
}

function destructured(
  target: AstNode | null | undefined,
  path: ReadonlyArray<string>,
): ReadonlyArray<Found> {
  const pattern = target?.type === "AssignmentPattern" ? target.left : target;
  if (pattern?.type !== "ObjectPattern") {
    return [];
  }
  return Array.flatMap(pattern.properties ?? [], (property) => {
    const key =
      property?.type !== "Property"
        ? undefined
        : property.computed === true
          ? stringLiteralValue(property.key)
          : propertyName(property.key);
    if (property === null || key === undefined) {
      return [];
    }
    const next = [...path, key];
    const value = typeof property.value === "object" ? property.value : undefined;
    return [{ node: property, path: next }, ...destructured(value, next)];
  });
}

function destructuredFrom(
  pattern: AstNode | null | undefined,
  source: AstNode | null | undefined,
): ReadonlyArray<Found> {
  const path = pathOf(source);
  return path === undefined ? [] : destructured(pattern, path);
}

function referencesAt(node: AstNode, ancestors: ReadonlyArray<AstNode>): ReadonlyArray<Found> {
  const parent = ancestors.at(-1);
  const parentPath = pathOf(parent);
  if (
    (parent?.type === "UnaryExpression" && parent.operator === "typeof") ||
    (parentPath !== undefined && Array.join(parentPath, ".") === BUNDLED_MEMBER)
  ) {
    return [];
  }
  switch (node.type) {
    case "Identifier":
      return node.name === undefined || isBinding(node, ancestors) || !isReference(node, ancestors)
        ? []
        : [{ node, path: [node.name] }];
    case "MemberExpression": {
      const path = pathOf(node);
      return path === undefined ? [] : [{ node, path }];
    }
    case "VariableDeclarator":
      return destructuredFrom(node.id, node.init);
    case "AssignmentExpression":
      return destructuredFrom(node.left, node.right);
    default:
      return [];
  }
}

function watchedName(
  path: ReadonlyArray<string>,
  watched: ReadonlySet<string>,
): string | undefined {
  const start = Option.getOrElse(
    Array.findFirstIndex(path, (part) => !GLOBAL_OBJECTS.has(part) || watched.has(part)),
    () => -1,
  );
  const name = Array.join(path.slice(start), ".");
  return start !== -1 && watched.has(name) ? name : undefined;
}

export const globalReferences: {
  (watched: ReadonlySet<string>): (program: AstNode) => ReadonlyArray<GlobalReference>;
  (program: AstNode, watched: ReadonlySet<string>): ReadonlyArray<GlobalReference>;
} = Function.dual(
  2,
  (program: AstNode, watched: ReadonlySet<string>): ReadonlyArray<GlobalReference> => {
    const names = scopeNames();
    const candidates: Array<Candidate> = [];
    walkAst(program, (node, ancestors) => {
      names.declare(node, ancestors);
      if (inTypeContext(ancestors)) {
        return;
      }
      for (const { node: at, path } of referencesAt(node, ancestors)) {
        const name = watchedName(path, watched);
        const [root] = path;
        if (name !== undefined && root !== undefined) {
          candidates.push({ node: at, name, root, chain: [...ancestors] });
        }
      }
    });
    return Array.flatMap(candidates, ({ node, name, root, chain }) =>
      names.shadows(root, chain) ? [] : [{ node, name }],
    );
  },
);
