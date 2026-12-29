import { Array } from "effect";
import type { AstNode } from "./ast.ts";
import { memberName, propertyName, stringLiteralValue, unwrapTypeWrappers } from "./ast.ts";
import type { TopLevelValues } from "./exported-functions.ts";
import { programBody, topLevelValues } from "./exported-functions.ts";
import { patternNames } from "./file-anatomy.ts";

type ImportedValue = {
  readonly specifier: string;
  readonly imported: string | undefined;
};

export type ExportedValue = {
  readonly node: AstNode;
  readonly exported: string | undefined;
  readonly from: ImportedValue | undefined;
};

type Scope = {
  readonly imports: ReadonlyMap<string, ImportedValue>;
  readonly top: TopLevelValues;
};

function importsOf(statement: AstNode): ReadonlyArray<readonly [string, ImportedValue]> {
  const specifier =
    statement.type === "ImportDeclaration" && statement.importKind !== "type"
      ? stringLiteralValue(statement.source)
      : undefined;
  return specifier === undefined
    ? []
    : Array.flatMap(statement.specifiers ?? [], (item): ReadonlyArray<[string, ImportedValue]> => {
        const local = item?.local?.name;
        if (item === null || local === undefined || item.importKind === "type") {
          return [];
        }
        const imported =
          item.type === "ImportDefaultSpecifier" ? "default" : propertyName(item.imported);
        return [[local, { specifier, imported }]];
      });
}

function importedValue(
  value: AstNode | null | undefined,
  scope: Scope,
  seen: ReadonlySet<string> = new Set(),
): ImportedValue | undefined {
  const node = unwrapTypeWrappers(value);
  if (node?.type === "MemberExpression") {
    const holder = importedValue(node.object, scope, seen);
    return holder === undefined || holder.imported !== undefined
      ? undefined
      : { specifier: holder.specifier, imported: memberName(node) };
  }
  const name = node?.type === "Identifier" ? node.name : undefined;
  return name === undefined || seen.has(name)
    ? undefined
    : (scope.imports.get(name) ??
        importedValue(scope.top.get(name), scope, new Set([...seen, name])));
}

function declaredExports(statement: AstNode, scope: Scope): ReadonlyArray<ExportedValue> {
  const { declaration } = statement;
  if (declaration?.type !== "VariableDeclaration") {
    const exported = declaration?.id?.name;
    return exported === undefined ? [] : [{ node: statement, exported, from: undefined }];
  }
  return Array.flatMap(declaration.declarations ?? [], (item) =>
    Array.map(patternNames(item?.id ?? undefined), (exported) => ({
      node: statement,
      exported,
      from: item?.id?.type === "Identifier" ? importedValue(item.init, scope) : undefined,
    })),
  );
}

function namedExports(statement: AstNode, scope: Scope): ReadonlyArray<ExportedValue> {
  const specifier = stringLiteralValue(statement.source);
  return Array.flatMap(statement.specifiers ?? [], (item) => {
    const exported = propertyName(item?.exported);
    return item === null || item.exportKind === "type" || exported === undefined
      ? []
      : [
          {
            node: statement,
            exported,
            from:
              specifier === undefined
                ? importedValue(item.local, scope)
                : { specifier, imported: propertyName(item.local) },
          },
        ];
  });
}

export function exportedValues(program: AstNode): ReadonlyArray<ExportedValue> {
  const body = programBody(program);
  const scope: Scope = {
    imports: new Map(Array.flatMap(body, importsOf)),
    top: topLevelValues(body),
  };
  return Array.flatMap(body, (node): ReadonlyArray<ExportedValue> => {
    if (node.exportKind === "type") {
      return [];
    }
    switch (node.type) {
      case "ExportAllDeclaration": {
        const specifier = stringLiteralValue(node.source);
        return specifier === undefined
          ? []
          : [
              {
                node,
                exported: propertyName(node.exported),
                from: { specifier, imported: undefined },
              },
            ];
      }
      case "ExportNamedDeclaration":
        return [...namedExports(node, scope), ...declaredExports(node, scope)];
      case "ExportDefaultDeclaration":
        return [{ node, exported: "default", from: importedValue(node.declaration, scope) }];
      default:
        return [];
    }
  });
}
