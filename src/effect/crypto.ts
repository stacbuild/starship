import { Array, Function, String } from "effect";
import { effectMessage } from "./meta.ts";
import type { AstNode, RuleDefinition } from "./rule.ts";
import { propertyName } from "./rule.ts";
import {
  GLOBAL_OBJECTS,
  runtimeChildren,
  SCOPE_NODES,
  scopeDeclarations,
  valueNode,
} from "./lexical.ts";
import {
  describeWorkspace,
  isPageScriptFile,
  moduleLoadListeners,
  SCOPE_OPTION_SCHEMA,
  scopedProductionFile,
  unwrapExpression,
} from "./scope.ts";

type GlobalPath = ReadonlyArray<string>;

type LexicalScope = {
  readonly names: Map<string, GlobalPath | undefined>;
  readonly outer: LexicalScope | undefined;
};

type GlobalRead = {
  readonly node: AstNode;
  readonly text: string;
};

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
        ? {
            names: new Map(Array.map(scopeDeclarations(node), ({ name }) => [name, undefined])),
            outer,
          }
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
        "Disallow node:crypto and crypto.subtle in production files outside tooling and the effect pack's hosts; use the effect/crypto services. Tests and testkits keep them as independent references, and *.page-script.{ts,mts,cts} files use the browser's.",
    },
    schema: [SCOPE_OPTION_SCHEMA],
  },
  create(context) {
    const file = scopedProductionFile(context.options, context.filename);
    if (file === undefined || isPageScriptFile(context.filename)) {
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
