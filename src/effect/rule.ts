import { Array } from "effect";
export type AstNode = {
  readonly type: string;
  readonly parent?: AstNode | null;
  readonly id?: AstNode | null;
  readonly name?: string;
  readonly value?: AstNode | string | number | boolean | null;
  readonly operator?: string;
  readonly computed?: boolean;
  readonly object?: AstNode | null;
  readonly property?: AstNode | null;
  readonly callee?: AstNode | null;
  readonly arguments?: ReadonlyArray<AstNode | null>;
  readonly superClass?: AstNode | null;
  readonly body?: AstNode | ReadonlyArray<AstNode> | null;
  readonly key?: AstNode | null;
  readonly left?: AstNode | null;
  readonly right?: AstNode | null;
  readonly discriminant?: AstNode | null;
  readonly test?: AstNode | null;
  readonly alternate?: AstNode | null;
  readonly properties?: ReadonlyArray<AstNode | null>;
  readonly source?: AstNode | null;
  readonly specifiers?: ReadonlyArray<AstNode | null>;
  readonly imported?: AstNode | null;
  readonly local?: AstNode | null;
  readonly importKind?: string;
  readonly exportKind?: string;
  readonly expression?: AstNode | null;
  readonly typeAnnotation?: AstNode | null;
  readonly typeName?: AstNode | null;
  readonly typeArguments?: AstNode | null;
  readonly params?: ReadonlyArray<AstNode | null>;
  readonly static?: boolean;
  readonly kind?: string;
  readonly declarations?: ReadonlyArray<AstNode>;
  readonly init?: AstNode | null;
};

export type RuleReport = {
  readonly node?: AstNode;
  readonly message: string;
};

export type RuleContext = {
  readonly filename: string;
  readonly options?: ReadonlyArray<unknown>;
  report(descriptor: RuleReport): void;
};

export type RuleListener = (node: AstNode) => void;

export type RuleDefinition = {
  readonly meta: {
    readonly type: "problem" | "suggestion";
    readonly docs: {
      readonly description: string;
    };
    readonly schema: ReadonlyArray<unknown>;
  };
  create(context: RuleContext): Record<string, RuleListener>;
};

export const TEST_FILE_PATTERN = /[._](?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/i;

export function propertyName(node: AstNode | null | undefined): string | undefined {
  if (node === undefined || node === null) {
    return undefined;
  }
  if (node.type === "Identifier") {
    return node.name;
  }
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  return undefined;
}

export function memberAccess(
  callee: AstNode | null | undefined,
): { readonly obj: string; readonly prop: string } | undefined {
  if (callee?.type !== "MemberExpression") {
    return undefined;
  }
  const obj = callee.object?.type === "Identifier" ? callee.object.name : undefined;
  const prop =
    callee.computed === true
      ? propertyName(callee.property)
      : callee.property?.type === "Identifier"
        ? callee.property.name
        : undefined;
  return obj === undefined || prop === undefined ? undefined : { obj, prop };
}

export function isAstNodeArray(
  value: AstNode | ReadonlyArray<AstNode> | null | undefined,
): value is ReadonlyArray<AstNode> {
  return Array.isArray(value);
}

const TYPE_WRAPPERS: ReadonlySet<string> = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "ParenthesizedExpression",
]);

export function unwrapTypes(node: AstNode | null | undefined): AstNode | undefined {
  let current = node ?? undefined;
  while (current !== undefined && TYPE_WRAPPERS.has(current.type)) {
    current = current.expression ?? undefined;
  }
  return current;
}

export function classMembers(node: AstNode): ReadonlyArray<AstNode> {
  const body = node.body;
  return body !== undefined && body !== null && !isAstNodeArray(body) && isAstNodeArray(body.body)
    ? body.body
    : [];
}
