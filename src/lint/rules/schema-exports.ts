import { Array, Function, String } from "effect";
import type { AstNode } from "./ast.ts";
import { propertyName, stringLiteralValue } from "./ast.ts";
import { isAstNode, walkAst } from "./branches.ts";
import { programBody } from "./exported-functions.ts";
import { patternNames } from "./file-anatomy.ts";
import type { Imported, Kind, Names } from "./schema-values.ts";
import {
  declaredValues,
  effectPath,
  isSchemaModule,
  kindOf,
  TYPE_DECLARATIONS,
  unwrapped,
} from "./schema-values.ts";

type OriginOf = (specifier: string) => Kind | undefined;

function declaredTypes(statement: AstNode): ReadonlyArray<string> {
  if (statement.type === "ImportDeclaration") {
    return Array.flatMap(statement.specifiers ?? [], (item) =>
      item?.local?.name !== undefined &&
      (statement.importKind === "type" || item.importKind === "type")
        ? [item.local.name]
        : [],
    );
  }
  const declaration = statement.declaration ?? statement;
  return TYPE_DECLARATIONS.has(declaration.type) && declaration.id?.name !== undefined
    ? [declaration.id.name]
    : [];
}

function importedValues(
  statement: AstNode,
  originOf: OriginOf,
): ReadonlyArray<readonly [string, Imported]> {
  const specifier =
    statement.type === "ImportDeclaration" && statement.importKind !== "type"
      ? stringLiteralValue(statement.source)
      : undefined;
  if (specifier === undefined) {
    return [];
  }
  const kind = originOf(specifier);
  return Array.flatMap(statement.specifiers ?? [], (item): ReadonlyArray<[string, Imported]> => {
    const local = item?.local?.name;
    if (item === null || local === undefined || item.importKind === "type") {
      return [];
    }
    const name = item.type === "ImportDefaultSpecifier" ? "default" : propertyName(item.imported);
    return [[local, { specifier, name, kind }]];
  });
}

function moduleNames(body: ReadonlyArray<AstNode>, originOf: OriginOf): Names {
  return {
    imports: new Map(Array.flatMap(body, (statement) => importedValues(statement, originOf))),
    values: new Map(Array.flatMap(body, declaredValues)),
    types: new Set(Array.flatMap(body, declaredTypes)),
    parameters: new Set(),
    seen: new Set(),
    inFunction: false,
  };
}

type Exported = {
  readonly node: AstNode;
  readonly name: string;
  readonly value: AstNode | undefined;
};

function hasDefault(pattern: AstNode | null | undefined): boolean {
  let found = false;
  if (isAstNode(pattern)) {
    walkAst(pattern, ({ type }) => {
      found ||= type === "AssignmentPattern";
    });
  }
  return found;
}

function exportedDeclaration(node: AstNode, declaration: AstNode): ReadonlyArray<Exported> {
  if (TYPE_DECLARATIONS.has(declaration.type)) {
    return [];
  }
  if (declaration.type !== "VariableDeclaration") {
    return [{ node, name: declaration.id?.name ?? "default", value: declaration }];
  }
  return Array.flatMap(declaration.declarations ?? [], (item) => {
    const init = item?.init ?? undefined;
    const isStatic = declaration.kind === "const" && !hasDefault(item?.id);
    return init === undefined && declaration.kind === "const"
      ? []
      : Array.map(patternNames(item?.id), (name) => ({
          node,
          name,
          value: isStatic ? init : undefined,
        }));
  });
}

function exportsOf(node: AstNode, names: Names): ReadonlyArray<Exported> {
  const isPassedOn = (local: string): boolean => names.imports.has(local) || names.types.has(local);
  switch (node.type) {
    case "ExportDefaultDeclaration": {
      const value = node.declaration ?? undefined;
      return value === undefined || (value.type === "Identifier" && isPassedOn(value.name ?? ""))
        ? []
        : exportedDeclaration(node, value);
    }
    case "TSExportAssignment":
      return [{ node, name: "export =", value: node.expression ?? undefined }];
    case "ExportNamedDeclaration": {
      if (node.exportKind === "type" || isAstNode(node.source)) {
        return [];
      }
      return isAstNode(node.declaration)
        ? exportedDeclaration(node, node.declaration)
        : Array.flatMap(node.specifiers ?? [], (item) => {
            const local = propertyName(item?.local) ?? "";
            return item?.exportKind === "type" || isPassedOn(local)
              ? []
              : [
                  {
                    node,
                    name: propertyName(item?.exported) ?? local,
                    value: names.values.get(local),
                  },
                ];
          });
    }
    default:
      return [];
  }
}

function calledPath(node: AstNode | undefined, names: Names): string | undefined {
  let current = unwrapped(node);
  while (current !== undefined) {
    const path = effectPath(current, names);
    if (path !== undefined && path.length > 0) {
      return Array.join(path, ".");
    }
    current = unwrapped(current.type === "CallExpression" ? current.callee : current.object);
  }
  return undefined;
}

function rejectedValue(value: AstNode | undefined, names: Names): string {
  const node = unwrapped(value);
  switch (node?.type) {
    case "FunctionDeclaration":
    case "FunctionExpression":
      return "a function declaration";
    case "ArrowFunctionExpression":
      return "a function that is no schema combinator";
    case "ClassDeclaration":
    case "ClassExpression":
      return kindOf(node.superClass, names) === undefined
        ? "a class that extends no schema"
        : "a schema class with a method or another member that is no schema or constant";
    default: {
      const path = calledPath(node, names);
      return path === undefined || isSchemaModule(String.split(path, ".")[0] ?? "")
        ? "a value of another kind"
        : `a value built with \`${path}\``;
    }
  }
}

type RejectedExport = {
  readonly node: AstNode;
  readonly name: string;
  readonly detail: string;
};

export const rejectedExports: {
  (originOf: OriginOf): (program: AstNode) => ReadonlyArray<RejectedExport>;
  (program: AstNode, originOf: OriginOf): ReadonlyArray<RejectedExport>;
} = Function.dual(2, (program: AstNode, originOf: OriginOf): ReadonlyArray<RejectedExport> => {
  const body = programBody(program);
  const names = moduleNames(body, originOf);
  return Array.flatMap(body, (statement) =>
    Array.flatMap(exportsOf(statement, names), ({ node, name, value }) =>
      kindOf(value, names) === undefined
        ? [{ node, name, detail: rejectedValue(value, names) }]
        : [],
    ),
  );
});
