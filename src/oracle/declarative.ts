import { parseSync } from "oxc-parser";
import type { AstNode } from "./ast.ts";
import {
  isAstNode,
  keyName,
  list,
  memberName,
  programStatements,
  stringValue,
  unwrap,
} from "./ast.ts";

function importedEffectModule(program: AstNode, module: string): ReadonlySet<string> {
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
}

function importedValueNames(program: AstNode): ReadonlySet<string> {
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

const HTTP_API_MODULES = new Set([
  "HttpApi",
  "HttpApiEndpoint",
  "HttpApiGroup",
  "HttpApiMiddleware",
  "HttpApiSchema",
  "HttpApiSecurity",
]);

function importedEffectHttpApi(program: AstNode) {
  const names = new Set<string>();
  const namespaces = new Set<string>();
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
      } else if (specifier.type === "ImportNamespaceSpecifier") {
        namespaces.add(local);
      }
    }
  }
  return { names, namespaces };
}

type DeclarativeScope = {
  readonly schemaNames: ReadonlySet<string>;
  readonly contextNames: ReadonlySet<string>;
  readonly errorReporterNames: ReadonlySet<string>;
  readonly httpApiNames: ReadonlySet<string>;
  readonly httpApiNamespaces: ReadonlySet<string>;
  readonly imported: ReadonlySet<string>;
  readonly declared: ReadonlySet<string>;
  readonly localValues: ReadonlySet<string>;
};

const SCHEMA_METHODS = new Set(["pipe", "check", "annotate"]);

function memberRoot(node: AstNode | null | undefined): AstNode | undefined {
  let current = unwrap(node);
  while (current?.type === "MemberExpression") {
    current = unwrap(current.object);
  }
  return current;
}

function isHttpApiNamespaceMember(
  node: AstNode | null | undefined,
  scope: DeclarativeScope,
): boolean {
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
}

function isHttpApiCallee(node: AstNode | null | undefined, scope: DeclarativeScope): boolean {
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
}

function hasDeclarativeMemberProperties(
  node: AstNode | null | undefined,
  scope: DeclarativeScope,
  inSchemaCall: boolean,
  inHttpApiCall: boolean,
): boolean {
  let current = unwrap(node);
  while (current?.type === "MemberExpression") {
    if (
      current.computed === true &&
      !isDeclarativeNode(current.property, scope, inSchemaCall, inHttpApiCall)
    ) {
      return false;
    }
    current = unwrap(current.object);
  }
  return true;
}

function isSchemaCallee(
  node: AstNode | null | undefined,
  scope: DeclarativeScope,
  inSchemaCall: boolean,
  inHttpApiCall: boolean,
): boolean {
  const inner = unwrap(node);
  if (inner?.type === "CallExpression") {
    return isDeclarativeNode(inner, scope, inSchemaCall, inHttpApiCall);
  }
  if (!hasDeclarativeMemberProperties(inner, scope, inSchemaCall, inHttpApiCall)) {
    return false;
  }
  if (isHttpApiNamespaceMember(inner, scope)) {
    return true;
  }
  const root = memberRoot(inner);
  if (
    root?.type === "Identifier" &&
    (scope.schemaNames.has(root.name ?? "") || scope.httpApiNames.has(root.name ?? ""))
  ) {
    return true;
  }
  if (inner?.type !== "MemberExpression") {
    return false;
  }
  return (
    (root?.type === "CallExpression" || SCHEMA_METHODS.has(keyName(inner.property) ?? "")) &&
    isDeclarativeNode(inner.object, scope, inSchemaCall, inHttpApiCall)
  );
}

function isDeclarativeNode(
  node: AstNode | null | undefined,
  scope: DeclarativeScope,
  inSchemaCall: boolean,
  inHttpApiCall = false,
): boolean {
  const inner = unwrap(node);
  if (inner === undefined) {
    return false;
  }
  const declarative = (child: AstNode | null | undefined): boolean =>
    isDeclarativeNode(child, scope, inSchemaCall, inHttpApiCall);
  switch (inner.type) {
    case "Literal":
      return true;
    case "Identifier":
      return (
        inner.name !== undefined &&
        (scope.schemaNames.has(inner.name) ||
          scope.httpApiNames.has(inner.name) ||
          scope.declared.has(inner.name) ||
          (inSchemaCall && scope.imported.has(inner.name)) ||
          (inHttpApiCall && scope.localValues.has(inner.name)))
      );
    case "TemplateLiteral":
      return (inner.expressions ?? []).every(declarative);
    case "UnaryExpression":
      return (
        (inner.operator === "-" || inner.operator === "+" || inner.operator === "!") &&
        declarative(inner.argument)
      );
    case "MemberExpression":
      return (
        (inner.computed !== true || declarative(inner.property)) &&
        (isHttpApiNamespaceMember(inner, scope) || declarative(inner.object))
      );
    case "ArrayExpression":
      return (inner.elements ?? []).every((element) => element === null || declarative(element));
    case "SpreadElement":
      return declarative(inner.argument);
    case "ObjectExpression":
      return (inner.properties ?? []).every((prop) => {
        if (prop === null) {
          return false;
        }
        if (prop.type === "SpreadElement") {
          return declarative(prop.argument);
        }
        return (
          prop.type === "Property" &&
          prop.method !== true &&
          prop.kind === "init" &&
          (prop.computed !== true || declarative(prop.key)) &&
          declarative(typeof prop.value === "object" ? prop.value : undefined)
        );
      });
    case "CallExpression": {
      const nextHttpApi = isHttpApiCallee(inner.callee, scope);
      return (
        isSchemaCallee(inner.callee, scope, inSchemaCall, nextHttpApi) &&
        (inner.arguments ?? []).every((arg) => isDeclarativeNode(arg, scope, true, nextHttpApi))
      );
    }
    default:
      return false;
  }
}

function isAbstractPort(superClass: AstNode | null | undefined, scope: DeclarativeScope): boolean {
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
}

function isErrorReporterIgnoreMember(member: AstNode, scope: DeclarativeScope): boolean {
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
}

function isDeclarativeClass(node: AstNode, scope: DeclarativeScope): boolean {
  const members = isAstNode(node.body) ? list(node.body.body) : [];
  return (
    node.type === "ClassDeclaration" &&
    (node.decorators?.length ?? 0) === 0 &&
    ((isDeclarativeNode(node.superClass, scope, false) &&
      members.every((member) => isErrorReporterIgnoreMember(member, scope))) ||
      (members.length === 0 && isAbstractPort(node.superClass, scope)))
  );
}

function isFunctionValue(node: AstNode | null | undefined): boolean {
  const inner = unwrap(node);
  return inner?.type === "ArrowFunctionExpression" || inner?.type === "FunctionExpression";
}

export function declarativeBindings(filePath: string, code: string): ReadonlySet<string> {
  const parsed = parseSync(filePath, code);
  if (parsed.errors.length > 0 || !isAstNode(parsed.program)) {
    return new Set();
  }
  const program = parsed.program;
  const declared = new Set<string>();
  const localValues = new Set<string>();
  const httpApi = importedEffectHttpApi(program);
  const scope: DeclarativeScope = {
    schemaNames: importedEffectModule(program, "Schema"),
    contextNames: importedEffectModule(program, "Context"),
    errorReporterNames: importedEffectModule(program, "ErrorReporter"),
    httpApiNames: httpApi.names,
    httpApiNamespaces: httpApi.namespaces,
    imported: importedValueNames(program),
    declared,
    localValues,
  };
  let allTopLevelDeclarative = true;
  let hasDeclarativeClass = false;
  for (const raw of programStatements(program)) {
    const statement =
      raw.type === "ExportNamedDeclaration" &&
      raw.declaration !== null &&
      raw.declaration !== undefined
        ? raw.declaration
        : raw;
    if (
      statement.type === "ImportDeclaration" ||
      statement.type === "ExportAllDeclaration" ||
      statement.type === "ExportNamedDeclaration" ||
      statement.type === "TSTypeAliasDeclaration" ||
      statement.type === "TSInterfaceDeclaration"
    ) {
      continue;
    }
    if (statement.type === "FunctionDeclaration" || statement.type === "TSDeclareFunction") {
      continue;
    }
    if (statement.type === "VariableDeclaration") {
      for (const declarator of statement.declarations ?? []) {
        const name = declarator.id?.type === "Identifier" ? declarator.id.name : undefined;
        if (name !== undefined && !isFunctionValue(declarator.init)) {
          localValues.add(name);
        }
        if (name !== undefined && isDeclarativeNode(declarator.init, scope, false)) {
          declared.add(name);
        } else if (
          name === undefined ||
          declarator.init === null ||
          declarator.init === undefined
        ) {
          allTopLevelDeclarative = false;
        }
      }
      continue;
    }
    if (statement.type === "ClassDeclaration") {
      const name = statement.id?.type === "Identifier" ? statement.id.name : undefined;
      if (name !== undefined) {
        localValues.add(name);
      }
      if (name !== undefined && isDeclarativeClass(statement, scope)) {
        declared.add(name);
        hasDeclarativeClass = true;
      } else {
        allTopLevelDeclarative = false;
      }
      continue;
    }
    allTopLevelDeclarative = false;
  }
  if (allTopLevelDeclarative && hasDeclarativeClass) {
    declared.add("<module>");
  }
  return declared;
}
