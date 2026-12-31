import { Array, String } from "effect";
import { isPropertyWrite, mutationsOf, reference, walkScopes } from "./bindings.ts";
import { DOMAIN_SIGNATURE_WAYS } from "./domain-meta.ts";
import { collectImports, effectNames, memberOf } from "./http-api-errors.ts";
import type { EffectFixWay } from "./meta.ts";
import { effectMessage } from "./meta.ts";
import { nodeAt, nodesAt } from "./module-scope.ts";
import type { AstNode, RuleDefinition } from "./rule.ts";
import { propertyName } from "./rule.ts";
import { childNodes, describePureCore, pureCoreFile, SCOPE_OPTION_SCHEMA } from "./scope.ts";

const REPLACEMENTS: ReadonlyMap<string, string> = new Map([
  ["Array", "ReadonlyArray"],
  ["Map", "ReadonlyMap or HashMap"],
  ["Set", "ReadonlySet or HashSet"],
  ["WeakMap", "HashMap"],
  ["WeakSet", "HashSet"],
]);

const CALLABLE_NODES: ReadonlySet<string> = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
  "TSDeclareFunction",
  "TSEmptyBodyFunctionExpression",
]);

const TYPE_DECLARATIONS: ReadonlySet<string> = new Set([
  "TSTypeAliasDeclaration",
  "TSInterfaceDeclaration",
]);

const OPAQUE_TYPE_KEYS: ReadonlySet<string> = new Set([
  "id",
  "key",
  "params",
  "returnType",
  "typeName",
  "typeParameters",
  "checkType",
  "extendsType",
]);

const PROMISES: ReadonlySet<string> = new Set(["Promise", "PromiseLike"]);

const GLOBAL_TYPE_ROOT = "globalThis";

type Finding = {
  readonly node: AstNode;
  readonly detail: string;
  readonly way: EffectFixWay;
};

type ModuleTypes = {
  readonly declared: ReadonlyMap<string, AstNode>;
  readonly shadowed: ReadonlySet<string>;
};

function exportedDeclaration(statement: AstNode): AstNode | undefined {
  return statement.type === "ExportNamedDeclaration" ||
    statement.type === "ExportDefaultDeclaration"
    ? nodeAt(statement, "declaration")
    : undefined;
}

function statementsOf(program: AstNode): ReadonlyArray<AstNode> {
  return Array.flatMap(nodesAt(program, "body"), (statement) => {
    const block =
      statement.type === "TSModuleDeclaration" || statement.type === "ExportNamedDeclaration"
        ? nodeAt(exportedDeclaration(statement) ?? statement, "body")
        : undefined;
    return block?.type === "TSModuleBlock" ? [statement, ...statementsOf(block)] : [statement];
  });
}

function moduleTypes(statements: ReadonlyArray<AstNode>): ModuleTypes {
  const declared = new Map<string, AstNode>();
  const shadowed = new Set<string>();
  for (const statement of statements) {
    const declaration = exportedDeclaration(statement) ?? statement;
    const name = propertyName(declaration.id);
    if (name !== undefined && TYPE_DECLARATIONS.has(declaration.type)) {
      declared.set(name, declaration);
      shadowed.add(name);
    } else if (name !== undefined && declaration.type === "ClassDeclaration") {
      shadowed.add(name);
    }
    const source =
      statement.type === "ImportDeclaration" ? propertyName(statement.source) : "effect";
    if (source !== "effect") {
      for (const specifier of statement.specifiers ?? []) {
        shadowed.add(specifier?.local?.name ?? "");
      }
    }
  }
  return { declared, shadowed };
}

function annotationOf(pattern: AstNode): AstNode | undefined {
  switch (pattern.type) {
    case "AssignmentPattern":
      return annotationOf(pattern.left ?? pattern);
    case "TSParameterProperty": {
      const parameter = nodeAt(pattern, "parameter");
      return parameter === undefined ? undefined : annotationOf(parameter);
    }
    default:
      return pattern.typeAnnotation ?? undefined;
  }
}

function signatureTypes(node: AstNode): ReadonlyArray<AstNode> {
  const types: ReadonlyArray<AstNode | undefined> = [
    ...Array.map(nodesAt(node, "params"), annotationOf),
    nodeAt(node, "returnType"),
  ];
  return Array.filter(types, (type) => type !== undefined);
}

function typeArguments(node: AstNode): ReadonlyArray<AstNode> {
  return node.type === "TSArrayType"
    ? nodesAt(node, "elementType")
    : nodesAt(node.typeArguments ?? undefined, "params");
}

function globalTypeName(node: AstNode, { shadowed }: ModuleTypes): string | undefined {
  const typeName = node.typeName ?? node.expression;
  if (typeName?.type === "TSQualifiedName") {
    return propertyName(typeName.left) === GLOBAL_TYPE_ROOT
      ? propertyName(typeName.right)
      : undefined;
  }
  const name = propertyName(typeName);
  return name === undefined || shadowed.has(name) ? undefined : name;
}

type BannedType = { readonly node: AstNode; readonly name: string };

function bannedTypes(types: ModuleTypes): (root: AstNode) => ReadonlyArray<BannedType> {
  const expanded = new Set<AstNode>();
  const seen = new Set<AstNode>();

  const nested = (node: AstNode): ReadonlyArray<BannedType> =>
    Array.flatMap(
      childNodes(node, (key) => OPAQUE_TYPE_KEYS.has(key)),
      (child) => (String.startsWith("TS")(child.type) ? visit(child) : []),
    );

  const elementsOf = (node: AstNode | null | undefined): ReadonlyArray<BannedType> => {
    if (node === undefined || node === null) {
      return [];
    }
    return node.type === "TSArrayType" ||
      (node.type === "TSTypeReference" && globalTypeName(node, types) === "Array")
      ? Array.flatMap(typeArguments(node), visit)
      : visit(node);
  };

  const named = (node: AstNode, name: string | undefined): ReadonlyArray<BannedType> => {
    const args = typeArguments(node);
    const global = globalTypeName(node, types);
    if (global === "Readonly") {
      return Array.flatMap(args, elementsOf);
    }
    const inner = Array.flatMap(args, visit);
    if (global !== undefined && (REPLACEMENTS.has(global) || PROMISES.has(global))) {
      return [...report(node, global), ...inner];
    }
    const declaration = types.declared.get(name ?? "");
    if (declaration === undefined || expanded.has(declaration)) {
      return inner;
    }
    expanded.add(declaration);
    return [...inner, ...nested(declaration)];
  };

  const report = (node: AstNode, name: string): ReadonlyArray<BannedType> => {
    if (seen.has(node)) {
      return [];
    }
    seen.add(node);
    return [{ node, name }];
  };

  const visit = (node: AstNode): ReadonlyArray<BannedType> => {
    switch (node.type) {
      case "TSArrayType":
        return [...report(node, "T[]"), ...Array.flatMap(typeArguments(node), visit)];
      case "TSTypeOperator":
        return node.operator === "readonly" ? elementsOf(node.typeAnnotation) : nested(node);
      case "TSRestType":
        return elementsOf(node.typeAnnotation);
      case "TSTypeReference":
        return named(node, propertyName(node.typeName));
      case "TSInterfaceHeritage":
        return named(node, propertyName(node.expression));
      case "TSTypeQuery":
        return [];
      case "TSTypeParameterInstantiation":
        return Array.flatMap(nodesAt(node, "params"), visit);
      default:
        return [...Array.flatMap(signatureTypes(node), visit), ...nested(node)];
    }
  };

  return (root) => {
    if (TYPE_DECLARATIONS.has(root.type)) {
      expanded.add(root);
      return nested(root);
    }
    return visit(root);
  };
}

function exportedNames(statements: ReadonlyArray<AstNode>): ReadonlySet<string> {
  return new Set(
    Array.flatMap(statements, (statement) => {
      if (
        statement.type === "ExportNamedDeclaration" &&
        propertyName(statement.source) === undefined
      ) {
        return Array.flatMap(statement.specifiers ?? [], (specifier) =>
          Array.fromNullishOr(propertyName(specifier?.local)),
        );
      }
      return statement.type === "ExportDefaultDeclaration"
        ? Array.fromNullishOr(propertyName(nodeAt(statement, "declaration")))
        : [];
    }),
  );
}

function exportedTypes(statements: ReadonlyArray<AstNode>): ReadonlyArray<AstNode> {
  const names = exportedNames(statements);
  const isExported = (name: string | undefined): boolean => name !== undefined && names.has(name);
  return Array.flatMap(statements, (statement) => {
    const exported = exportedDeclaration(statement);
    const declaration = exported ?? statement;
    if (TYPE_DECLARATIONS.has(declaration.type)) {
      return exported !== undefined || isExported(propertyName(declaration.id))
        ? [declaration]
        : [];
    }
    return Array.flatMap(declaration.declarations ?? [], ({ id }) =>
      exported !== undefined || isExported(propertyName(id))
        ? Array.fromNullishOr(id?.typeAnnotation)
        : [],
    );
  });
}

const PORT_FACTORIES: ReadonlySet<string> = new Set(["Service", "Tag"]);

type RuntimeSignatures = {
  readonly signatures: ReadonlyArray<AstNode>;
  readonly ports: ReadonlyArray<AstNode>;
};

function runtimeSignatures(
  program: AstNode,
  statements: ReadonlyArray<AstNode>,
): RuntimeSignatures {
  const contexts = [effectNames("Context", ["Context"]), effectNames("ServiceMap", ["ServiceMap"])];
  for (const statement of statements) {
    for (const names of statement.type === "ImportDeclaration" ? contexts : []) {
      collectImports(statement, names);
    }
  }
  const signatures: Array<AstNode> = [];
  const ports: Array<AstNode> = [];
  const visit = (node: AstNode): void => {
    if (CALLABLE_NODES.has(node.type)) {
      signatures.push(...signatureTypes(node));
    } else if (
      node.type === "CallExpression" &&
      Array.some(contexts, (names) => PORT_FACTORIES.has(memberOf(node.callee, names) ?? ""))
    ) {
      ports.push(...nodesAt(node.typeArguments ?? undefined, "params").slice(1));
    }
    for (const child of childNodes(node, (key) => key === "typeAnnotation")) {
      visit(child);
    }
  };
  visit(program);
  return { signatures, ports };
}

function typeFindings(program: AstNode): ReadonlyArray<Finding> {
  const statements = statementsOf(program);
  const { signatures, ports } = runtimeSignatures(program, statements);
  const bannedIn = bannedTypes(moduleTypes(statements));
  const describe = (roots: ReadonlyArray<AstNode>, place: string): ReadonlyArray<Finding> =>
    Array.map(Array.flatMap(roots, bannedIn), ({ node, name }) =>
      PROMISES.has(name)
        ? {
            node,
            detail: `exposes the raw \`${name}\` in ${place}; pure signatures speak Effect or synchronous values`,
            way: DOMAIN_SIGNATURE_WAYS.effect,
          }
        : {
            node,
            detail: `exposes the mutable \`${name}\` in ${place}; use ${REPLACEMENTS.get(name) ?? "readonly T[]"}`,
            way: DOMAIN_SIGNATURE_WAYS.readonly,
          },
    );
  return [
    ...describe(ports, "a service port"),
    ...describe(signatures, "a function signature"),
    ...describe(exportedTypes(statements), "an exported type"),
  ];
}

function parameterFindings(program: AstNode): ReadonlyArray<Finding> {
  const findings: Array<Finding> = [];
  walkScopes(program, (node, scope) => {
    for (const mutation of mutationsOf(node)) {
      const written = reference(mutation.target, scope);
      if (written?.binding?.kind === "param" && isPropertyWrite(mutation, written)) {
        findings.push({
          node,
          detail: `changes the parameter \`${written.root}\``,
          way: DOMAIN_SIGNATURE_WAYS.copy,
        });
      }
    }
  });
  return findings;
}

export const immutableDomainSignatures: RuleDefinition = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow the mutable types Map, Set, WeakMap, WeakSet, Array<T>, and T[], and the raw types Promise and PromiseLike, in the signatures of the domain core (production files of a domain package outside src/repo/** and src/http/**, src/index.* and src/live.* included) of every production file of a shared package, and of src/parsers/** of a vendor package that declares vendor: { parsers: true }: parameters, return types, exported types, interfaces, and constants, and Context.Service shapes, at any depth. Also disallow writing to or deleting a property of a parameter. ReadonlyArray, readonly T[], ReadonlyMap, ReadonlySet, HashMap, and HashSet pass, and so do method calls such as repo.delete(id).",
    },
    schema: [SCOPE_OPTION_SCHEMA],
  },
  create(context) {
    const file = pureCoreFile(context.options, context.filename);
    if (file === undefined) {
      return {};
    }
    return {
      Program(program) {
        for (const { node, detail, way } of [
          ...typeFindings(program),
          ...parameterFindings(program),
        ]) {
          context.report({
            node,
            message: effectMessage(
              `${describePureCore(file)} ${detail}.`,
              "starship-effect/immutable-domain-signatures",
              way,
            ),
          });
        }
      },
    };
  },
};
