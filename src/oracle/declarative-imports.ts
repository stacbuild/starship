import { Array, Function } from "effect";
import type { AstNode } from "./ast.ts";
import { patternNames } from "./module-links.ts";
import {
  isAstNode,
  keyName,
  memberName,
  programStatements,
  single,
  stringValue,
  unwrap,
} from "./ast.ts";

export type DeclarativeScope = {
  readonly schemaNames: ReadonlySet<string>;
  readonly effectNames: ReadonlySet<string>;
  readonly contextNames: ReadonlySet<string>;
  readonly errorReporterNames: ReadonlySet<string>;
  readonly configNames: ReadonlySet<string>;
  readonly httpApiNames: ReadonlySet<string>;
  readonly httpApiNamespaces: ReadonlySet<string>;
  readonly imported: ReadonlySet<string>;
  readonly declared: ReadonlySet<string>;
  readonly params: ReadonlySet<string>;
  readonly localValues: ReadonlySet<string>;
  readonly localBindings: ReadonlySet<string>;
  readonly strictNames: ReadonlySet<string>;
  readonly isCombinator: (name: string) => boolean;
  readonly isImportedConstant: (name: string) => boolean;
};

const HTTP_API_MODULES = new Set([
  "HttpApi",
  "HttpApiEndpoint",
  "HttpApiGroup",
  "HttpApiMiddleware",
  "HttpApiSchema",
  "HttpApiSecurity",
]);

const CONFIG_DECLARATIONS = new Set([
  "all",
  "nested",
  "option",
  "schema",
  "succeed",
  "withDefault",
  "withDescription",
  "Array",
  "Boolean",
  "ByteSize",
  "Date",
  "Duration",
  "Finite",
  "Int",
  "Literal",
  "Literals",
  "LogLevel",
  "NonEmptyString",
  "Number",
  "Port",
  "Record",
  "Redacted",
  "String",
  "URL",
  "array",
  "boolean",
  "date",
  "duration",
  "integer",
  "literal",
  "logLevel",
  "nonEmptyString",
  "number",
  "port",
  "redacted",
  "string",
  "url",
]);

const CONFIG_CODEC_ARGUMENTS: ReadonlyMap<string, number> = new Map([
  ["schema", 1],
  ["Array", 1],
  ["Record", 2],
]);

export const importedEffectModule: {
  (module: string): (program: AstNode) => ReadonlySet<string>;
  (program: AstNode, module: string): ReadonlySet<string>;
} = Function.dual(2, (program: AstNode, module: string): ReadonlySet<string> => {
  const names = new Set<string>();
  const subpath = `effect/${module}`;
  for (const statement of programStatements(program)) {
    if (statement.type !== "ImportDeclaration") {
      continue;
    }
    const source = stringValue(statement.source);
    if (source !== "effect" && source !== subpath) {
      continue;
    }
    for (const specifier of statement.specifiers ?? []) {
      const local = specifier?.local?.name;
      if (
        local !== undefined &&
        ((specifier?.type === "ImportSpecifier" && keyName(specifier.imported) === module) ||
          (specifier?.type === "ImportNamespaceSpecifier" && source === subpath))
      ) {
        names.add(local);
      }
    }
  }
  return names;
});

export function importedValueNames(program: AstNode): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of programStatements(program)) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") {
      continue;
    }
    for (const specifier of statement.specifiers ?? []) {
      const local = specifier?.local?.name;
      if (local !== undefined && specifier?.importKind !== "type") {
        names.add(local);
      }
    }
  }
  return names;
}

export function topLevelBindingNames(program: AstNode): ReadonlySet<string> {
  const names = new Set<string>();
  for (const raw of programStatements(program)) {
    const statement =
      (raw.type === "ExportNamedDeclaration" || raw.type === "ExportDefaultDeclaration") &&
      raw.declaration !== null &&
      raw.declaration !== undefined
        ? raw.declaration
        : raw;
    if (statement.type === "VariableDeclaration") {
      for (const declarator of statement.declarations ?? []) {
        for (const name of patternNames(declarator.id)) {
          names.add(name);
        }
      }
    } else if (statement.type === "FunctionDeclaration" || statement.type === "ClassDeclaration") {
      const id = single(statement.id);
      if (id?.type === "Identifier" && id.name !== undefined) {
        names.add(id.name);
      }
    }
  }
  return names;
}

export function importedEffectHttpApi(program: AstNode) {
  const names = new Set<string>();
  const namespaces = new Set<string>();
  const annotations = new Set<string>();
  for (const statement of programStatements(program)) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") {
      continue;
    }
    if (stringValue(statement.source) !== "effect/http-api") {
      continue;
    }
    for (const specifier of statement.specifiers ?? []) {
      if (specifier === null || specifier === undefined) {
        continue;
      }
      const local = specifier.local?.name;
      if (local === undefined || specifier.importKind === "type") {
        continue;
      }
      if (
        specifier.type === "ImportSpecifier" &&
        HTTP_API_MODULES.has(keyName(specifier.imported) ?? "")
      ) {
        names.add(local);
        if (keyName(specifier.imported) === "HttpApiSchema") {
          annotations.add(local);
        }
      } else if (specifier.type === "ImportNamespaceSpecifier") {
        namespaces.add(local);
      }
    }
  }
  return { names, namespaces, annotations };
}

export function memberRoot(node: AstNode | null | undefined): AstNode | undefined {
  let current = unwrap(node);
  while (current?.type === "MemberExpression") {
    current = unwrap(current.object);
  }
  return current;
}

export const configMember: {
  (scope: DeclarativeScope): (node: AstNode | null | undefined) => string | undefined;
  (node: AstNode | null | undefined, scope: DeclarativeScope): string | undefined;
} = Function.dual(
  2,
  (node: AstNode | null | undefined, scope: DeclarativeScope): string | undefined => {
    const inner = unwrap(node);
    const object = inner?.type === "MemberExpression" ? unwrap(inner.object) : undefined;
    return object?.type === "Identifier" && scope.configNames.has(object.name ?? "")
      ? memberName(inner)
      : undefined;
  },
);

export const isConfigDeclaration = (name: string): boolean => CONFIG_DECLARATIONS.has(name);

export const isConfigCodecArgument: {
  (index: number): (name: string) => boolean;
  (name: string, index: number): boolean;
} = Function.dual(
  2,
  (name: string, index: number): boolean => index < (CONFIG_CODEC_ARGUMENTS.get(name) ?? 0),
);

export const isImportedConstantPath: {
  (scope: DeclarativeScope): (node: AstNode | null | undefined) => boolean;
  (node: AstNode | null | undefined, scope: DeclarativeScope): boolean;
} = Function.dual(2, (node: AstNode | null | undefined, scope: DeclarativeScope): boolean => {
  const inner = unwrap(node);
  if (inner?.type === "Identifier") {
    return scope.isImportedConstant(inner.name ?? "");
  }
  const object = inner?.type === "MemberExpression" ? unwrap(inner.object) : undefined;
  return (
    inner?.computed !== true &&
    object?.type === "Identifier" &&
    scope.isImportedConstant(`${object.name ?? ""}.${memberName(inner) ?? ""}`)
  );
});

export const isStrictValue: {
  (scope: DeclarativeScope, inSchemaCall: boolean): (node: AstNode | null | undefined) => boolean;
  (node: AstNode | null | undefined, scope: DeclarativeScope, inSchemaCall: boolean): boolean;
} = Function.dual(
  3,
  (node: AstNode | null | undefined, scope: DeclarativeScope, inSchemaCall: boolean): boolean => {
    const inner = unwrap(node);
    const strict = (child: AstNode | null | undefined): boolean =>
      isStrictValue(child, scope, inSchemaCall);
    if (!inSchemaCall && isImportedConstantPath(inner, scope)) {
      return true;
    }
    switch (inner?.type) {
      case "Identifier":
        return scope.configNames.has(inner.name ?? "") || scope.strictNames.has(inner.name ?? "");
      case "MemberExpression":
        return strict(inner.object);
      case "CallExpression":
        return strict(inner.callee);
      case "SpreadElement":
        return strict(inner.argument);
      case "ArrayExpression":
        return Array.some(inner.elements ?? [], strict);
      case "ObjectExpression":
        return Array.some(inner.properties ?? [], (prop) =>
          strict(prop?.type === "Property" ? single(prop.value) : prop),
        );
      default:
        return false;
    }
  },
);

export const isHttpApiNamespaceMember: {
  (scope: DeclarativeScope): (node: AstNode | null | undefined) => boolean;
  (node: AstNode | null | undefined, scope: DeclarativeScope): boolean;
} = Function.dual(2, (node: AstNode | null | undefined, scope: DeclarativeScope): boolean => {
  let current = unwrap(node);
  while (current?.type === "MemberExpression") {
    const object = unwrap(current.object);
    if (object?.type === "Identifier") {
      return (
        scope.httpApiNamespaces.has(object.name ?? "") &&
        HTTP_API_MODULES.has(memberName(current) ?? "")
      );
    }
    current = object;
  }
  return false;
});

export const isHttpApiCallee: {
  (scope: DeclarativeScope): (node: AstNode | null | undefined) => boolean;
  (node: AstNode | null | undefined, scope: DeclarativeScope): boolean;
} = Function.dual(2, (node: AstNode | null | undefined, scope: DeclarativeScope): boolean => {
  const inner = unwrap(node);
  if (inner?.type === "CallExpression") {
    return isHttpApiCallee(inner.callee, scope);
  }
  if (isHttpApiNamespaceMember(inner, scope)) {
    return true;
  }
  const root = memberRoot(inner);
  if (root?.type === "Identifier" && scope.httpApiNames.has(root.name ?? "")) {
    return true;
  }
  return inner?.type === "MemberExpression" && isHttpApiCallee(inner.object, scope);
});

export const isAbstractPort: {
  (scope: DeclarativeScope): (superClass: AstNode | null | undefined) => boolean;
  (superClass: AstNode | null | undefined, scope: DeclarativeScope): boolean;
} = Function.dual(2, (superClass: AstNode | null | undefined, scope: DeclarativeScope): boolean => {
  const named = unwrap(superClass);
  const factory = named?.type === "CallExpression" ? unwrap(named.callee) : undefined;
  const service = factory?.type === "CallExpression" ? unwrap(factory.callee) : undefined;
  const context = service?.type === "MemberExpression" ? unwrap(service.object) : undefined;
  const id = named?.arguments ?? [];
  return (
    factory?.arguments?.length === 0 &&
    memberName(service) === "Service" &&
    context?.type === "Identifier" &&
    scope.contextNames.has(context.name ?? "") &&
    id.length === 1 &&
    stringValue(id[0]) !== undefined
  );
});

export const isErrorReporterIgnoreMember: {
  (scope: DeclarativeScope): (member: AstNode) => boolean;
  (member: AstNode, scope: DeclarativeScope): boolean;
} = Function.dual(2, (member: AstNode, scope: DeclarativeScope): boolean => {
  if (
    member.type !== "PropertyDefinition" ||
    member.static === true ||
    member.computed !== true ||
    (member.decorators?.length ?? 0) > 0
  ) {
    return false;
  }
  const key = unwrap(member.key);
  const object = key?.type === "MemberExpression" ? unwrap(key.object) : undefined;
  const value = unwrap(isAstNode(member.value) ? member.value : undefined);
  return (
    object?.type === "Identifier" &&
    scope.errorReporterNames.has(object.name ?? "") &&
    memberName(key) === "ignore" &&
    value?.type === "Literal" &&
    typeof value.value === "boolean"
  );
});
