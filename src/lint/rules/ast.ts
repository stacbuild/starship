import { Function } from "effect";
export type SourcePosition = {
  readonly line: number;
  readonly column: number;
};

export type SourceLocation = {
  readonly start: SourcePosition;
  readonly end: SourcePosition;
};

export type SourceRange = readonly [number, number];

export type AstComment = {
  readonly type: "Line" | "Block" | "Shebang";
  readonly value: string;
  readonly loc: SourceLocation;
};

export type AstNode = {
  readonly type: string;
  readonly parent?: AstNode | null;
  readonly name?: string;
  readonly operator?: string;
  readonly test?: AstNode | null;
  readonly alternate?: AstNode | null;
  readonly discriminant?: AstNode | null;
  readonly label?: AstNode | null;
  readonly delegate?: boolean;
  readonly async?: boolean;
  readonly await?: boolean;
  readonly left?: AstNode | null;
  readonly value?: AstNode | string | number | boolean | null;
  readonly computed?: boolean;
  readonly object?: AstNode | null;
  readonly property?: AstNode | null;
  readonly callee?: AstNode | null;
  readonly arguments?: ReadonlyArray<AstNode | null>;
  readonly params?: ReadonlyArray<AstNode | null>;
  readonly param?: AstNode | null;
  readonly parameter?: AstNode | null;
  readonly argument?: AstNode | null;
  readonly right?: AstNode | null;
  readonly kind?: string;
  readonly shorthand?: boolean;
  readonly source?: AstNode | null;
  readonly specifiers?: ReadonlyArray<AstNode | null>;
  readonly imported?: AstNode | null;
  readonly local?: AstNode | null;
  readonly exported?: AstNode | null;
  readonly meta?: AstNode | null;
  readonly importKind?: string;
  readonly exportKind?: string;
  readonly key?: AstNode | null;
  readonly id?: AstNode | null;
  readonly init?: AstNode | null;
  readonly expression?: AstNode | null;
  readonly properties?: ReadonlyArray<AstNode | null>;
  readonly body?: AstNode | ReadonlyArray<AstNode> | null;
  readonly declaration?: AstNode | null;
  readonly declarations?: ReadonlyArray<AstNode | null>;
  readonly elements?: ReadonlyArray<AstNode | null>;
  readonly superClass?: AstNode | null;
  readonly typeName?: AstNode | null;
  readonly quasis?: ReadonlyArray<{
    readonly value?: { readonly raw?: string; readonly cooked?: string | null };
  }>;
  readonly extends?: ReadonlyArray<AstNode | null>;
  readonly typeParameters?: AstNode | null;
  readonly range?: SourceRange;
  readonly loc?: SourceLocation;
};

export type RuleSourceCode = {
  getText(): string;
  getAllComments(): ReadonlyArray<AstComment>;
};

type RuleFix = { readonly range: SourceRange; readonly text: string };

type RuleFixer = {
  replaceTextRange(range: SourceRange, text: string): RuleFix;
};

export type RuleReport = {
  readonly node?: AstNode;
  readonly loc?: SourceLocation;
  readonly message: string;
  readonly fix?: (fixer: RuleFixer) => RuleFix;
};

export type RuleContext = {
  readonly filename: string;
  readonly cwd: string;
  readonly options?: ReadonlyArray<unknown>;
  readonly sourceCode: RuleSourceCode;
  report(descriptor: RuleReport): void;
};

export type RuleListener = (node: AstNode) => void;

export type RuleDefinition = {
  readonly meta: {
    readonly type: "problem" | "suggestion";
    readonly fixable?: "code";
    readonly docs: {
      readonly description: string;
    };
    readonly schema: ReadonlyArray<unknown>;
  };
  create(context: RuleContext): Record<string, RuleListener>;
};

const TYPE_WRAPPERS = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "ParenthesizedExpression",
]);

export function unwrapTypeWrappers(node: AstNode | null | undefined): AstNode | undefined {
  let current = node ?? undefined;
  while (current !== undefined && TYPE_WRAPPERS.has(current.type)) {
    current = current.expression ?? undefined;
  }
  return current;
}

export function stringLiteralValue(node: AstNode | null | undefined): string | undefined {
  if (node === undefined || node === null) {
    return undefined;
  }
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value;
  }
  if (node.type === "TemplateLiteral" && (node.quasis?.length ?? 0) === 1) {
    return node.quasis?.[0]?.value?.cooked ?? node.quasis?.[0]?.value?.raw;
  }
  return undefined;
}

export function propertyName(node: AstNode | null | undefined): string | undefined {
  if (node === undefined || node === null) {
    return undefined;
  }
  if (node.type === "Identifier") {
    return node.name;
  }
  return stringLiteralValue(node);
}

export function memberName(node: AstNode): string | undefined {
  return node.computed === true
    ? stringLiteralValue(node.property)
    : node.property?.type === "Identifier"
      ? node.property.name
      : undefined;
}

export function isImportMeta(node: AstNode | null | undefined): boolean {
  return (
    node?.type === "MetaProperty" &&
    node.meta?.name === "import" &&
    node.property?.type === "Identifier" &&
    node.property.name === "meta"
  );
}

export function memberAccess(
  node: AstNode | null | undefined,
): { readonly obj: string; readonly prop: string } | undefined {
  if (node === undefined || node === null || node.type !== "MemberExpression") {
    return undefined;
  }
  const obj = node.object?.type === "Identifier" ? node.object.name : undefined;
  const prop = memberName(node);
  return obj === undefined || prop === undefined ? undefined : { obj, prop };
}

type ModuleSourceListeners = {
  readonly ImportDeclaration: RuleListener;
  readonly ExportNamedDeclaration: RuleListener;
  readonly ExportAllDeclaration: RuleListener;
  readonly ImportExpression: RuleListener;
  readonly TSExternalModuleReference: RuleListener;
  readonly CallExpression: RuleListener;
};

export function moduleSourceListeners(
  check: (node: AstNode, specifier: string) => void,
): ModuleSourceListeners {
  const checkSource = (node: AstNode, sourceNode: AstNode | null | undefined): void => {
    const specifier = stringLiteralValue(sourceNode);
    if (specifier !== undefined) {
      check(node, specifier);
    }
  };
  return {
    ImportDeclaration(node) {
      checkSource(node, node.source);
    },
    ExportNamedDeclaration(node) {
      checkSource(node, node.source);
    },
    ExportAllDeclaration(node) {
      checkSource(node, node.source);
    },
    ImportExpression(node) {
      checkSource(node, node.source);
    },
    TSExternalModuleReference(node) {
      checkSource(node, node.expression);
    },
    CallExpression(node) {
      if (node.callee?.type === "Identifier" && node.callee.name === "require") {
        checkSource(node, node.arguments?.[0]);
      }
    },
  };
}

export const withCallListener: {
  (onCall: RuleListener): (listeners: ModuleSourceListeners) => ModuleSourceListeners;
  (listeners: ModuleSourceListeners, onCall: RuleListener): ModuleSourceListeners;
} = Function.dual(
  2,
  (listeners: ModuleSourceListeners, onCall: RuleListener): ModuleSourceListeners => ({
    ...listeners,
    CallExpression(node) {
      listeners.CallExpression(node);
      onCall(node);
    },
  }),
);
