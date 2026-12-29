import { Array, Function, Record, String } from "effect";
import { effectMessage } from "./meta.ts";
import type { AstNode, RuleDefinition } from "./rule.ts";
import { propertyName } from "./rule.ts";
import type { SyntaxNode } from "./scope.ts";
import {
  describeWorkspace,
  isAstNode,
  moduleLoadListeners,
  SCOPE_OPTION_SCHEMA,
  scopedProductionFile,
  unwrapExpression,
} from "./scope.ts";

const RUNTIME_TS_NODES: ReadonlySet<string> = new Set([
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
  "TSParameterProperty",
  "TSEnumDeclaration",
  "TSEnumBody",
  "TSEnumMember",
  "TSModuleDeclaration",
  "TSModuleBlock",
  "TSExportAssignment",
]);

const NAME_ONLY_CHILDREN: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["ExportNamedDeclaration", new Set(["specifiers", "source"])],
  ["LabeledStatement", new Set(["label"])],
  ["BreakStatement", new Set(["label"])],
  ["ContinueStatement", new Set(["label"])],
  ["MetaProperty", new Set(["meta", "property"])],
  ["TSEnumMember", new Set(["id"])],
  ["TSModuleDeclaration", new Set(["id"])],
]);

const STATIC_KEYS: ReadonlyMap<string, string> = new Map([
  ["MemberExpression", "property"],
  ["Property", "key"],
  ["MethodDefinition", "key"],
  ["PropertyDefinition", "key"],
  ["AccessorProperty", "key"],
]);

function isRuntimeNode(node: SyntaxNode): boolean {
  return (
    (!String.startsWith("TS")(node.type) || RUNTIME_TS_NODES.has(node.type)) &&
    node.type !== "ImportDeclaration" &&
    node.type !== "ExportAllDeclaration" &&
    node.declare !== true
  );
}

function childNodes(node: AstNode, skip: (key: string) => boolean): ReadonlyArray<AstNode> {
  const fields: Readonly<Record<string, unknown>> = node;
  return Array.flatMap(Record.toEntries(fields), ([key, value]) => {
    if (key === "parent" || skip(key)) {
      return [];
    }
    const items: ReadonlyArray<unknown> = Array.isArray(value) ? value : [value];
    return Array.filter(items, isAstNode);
  });
}

function valueNode(property: AstNode): AstNode | null | undefined {
  return typeof property.value === "object" ? property.value : undefined;
}

function runtimeChildren(node: AstNode): ReadonlyArray<AstNode> {
  const names = NAME_ONLY_CHILDREN.get(node.type);
  const staticKey = node.computed === true ? undefined : STATIC_KEYS.get(node.type);
  return Array.filter(
    childNodes(node, (key) => key === staticKey || names?.has(key) === true),
    isRuntimeNode,
  );
}

function patternNames(pattern: AstNode | null | undefined): ReadonlyArray<string> {
  if (pattern === undefined || pattern === null) {
    return [];
  }
  switch (pattern.type) {
    case "Identifier":
      return pattern.name === undefined ? [] : [pattern.name];
    case "Property":
      return patternNames(valueNode(pattern));
    case "AssignmentPattern":
      return patternNames(pattern.left);
    default:
      return Array.flatMap(runtimeChildren(pattern), patternNames);
  }
}

const FUNCTION_NODES: ReadonlySet<string> = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

const VAR_SCOPE_NODES: ReadonlySet<string> = new Set([
  ...FUNCTION_NODES,
  "StaticBlock",
  "TSModuleBlock",
]);

const SCOPE_NODES: ReadonlySet<string> = new Set([
  ...VAR_SCOPE_NODES,
  "Program",
  "BlockStatement",
  "SwitchStatement",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "CatchClause",
  "ClassExpression",
]);

function declaredNames(node: AstNode): ReadonlyArray<string> {
  return Array.flatMap(node.declarations ?? [], (declarator) => patternNames(declarator.id));
}

function varNames(node: AstNode): ReadonlyArray<string> {
  return Array.flatMap(runtimeChildren(node), (child) => {
    if (VAR_SCOPE_NODES.has(child.type)) {
      return [];
    }
    return [
      ...(child.type === "VariableDeclaration" && child.kind === "var" ? declaredNames(child) : []),
      ...varNames(child),
    ];
  });
}

function statementNames(statement: SyntaxNode): ReadonlyArray<string> {
  switch (statement.type) {
    case "ExportNamedDeclaration":
    case "ExportDefaultDeclaration": {
      const { declaration } = statement;
      return declaration === undefined || declaration === null ? [] : statementNames(declaration);
    }
    case "ImportDeclaration":
      return Array.flatMap(statement.specifiers ?? [], (specifier) =>
        patternNames(specifier?.local),
      );
    case "SwitchCase":
      return Array.flatMap(runtimeChildren(statement), statementNames);
    case "VariableDeclaration":
      return statement.declare === true ? [] : declaredNames(statement);
    case "FunctionDeclaration":
    case "ClassDeclaration":
    case "TSEnumDeclaration":
    case "TSModuleDeclaration":
    case "TSImportEqualsDeclaration":
      return statement.declare === true ? [] : patternNames(statement.id);
    default:
      return [];
  }
}

function scopeNames(node: SyntaxNode): ReadonlyArray<string> {
  if (FUNCTION_NODES.has(node.type)) {
    return [
      ...Array.flatMap(node.params ?? [], patternNames),
      ...(node.type === "FunctionExpression" ? patternNames(node.id) : []),
      ...varNames(node),
    ];
  }
  if (node.type === "CatchClause") {
    return patternNames(node.param);
  }
  if (node.type === "ClassExpression") {
    return patternNames(node.id);
  }
  return [
    ...Array.flatMap(
      childNodes(node, () => false),
      statementNames,
    ),
    ...(node.type === "Program" || VAR_SCOPE_NODES.has(node.type) ? varNames(node) : []),
  ];
}

type GlobalPath = ReadonlyArray<string>;

type LexicalScope = {
  readonly names: Map<string, GlobalPath | undefined>;
  readonly outer: LexicalScope | undefined;
};

type GlobalRead = {
  readonly node: AstNode;
  readonly text: string;
};

const GLOBAL_OBJECTS: ReadonlySet<string> = new Set(["globalThis", "window", "self", "global"]);

function withoutGlobalObject(path: GlobalPath): GlobalPath {
  const [root = "", ...rest] = path;
  return GLOBAL_OBJECTS.has(root) ? withoutGlobalObject(rest) : path;
}

function declaringScope(scope: LexicalScope, name: string): LexicalScope | undefined {
  let current: LexicalScope | undefined = scope;
  while (current !== undefined && !current.names.has(name)) {
    current = current.outer;
  }
  return current;
}

function writtenPath(node: AstNode | null | undefined): GlobalPath | undefined {
  const inner = unwrapExpression(node);
  if (inner?.type === "Identifier") {
    return inner.name === undefined ? undefined : [inner.name];
  }
  if (inner?.type !== "MemberExpression") {
    return undefined;
  }
  const object = writtenPath(inner.object);
  const property =
    inner.computed === true && inner.property?.type !== "Literal"
      ? undefined
      : propertyName(inner.property);
  return object === undefined || property === undefined ? undefined : [...object, property];
}

function globalPath(node: AstNode | null | undefined, scope: LexicalScope): GlobalPath | undefined {
  const [root, ...rest] = writtenPath(node) ?? [];
  if (root === undefined) {
    return undefined;
  }
  const declared = declaringScope(scope, root);
  const base = declared === undefined ? [root] : declared.names.get(root);
  return base === undefined ? undefined : withoutGlobalObject([...base, ...rest]);
}

export const globalReads: {
  (target: string): (program: AstNode) => ReadonlyArray<GlobalRead>;
  (program: AstNode, target: string): ReadonlyArray<GlobalRead>;
} = Function.dual(2, (program: AstNode, target: string): ReadonlyArray<GlobalRead> => {
  const wanted = String.split(target, ".");
  const reads: Array<GlobalRead> = [];
  const matches = (path: GlobalPath | undefined): boolean =>
    path !== undefined && Array.join(path, ".") === target;
  const leadsToTarget = (path: GlobalPath): boolean =>
    path.length < wanted.length && Array.every(path, (name, index) => name === wanted[index]);

  const bind = (
    pattern: AstNode | null | undefined,
    path: GlobalPath | undefined,
    scope: LexicalScope,
  ): void => {
    if (path === undefined || !leadsToTarget(path)) {
      return;
    }
    if (pattern?.type === "AssignmentPattern") {
      bind(pattern.left, path, scope);
    } else if (pattern?.type === "Identifier" && pattern.name !== undefined) {
      declaringScope(scope, pattern.name)?.names.set(pattern.name, path);
    } else if (pattern?.type === "ObjectPattern") {
      for (const property of pattern.properties ?? []) {
        const name =
          property?.type === "Property" && property.computed !== true
            ? propertyName(property.key)
            : undefined;
        if (property === null || name === undefined) {
          continue;
        }
        const next = withoutGlobalObject([...path, name]);
        if (matches(next)) {
          reads.push({ node: property, text: target });
        } else {
          bind(valueNode(property), next, scope);
        }
      }
    }
  };

  const visit = (node: AstNode, outer: LexicalScope | undefined): void => {
    const scope: LexicalScope =
      outer === undefined || SCOPE_NODES.has(node.type)
        ? { names: new Map(Array.map(scopeNames(node), (name) => [name, undefined])), outer }
        : outer;
    if (
      (node.type === "Identifier" || node.type === "MemberExpression") &&
      matches(globalPath(node, scope))
    ) {
      reads.push({ node, text: Array.join(writtenPath(node) ?? wanted, ".") });
      return;
    }
    for (const child of runtimeChildren(node)) {
      visit(child, scope);
    }
    if (node.type === "VariableDeclarator") {
      bind(node.id, globalPath(node.init, scope), scope);
    } else if (node.type === "AssignmentPattern" || node.type === "AssignmentExpression") {
      bind(node.left, globalPath(node.right, scope), scope);
    }
  };
  visit(program, undefined);
  return reads;
});

const NODE_CRYPTO_MODULES: ReadonlySet<string> = new Set(["node:crypto", "crypto"]);

export const noRawCrypto: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow node:crypto and crypto.subtle in production files outside tooling and the effect pack's hosts; use the effect/crypto services. Tests and testkits keep them as independent references.",
    },
    schema: [SCOPE_OPTION_SCHEMA],
  },
  create(context) {
    const file = scopedProductionFile(context.options, context.filename);
    if (file === undefined) {
      return {};
    }
    const report = (node: AstNode, use: string): void => {
      context.report({
        node,
        message: effectMessage(
          `${describeWorkspace(file)} must not ${use}.`,
          "starship-effect/no-raw-crypto",
        ),
      });
    };
    return {
      ...moduleLoadListeners(({ node, source }) => {
        if (NODE_CRYPTO_MODULES.has(source)) {
          report(node, `load "${source}"`);
        }
      }),
      Program(program) {
        for (const read of globalReads(program, "crypto.subtle")) {
          report(read.node, `use \`${read.text}\``);
        }
      },
    };
  },
};
