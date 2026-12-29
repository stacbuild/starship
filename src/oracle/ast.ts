import { Array, Function, Record } from "effect";
export type AstNode = {
  readonly type: string;
  readonly start?: number;
  readonly end?: number;
  readonly parent?: AstNode | null;
  readonly name?: string;
  readonly value?: AstNode | string | number | boolean | bigint | null;
  readonly raw?: string;
  readonly operator?: string;
  readonly computed?: boolean;
  readonly async?: boolean;
  readonly static?: boolean;
  readonly optional?: boolean;
  readonly method?: boolean;
  readonly shorthand?: boolean;
  readonly kind?: string;
  readonly importKind?: string;
  readonly exportKind?: string;
  readonly object?: AstNode | null;
  readonly property?: AstNode | null;
  readonly callee?: AstNode | null;
  readonly arguments?: ReadonlyArray<AstNode | null>;
  readonly params?: ReadonlyArray<AstNode | null>;
  readonly param?: AstNode | null;
  readonly parameter?: AstNode | null;
  readonly body?: AstNode | ReadonlyArray<AstNode> | null;
  readonly key?: AstNode | null;
  readonly id?: AstNode | null;
  readonly init?: AstNode | null;
  readonly declarations?: ReadonlyArray<AstNode>;
  readonly declaration?: AstNode | null;
  readonly decorators?: ReadonlyArray<AstNode>;
  readonly expression?: AstNode | null;
  readonly expressions?: ReadonlyArray<AstNode>;
  readonly quasis?: ReadonlyArray<{ readonly value?: { readonly cooked?: string | null } }>;
  readonly left?: AstNode | null;
  readonly right?: AstNode | null;
  readonly test?: AstNode | null;
  readonly consequent?: AstNode | ReadonlyArray<AstNode> | null;
  readonly alternate?: AstNode | null;
  readonly argument?: AstNode | null;
  readonly elements?: ReadonlyArray<AstNode | null>;
  readonly properties?: ReadonlyArray<AstNode | null>;
  readonly cases?: ReadonlyArray<AstNode>;
  readonly source?: AstNode | null;
  readonly specifiers?: ReadonlyArray<AstNode | null>;
  readonly imported?: AstNode | null;
  readonly exported?: AstNode | null;
  readonly local?: AstNode | null;
  readonly tag?: AstNode | null;
  readonly literal?: AstNode | null;
  readonly superClass?: AstNode | null;
};

const TS_VALUE_WRAPPERS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
]);

export function isAstNode(value: unknown): value is AstNode {
  return (
    typeof value === "object" && value !== null && "type" in value && typeof value.type === "string"
  );
}

export function single(value: unknown): AstNode | undefined {
  return isAstNode(value) ? value : undefined;
}

function isNodeList(
  value: AstNode | ReadonlyArray<AstNode> | null | undefined,
): value is ReadonlyArray<AstNode> {
  return Array.isArray(value);
}

export function list(
  value: AstNode | ReadonlyArray<AstNode> | null | undefined,
): ReadonlyArray<AstNode> {
  return isNodeList(value) ? value : [];
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function nodeEntries(node: AstNode): ReadonlyArray<readonly [string, unknown]> {
  const value: unknown = node;
  return isRecord(value) ? Record.toEntries(value) : [];
}

export function childNodes(node: AstNode): ReadonlyArray<AstNode> {
  const children: Array<AstNode> = [];
  for (const [key, value] of nodeEntries(node)) {
    if (key === "parent") {
      continue;
    }
    if (isAstNode(value)) {
      children.push(value);
    } else if (Array.isArray(value)) {
      const items: ReadonlyArray<unknown> = value;
      children.push(...Array.filter(items, isAstNode));
    }
  }
  return children;
}

export const walk: {
  (visit: (node: AstNode) => boolean): (node: AstNode) => void;
  (node: AstNode, visit: (node: AstNode) => boolean): void;
} = Function.dual(2, (node: AstNode, visit: (node: AstNode) => boolean): void => {
  if (!visit(node)) {
    return;
  }
  for (const child of childNodes(node)) {
    walk(child, visit);
  }
});

export function bare(node: AstNode | null | undefined): AstNode | undefined {
  let current = node ?? undefined;
  while (current?.type === "ParenthesizedExpression") {
    current = current.expression ?? undefined;
  }
  return current;
}

export function isValueWrapper(node: AstNode): boolean {
  return TS_VALUE_WRAPPERS.has(node.type);
}

export function unwrap(node: AstNode | null | undefined): AstNode | undefined {
  let current = node ?? undefined;
  while (
    current !== undefined &&
    (current.type === "ParenthesizedExpression" ||
      current.type === "ChainExpression" ||
      isValueWrapper(current))
  ) {
    current = current.expression ?? undefined;
  }
  return current;
}

export function stringValue(node: AstNode | null | undefined): string | undefined {
  const inner = unwrap(node);
  if (inner === undefined) {
    return undefined;
  }
  if (inner.type === "Literal" && typeof inner.value === "string") {
    return inner.value;
  }
  if (inner.type === "TemplateLiteral" && (inner.expressions?.length ?? 0) === 0) {
    return inner.quasis?.[0]?.value?.cooked ?? undefined;
  }
  return undefined;
}

export function keyName(node: AstNode | null | undefined): string | undefined {
  if (node === undefined || node === null) {
    return undefined;
  }
  if (node.type === "Identifier" || node.type === "PrivateIdentifier") {
    return node.name;
  }
  return stringValue(node);
}

export function propertyName(node: AstNode | null | undefined): string | undefined {
  if (node === undefined || node === null) {
    return undefined;
  }
  return node.computed === true ? stringValue(node.key) : keyName(node.key);
}

export function memberName(node: AstNode | null | undefined): string | undefined {
  if (node?.type !== "MemberExpression") {
    return undefined;
  }
  return node.computed === true ? stringValue(node.property) : keyName(node.property);
}

export function programStatements(program: AstNode): ReadonlyArray<AstNode> {
  return list(program.body);
}
