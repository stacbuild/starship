import { Array, Predicate, Record } from "effect";
import type { Node, Program, StaticImport } from "oxc-parser";
import { parseSync } from "oxc-parser";
import { importedName } from "./scan.ts";

type Declaration = {
  readonly name: string | undefined;
  readonly node: Node;
};

type ModuleText = {
  readonly file: string;
  readonly text: string;
};

const EFFECT = "effect";

const DECLARATIVE_MODULES = ["Schema", "Data", "Context", "ServiceMap"];

const DECLARATIVE_PATHS = new Set(Array.map(DECLARATIVE_MODULES, (name) => `${EFFECT}/${name}`));

const ERROR_CLASS = "Error";

function isNode(value: unknown): value is Node {
  return Predicate.hasProperty(value, "type") && Predicate.isString(value.type);
}

function childNodes(node: Node): ReadonlyArray<Node> {
  const fields: unknown = node;
  return Array.flatMap(Predicate.isObject(fields) ? Record.values(fields) : [], (value) =>
    Array.isArray(value) ? Array.filter(value, isNode) : isNode(value) ? [value] : [],
  );
}

function declaredName(node: Node): string | undefined {
  return "id" in node && node.id?.type === "Identifier" ? node.id.name : undefined;
}

function declarationsOf(node: Node): ReadonlyArray<Declaration> {
  switch (node.type) {
    case "ImportDeclaration":
    case "ExportAllDeclaration":
      return [];
    case "ExportNamedDeclaration":
      return node.declaration === null ? [] : declarationsOf(node.declaration);
    case "ExportDefaultDeclaration":
      return node.declaration.type === "Identifier"
        ? []
        : [{ name: declaredName(node.declaration) ?? "default", node: node.declaration }];
    case "VariableDeclaration":
      return Array.map(node.declarations, (declarator) => ({
        name: declaredName(declarator),
        node: declarator,
      }));
    default:
      return [{ name: declaredName(node), node }];
  }
}

function moduleName(node: Node): string | undefined {
  return node.type === "Identifier"
    ? node.name
    : node.type === "Literal" && Predicate.isString(node.value)
      ? node.value
      : undefined;
}

function exportedLocals(program: Program): ReadonlyArray<readonly [string, string]> {
  return Array.flatMap(program.body, (statement) => {
    if (statement.type === "ExportDefaultDeclaration") {
      const { declaration } = statement;
      return [["default", moduleName(declaration) ?? declaredName(declaration) ?? "default"]];
    }
    if (statement.type !== "ExportNamedDeclaration" || statement.source !== null) {
      return [];
    }
    return statement.declaration === null
      ? Array.flatMap(statement.specifiers, (specifier) => {
          const exported = moduleName(specifier.exported);
          const local = moduleName(specifier.local);
          return exported === undefined || local === undefined ? [] : [[exported, local] as const];
        })
      : Array.flatMap(declarationsOf(statement.declaration), ({ name }) =>
          name === undefined ? [] : [[name, name] as const],
        );
  });
}

function rootName(node: Node | null | undefined): string | undefined {
  switch (node?.type) {
    case "Identifier":
      return node.name;
    case "VariableDeclarator":
      return rootName(node.init);
    case "ClassDeclaration":
    case "ClassExpression":
      return rootName(node.superClass);
    case "MemberExpression":
      return rootName(node.object);
    case "CallExpression":
    case "NewExpression":
      return rootName(node.callee);
    case "ParenthesizedExpression":
    case "ChainExpression":
    case "TSAsExpression":
    case "TSSatisfiesExpression":
    case "TSNonNullExpression":
    case "TSInstantiationExpression":
      return rootName(node.expression);
    default:
      return undefined;
  }
}

function importedDeclarative(imports: ReadonlyArray<StaticImport>): ReadonlyArray<string> {
  return Array.flatMap(imports, ({ moduleRequest, entries }) =>
    Array.flatMap(entries, ({ importName, localName }) =>
      DECLARATIVE_PATHS.has(moduleRequest.value) ||
      (moduleRequest.value === EFFECT && DECLARATIVE_MODULES.includes(importName.name ?? ""))
        ? [localName.value]
        : [],
    ),
  );
}

function declarativeNames(
  imports: ReadonlyArray<StaticImport>,
  declarations: ReadonlyArray<Declaration>,
): ReadonlySet<string> {
  const names = new Set([ERROR_CLASS, ...importedDeclarative(imports)]);
  for (const { name, node } of declarations) {
    if (name !== undefined && names.has(rootName(node) ?? "")) {
      names.add(name);
    }
  }
  return names;
}

function holdsFunction(node: Node, declarative: ReadonlySet<string>): boolean {
  switch (node.type) {
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      return true;
    default:
      return (
        !declarative.has(rootName(node) ?? "") &&
        Array.some(childNodes(node), (child) => holdsFunction(child, declarative))
      );
  }
}

function namedNodes(node: Node): ReadonlyArray<Node> {
  switch (node.type) {
    case "MemberExpression":
      return node.computed ? [node.object, node.property] : [node.object];
    case "Property":
    case "MethodDefinition":
    case "PropertyDefinition":
      return Array.filter(childNodes(node), (child) => node.computed || child !== node.key);
    default:
      return childNodes(node);
  }
}

function mentions(node: Node, name: string): boolean {
  return (
    ((node.type === "Identifier" || node.type === "JSXIdentifier") && node.name === name) ||
    Array.some(namedNodes(node), (child) => mentions(child, name))
  );
}

export function forwardedImports({ file, text }: ModuleText): ReadonlySet<string> {
  const { program, module } = parseSync(file, text);
  const declarations = Array.flatMap(program.body, declarationsOf);
  const entries = Array.flatMap(module.staticImports, (statement) => statement.entries);
  return new Set(
    Array.flatMap(entries, (entry) =>
      Array.some(declarations, ({ node }) => mentions(node, entry.localName.value))
        ? []
        : [importedName(entry)],
    ),
  );
}

export function movableExports({ file, text }: ModuleText): ReadonlySet<string> {
  const { program, module } = parseSync(file, text);
  const declarations = Array.flatMap(program.body, declarationsOf);
  const declarative = declarativeNames(module.staticImports, declarations);
  return new Set(
    Array.flatMap(exportedLocals(program), ([exported, local]) => {
      const executable = Array.some(
        declarations,
        ({ name, node }) => name === local && holdsFunction(node, declarative),
      );
      const reused = Array.some(
        declarations,
        ({ name, node }) => name !== local && mentions(node, local),
      );
      return executable && !reused ? [exported] : [];
    }),
  );
}
